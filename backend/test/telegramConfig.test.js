process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || "test-telegram-key-32bytes-padding!";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getTelegramConfig, toPublicTelegramConfig } = require("../services/telegram");
const { encryptSecret } = require("../services/secrets");
const {
  buildStatusMessage,
  buildVoipMessage,
  buildMenuKeyboard,
  listDistinctPartners,
  resolvePartnerArg,
  buildPartnersInlineMessage,
  buildReportsInlineMessage,
} = require("../workers/telegramBot");
const { resetLicenseStateForTests } = require("../services/license");

function createMockDb(settingsMap = {}, extra = {}) {
  return {
    async query(sql) {
      const s = String(sql);
      if (/FROM\s+settings/i.test(s)) {
        const rows = Object.entries(settingsMap).map(([key, value]) => ({ key, value }));
        return { rows };
      }
      if (/FROM\s+condos/i.test(s)) return { rows: extra.condos || [] };
      if (/FROM\s+partners/i.test(s)) return { rows: extra.partners || [] };
      if (/FROM\s+digifort_dvr_partners/i.test(s)) return { rows: extra.dvrPartners || [] };
      if (/FROM\s+devices/i.test(s)) return { rows: extra.devices || [] };
      if (/FROM\s+voip_call_logs/i.test(s)) return { rows: extra.voipLogs || [] };
      return { rows: [] };
    },
  };
}

test("getTelegramConfig mantém compatibilidade com telegram_vpn_only legado", async () => {
  const dbTrue = createMockDb({ telegram_enabled: "true", telegram_vpn_only: "true" });
  const cfgTrue = await getTelegramConfig(dbTrue);
  assert.equal(cfgTrue.enabled, true);
  assert.equal(cfgTrue.notifyInfra, true);
  assert.equal(cfgTrue.notifyDevices, false);
  assert.equal(cfgTrue.notifyFlapping, true);
  assert.equal(cfgTrue.notifyMassOutage, true);
  assert.equal(cfgTrue.notifyVoipAccounts, true);
  assert.equal(cfgTrue.notifyVoipMissed, false);

  const dbFalse = createMockDb({ telegram_enabled: "true", telegram_vpn_only: "false" });
  const cfgFalse = await getTelegramConfig(dbFalse);
  assert.equal(cfgFalse.notifyDevices, true);
  assert.equal(cfgFalse.vpnOnly, false);

  const dbOverride = createMockDb({
    telegram_vpn_only: "true",
    telegram_notify_devices: "true",
    telegram_notify_voip_missed: "true",
    telegram_daily_voip_pdf: "true",
    telegram_daily_voip_time: "09:15",
  });
  const cfgOv = await getTelegramConfig(dbOverride);
  assert.equal(cfgOv.notifyDevices, true);
  assert.equal(cfgOv.notifyVoipMissed, true);
  assert.equal(cfgOv.dailyVoipPdf, true);
  assert.equal(cfgOv.dailyVoipTime, "09:15");
});

test("toPublicTelegramConfig nunca expõe botToken e retorna todas as flags novas", async () => {
  const db = createMockDb({
    telegram_enabled: "true",
    telegram_bot_token: encryptSecret("123456:SECRET_TOKEN"),
    telegram_chat_id: "99999",
    telegram_notify_voip_accounts: "false",
  });
  const cfg = await getTelegramConfig(db);
  const pub = toPublicTelegramConfig(cfg, true);

  assert.equal(pub.botToken, undefined);
  assert.equal(pub.hasToken, true);
  assert.equal(pub.isSqlite, true);
  assert.equal(pub.notifyVoipAccounts, false);
  assert.equal(pub.dailyVoipTime, "08:00");
});

test("buildStatusMessage, buildVoipMessage e buildMenuKeyboard renderizam corretamente", async () => {
  const db = createMockDb(
    { app_company_name: "Minha Central" },
    {
      condos: [{ id: 1, name: "Cond. Alpha" }],
      devices: [
        { id: 1, type: "vpn", status: "online", sip_enabled: false },
        { id: 2, type: "facial", status: "online", sip_enabled: true, sip_registered: true },
      ],
      voipLogs: [
        { status: "answered", wait_seconds: 8, via_ai: true },
        { status: "missed", wait_seconds: 22, via_ai: false },
      ],
    }
  );

  const statusMsg = await buildStatusMessage(db);
  assert.match(statusMsg, /Minha Central/);
  assert.match(statusMsg, /Central VoIP/);

  const voipMsg = await buildVoipMessage(db);
  assert.match(voipMsg, /Central de Atendimento VoIP/);
  assert.match(voipMsg, /SLA ≤ 15s:.*100%/);
  assert.match(voipMsg, /Via IA:.*1/);

  const kb = buildMenuKeyboard();
  assert.equal(kb.reply_markup.keyboard.length, 4);
  for (const row of kb.reply_markup.keyboard) {
    assert.equal(row.length, 2, "Cada linha do menu Telegram deve ter exatamente 2 botões");
  }
  const labels = kb.reply_markup.keyboard.flat().map((b) => b.text);
  assert.ok(labels.some((t) => t.includes("Parceiros")));
  assert.ok(labels.some((t) => t.includes("Relatórios")));

  // Também garante simetria 4x2 quando voip_center está desligado
  resetLicenseStateForTests({ enforced: true, active: true, features: { voip_center: false, digifort: true, telegram: true } });
  try {
    const kbNoVoip = buildMenuKeyboard();
    assert.equal(kbNoVoip.reply_markup.keyboard.length, 4);
    for (const row of kbNoVoip.reply_markup.keyboard) {
      assert.equal(row.length, 2, "Cada linha deve continuar 2 botões sem voip_center");
    }
    assert.ok(kbNoVoip.reply_markup.keyboard.flat().some((b) => b.text.includes("Picos Hoje")));
  } finally {
    resetLicenseStateForTests();
  }
});

test("listDistinctPartners, resolvePartnerArg e menus inline respeitam parceiros e limite de 64 bytes", async () => {
  const db = createMockDb(
    {},
    {
      partners: [{ name: "2BSpace" }, { name: "FoxProtege" }],
      condos: [
        { partner: "2bspace" }, // duplicata case-insensitive
        { partner: "" }, // próprios / sem parceiro
      ],
      dvrPartners: [{ partner: "Parceiro Novo" }],
    }
  );

  const { list, hasUnassigned } = await listDistinctPartners(db);
  assert.deepEqual(list, ["2BSpace", "FoxProtege", "Parceiro Novo"]);
  assert.equal(hasUnassigned, true);

  assert.equal(await resolvePartnerArg(db, "2b"), "2BSpace");
  assert.equal(await resolvePartnerArg(db, "foxprotege"), "FoxProtege");
  assert.equal(await resolvePartnerArg(db, "proprios"), "__none__");
  assert.equal(await resolvePartnerArg(db, "inexistente"), null);

  const picker = await buildPartnersInlineMessage(db);
  const inlineBtns = picker.extra.reply_markup.inline_keyboard.flat();
  assert.ok(inlineBtns.some((b) => b.callback_data === "pf:2BSpace"));
  assert.ok(inlineBtns.some((b) => b.callback_data === "pf:__none__"));
  assert.ok(inlineBtns.some((b) => b.callback_data === "pf_all"));
  for (const b of inlineBtns) {
    assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64);
  }

  const reports = buildReportsInlineMessage();
  const repBtns = reports.extra.reply_markup.inline_keyboard.flat();
  assert.ok(repBtns.some((b) => b.callback_data === "rep:final"));
  assert.ok(repBtns.some((b) => b.callback_data === "rep:partners"));
  assert.ok(repBtns.some((b) => b.callback_data === "rep:voip"));
  for (const b of repBtns) {
    assert.ok(Buffer.byteLength(b.callback_data, "utf8") <= 64);
  }
});
