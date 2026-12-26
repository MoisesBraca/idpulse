process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || "test-telegram-key-32bytes-padding!";

const test = require("node:test");
const assert = require("node:assert/strict");
const { getTelegramConfig, toPublicTelegramConfig } = require("../services/telegram");
const { encryptSecret } = require("../services/secrets");
const { buildStatusMessage, buildVoipMessage, buildMenuKeyboard } = require("../workers/telegramBot");

function createMockDb(settingsMap = {}, extra = {}) {
  return {
    async query(sql) {
      const s = String(sql);
      if (/FROM\s+settings/i.test(s)) {
        const rows = Object.entries(settingsMap).map(([key, value]) => ({ key, value }));
        return { rows };
      }
      if (/FROM\s+condos/i.test(s)) return { rows: extra.condos || [] };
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
  const labels = kb.reply_markup.keyboard.flat().map((b) => b.text);
  assert.ok(labels.some((t) => t.includes("Central VoIP")));
  assert.ok(labels.some((t) => t.includes("PDF VoIP")));
  assert.ok(labels.some((t) => t.includes("Relatório Final")));
});
