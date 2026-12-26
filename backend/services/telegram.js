const axios = require("axios");
const fs = require("fs");
const { decryptSecret, encryptBuffer } = require("./secrets");

// Guardas contra sobreposição dos relatórios agendados (o setInterval de 5 min
// não espera a execução anterior terminar).
let weeklyPdfRunning = false;
let dailyStatusPdfRunning = false;
let dailyDigifortPdfRunning = false;
let dailyVoipPdfRunning = false;

const VOIP_MISSED_COOLDOWN_MS = 2 * 60 * 1000;
const voipMissedLastAt = new Map();
const SECURITY_ALERT_COOLDOWN_MS = 5 * 60 * 1000;
const securityAlertLastAt = new Map();

function formatDuration(seconds) {
  if (!seconds || seconds < 1) return "";
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${mins}min ${secs}s`;
  if (mins > 0) return `${mins}min ${secs}s`;
  return `${secs}s`;
}

function parseChatIds(raw) {
  return String(raw || "")
    .split(/[,;\s]+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function slugifyFilename(str) {
  return String(str || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .slice(0, 32);
}

async function answerTelegramCallback(botToken, callbackQueryId, text = "") {
  if (!botToken || !callbackQueryId) return;
  try {
    const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/answerCallbackQuery`;
    await axios.post(
      url,
      {
        callback_query_id: callbackQueryId,
        text: String(text || "").slice(0, 180),
      },
      { timeout: 5000 }
    );
  } catch { /* ignora timeout de callback */ }
}

async function getTelegramConfig(db) {
  try {
    const res = await db.query(
      `SELECT key, value FROM settings
       WHERE key IN (
         'telegram_enabled', 'telegram_bot_token', 'telegram_chat_id',
         'telegram_vpn_only', 'telegram_daily_backup', 'telegram_last_backup_date',
         'telegram_weekly_pdf', 'telegram_last_weekly_pdf_date',
         'telegram_daily_status_pdf', 'telegram_daily_status_time', 'telegram_last_daily_status_date',
         'telegram_notify_infra', 'telegram_notify_devices', 'telegram_notify_flapping', 'telegram_notify_mass_outage',
         'telegram_notify_voip_accounts', 'telegram_notify_voip_missed',
         'telegram_daily_voip_pdf', 'telegram_daily_voip_time', 'telegram_last_daily_voip_date'
       )`
    );
    const map = {};
    for (const row of res.rows) {
      map[row.key] = row.value;
    }
    const chatId = map.telegram_chat_id || "";
    // Compatibilidade: instalações antigas só tinham "apenas VPN" (telegram_vpn_only).
    const legacyVpnOnly = map.telegram_vpn_only !== "false";
    const notifyDevices = map.telegram_notify_devices !== undefined
      ? map.telegram_notify_devices === "true"
      : !legacyVpnOnly;
    return {
      enabled: map.telegram_enabled === "true",
      botToken: decryptSecret(map.telegram_bot_token || ""),
      chatId,
      chatIds: parseChatIds(chatId),
      // Alertas por categoria (substitui o antigo "apenas VPN")
      notifyInfra: map.telegram_notify_infra !== "false",
      notifyDevices,
      notifyFlapping: map.telegram_notify_flapping !== "false",
      notifyMassOutage: map.telegram_notify_mass_outage !== "false",
      notifyVoipAccounts: map.telegram_notify_voip_accounts !== "false",
      notifyVoipMissed: map.telegram_notify_voip_missed === "true",
      vpnOnly: !notifyDevices,
      // Backup do banco é opt-in (contém dados sensíveis mesmo criptografado).
      dailyBackup: map.telegram_daily_backup === "true",
      lastBackupDate: map.telegram_last_backup_date || "",
      weeklyPdf: map.telegram_weekly_pdf !== "false",
      lastWeeklyPdfDate: map.telegram_last_weekly_pdf_date || "",
      dailyStatusPdf: map.telegram_daily_status_pdf === "true",
      dailyStatusTime: map.telegram_daily_status_time || "07:30",
      lastDailyStatusDate: map.telegram_last_daily_status_date || "",
      dailyVoipPdf: map.telegram_daily_voip_pdf === "true",
      dailyVoipTime: map.telegram_daily_voip_time || "08:00",
      lastDailyVoipDate: map.telegram_last_daily_voip_date || "",
    };
  } catch {
    return {
      enabled: false,
      botToken: "",
      chatId: "",
      chatIds: [],
      notifyInfra: true,
      notifyDevices: false,
      notifyFlapping: true,
      notifyMassOutage: true,
      notifyVoipAccounts: true,
      notifyVoipMissed: false,
      vpnOnly: true,
      dailyBackup: false,
      lastBackupDate: "",
      weeklyPdf: true,
      lastWeeklyPdfDate: "",
      dailyStatusPdf: false,
      dailyStatusTime: "07:30",
      lastDailyStatusDate: "",
      dailyVoipPdf: false,
      dailyVoipTime: "08:00",
      lastDailyVoipDate: "",
    };
  }
}

/** Versão segura (sem token) da configuração, usada pelas rotas de Configurações */
function toPublicTelegramConfig(cfg, isSqlite = false) {
  return {
    enabled: cfg.enabled,
    hasToken: Boolean(cfg.botToken),
    chatId: cfg.chatId,
    notifyInfra: cfg.notifyInfra,
    notifyDevices: cfg.notifyDevices,
    notifyFlapping: cfg.notifyFlapping,
    notifyMassOutage: cfg.notifyMassOutage,
    notifyVoipAccounts: cfg.notifyVoipAccounts,
    notifyVoipMissed: cfg.notifyVoipMissed,
    vpnOnly: cfg.vpnOnly,
    dailyBackup: cfg.dailyBackup,
    lastBackupDate: cfg.lastBackupDate,
    weeklyPdf: cfg.weeklyPdf,
    lastWeeklyPdfDate: cfg.lastWeeklyPdfDate,
    dailyStatusPdf: cfg.dailyStatusPdf,
    dailyStatusTime: cfg.dailyStatusTime,
    lastDailyStatusDate: cfg.lastDailyStatusDate,
    dailyVoipPdf: cfg.dailyVoipPdf,
    dailyVoipTime: cfg.dailyVoipTime,
    lastDailyVoipDate: cfg.lastDailyVoipDate,
    isSqlite,
  };
}

async function upsertSetting(db, key, value) {
  const existing = await db.query("SELECT key FROM settings WHERE key = $1", [key]);
  if (existing.rows.length > 0) {
    await db.query("UPDATE settings SET value = $1 WHERE key = $2", [String(value), key]);
  } else {
    await db.query("INSERT INTO settings (key, value) VALUES ($1, $2)", [key, String(value)]);
  }
}

async function sendTelegramRaw(botToken, chatId, text, extraPayload = {}) {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendMessage`;
  await axios.post(
    url,
    {
      chat_id: chatId,
      text,
      parse_mode: "HTML",
      disable_web_page_preview: true,
      ...extraPayload,
    },
    { timeout: 8000 }
  );
}

async function sendTelegramDocument(botToken, chatId, fileBuffer, filename, caption) {
  const url = `https://api.telegram.org/bot${encodeURIComponent(botToken)}/sendDocument`;
  const form = new FormData();
  form.append("chat_id", String(chatId));
  if (caption) {
    form.append("caption", caption);
    form.append("parse_mode", "HTML");
  }
  form.append("document", new Blob([fileBuffer], { type: "application/octet-stream" }), filename);

  const res = await fetch(url, { method: "POST", body: form });
  if (!res.ok) {
    const body = await res.text().catch(() => "");
    throw new Error(`HTTP ${res.status} ${body.slice(0, 160)}`);
  }
}

async function sendDatabaseBackupToTelegram(db, targetChatId = null) {
  if (db.driver !== "sqlite" || !db.dbPath) {
    throw new Error("Backup automático por arquivo disponível apenas no modo SQLite (instalador Windows).");
  }

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) {
    throw new Error("Bot Token do Telegram não configurado.");
  }

  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) {
    throw new Error("Chat ID do Telegram não configurado.");
  }

  if (typeof db.flush === "function") {
    db.flush();
  }

  if (!fs.existsSync(db.dbPath)) {
    throw new Error("Arquivo de banco de dados ainda não foi gravado no disco.");
  }

  const plainBuf = fs.readFileSync(db.dbPath);
  // Nunca envia o banco em texto puro para a nuvem do Telegram.
  const encBuf = encryptBuffer(plainBuf);
  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `idpulse_backup_${dateTag}.db.enc`;
  const sizeKb = Math.round(encBuf.length / 1024);
  const caption = [
    `🔐 <b>Backup Criptografado — ID Pulse (Grupo FOX Protege)</b>`,
    `📅 ${new Date().toLocaleString("pt-BR")}`,
    `📦 Tamanho: ${sizeKb} KB`,
    ``,
    `Para restaurar, use a mesma DATA_ENCRYPTION_KEY deste servidor.`,
  ].join("\n");

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, encBuf, filename, caption);
  }
  return { filename, sizeKb, count: destinations.length, encrypted: true };
}

async function checkDailyTelegramBackup(db) {
  try {
    if (db.driver !== "sqlite") return;
    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.dailyBackup || !cfg.botToken || cfg.chatIds.length === 0) return;

    const now = new Date();
    const today = now.toISOString().slice(0, 10);
    if (cfg.lastBackupDate === today) return;
    // Envia a partir das 03:00 do dia (ou na primeira vez que o PC ligar no dia)
    if (now.getHours() < 3) return;

    await sendDatabaseBackupToTelegram(db);
    await upsertSetting(db, "telegram_last_backup_date", today);
    console.log(`✅ [Backup Telegram] Cópia diária do banco enviada (${today}).`);
  } catch (err) {
    console.warn("[Backup Telegram] Aviso:", err.message);
  }
}

function escapeHtml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;");
}

async function notifyTelegramEvent(db, ev, extra = {}) {
  const cfg = await getTelegramConfig(db);
  if (!cfg.enabled || !cfg.botToken || cfg.chatIds.length === 0) return;
  const isInfra = ev.event_type === "VPN" || ev.event_type === "VOIP";
  if (isInfra && !cfg.notifyInfra) return;
  if (!isInfra && !cfg.notifyDevices) return;

  const isRecovery = ev.status === "ONLINE" || ev.status === "SIP OK" || ev.status === "VPN OK" || ev.status === "VOIP OK";
  const emoji = (ev.event_type === "VPN" || ev.event_type === "VOIP")
    ? (isRecovery ? "✅" : "🚨")
    : (isRecovery ? "✅" : "⚠️");

  const timeStr = new Date().toLocaleString("pt-BR");
  const lines = [
    `${emoji} <b>${escapeHtml(ev.status || ev.event_type)} — ${escapeHtml(ev.condo_name)}</b>`,
    `📍 <b>Dispositivo:</b> ${escapeHtml(ev.device_name)}`,
    `🌐 <b>IP:</b> <code>${escapeHtml(ev.event_type === "VPN" || !ev.port || ev.port === "0" ? ev.ip : `${ev.ip}:${ev.port}`)}</code>`,
  ];

  if (ev.event_type === "SIP" && ev.sip_ramal) {
    lines.push(`📞 <b>Ramal SIP:</b> ${escapeHtml(ev.sip_ramal)}`);
  }
  if (ev.event_type === "VPN" && !isRecovery && extra.affectedCount > 0) {
    lines.push(`⚡ <b>Impacto:</b> ${extra.affectedCount} aparelho${extra.affectedCount > 1 ? "s" : ""} neste condomínio`);
  }
  if (isRecovery && ev.duration_seconds) {
    lines.push(`⏱️ <b>Tempo fora do ar:</b> ${formatDuration(ev.duration_seconds)}`);
  }
  if (ev.details) {
    lines.push(`ℹ️ ${escapeHtml(ev.details)}`);
  }
  lines.push(`🕒 ${timeStr}`);

  const message = lines.join("\n");
  for (const cid of cfg.chatIds) {
    try {
      await sendTelegramRaw(cfg.botToken, cid, message);
    } catch (err) {
      console.warn(`[Telegram] Falha ao enviar alerta para ${cid}:`, err.message);
    }
  }
}

async function notifyFlappingTelegram(db, ev, dropCount) {
  const cfg = await getTelegramConfig(db);
  if (!cfg.enabled || !cfg.notifyFlapping || !cfg.botToken || cfg.chatIds.length === 0) return;

  const message = [
    `⚡ <b>INSTABILIDADE CRÔNICA DETECTADA</b>`,
    `🏢 <b>Condomínio:</b> ${escapeHtml(ev.condo_name)}`,
    `📍 <b>Equipamento:</b> ${escapeHtml(ev.device_name)} (<code>${escapeHtml(ev.ip)}</code>)`,
    `🔁 <b>Ocorrências:</b> ${dropCount} quedas nas últimas 2 horas`,
    `ℹ️ Verifique fonte de alimentação, cabo de rede ou oscilação de internet antes que o cliente reclame.`,
    `🕒 ${new Date().toLocaleString("pt-BR")}`,
  ].join("\n");

  for (const cid of cfg.chatIds) {
    try {
      await sendTelegramRaw(cfg.botToken, cid, message);
    } catch (err) {
      console.warn(`[Telegram] Falha ao enviar alerta de instabilidade para ${cid}:`, err.message);
    }
  }
}

async function sendExecutivePdfToTelegram(db, days = 7, targetChatId = null) {
  const { generateCallsPdf } = require("./pdfReport");
  const { getAppSettings } = require("./appSettings");

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) throw new Error("Bot Token do Telegram não configurado.");
  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) throw new Error("Chat ID do Telegram não configurado.");

  const now = new Date();
  const since = new Date(now);
  since.setDate(since.getDate() - days);
  since.setHours(0, 0, 0, 0);

  const res = await db.query("SELECT * FROM calls WHERE started_at >= $1 ORDER BY started_at DESC", [since]);
  const rows = res.rows;

  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const condoMap = new Map();
  let totalDuration = 0;
  let durationCount = 0;
  let maxConcurrent = 0;
  let maxConcurrentAt = null;

  for (const c of rows) {
    const dt = new Date(c.started_at);
    if (!Number.isNaN(dt.getTime())) {
      const hr = dt.getHours();
      if (hr >= 0 && hr < 24) byHour[hr].count++;
    }
    const dur = Number(c.duration_seconds) || 0;
    if (dur > 0) {
      totalDuration += dur;
      durationCount++;
    }
    const conc = Number(c.concurrent_peak) || 1;
    if (conc > maxConcurrent) {
      maxConcurrent = conc;
      maxConcurrentAt = c.started_at;
    }
    const key = c.condo_id || c.condo_name || "Desconhecido";
    if (!condoMap.has(key)) {
      condoMap.set(key, { condoName: c.condo_name || "Desconhecido", count: 0, totalDur: 0, durCount: 0 });
    }
    const entry = condoMap.get(key);
    entry.count++;
    if (dur > 0) {
      entry.totalDur += dur;
      entry.durCount++;
    }
  }

  let peakHour = { hour: 0, count: 0 };
  for (const h of byHour) {
    if (h.count > peakHour.count) peakHour = h;
  }
  const byCondo = Array.from(condoMap.values())
    .map((c) => ({
      condoName: c.condoName,
      count: c.count,
      avgDuration: c.durCount > 0 ? Math.round(c.totalDur / c.durCount) : 0,
    }))
    .sort((a, b) => b.count - a.count);

  const appCfg = await getAppSettings(db);
  const periodLabel = days <= 1 ? "Hoje" : `Últimos ${days} dias`;
  const pdfBuf = await generateCallsPdf({
    rows,
    byHour,
    byCondo,
    peakHour,
    maxConcurrent,
    maxConcurrentAt,
    avgDuration: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
    periodLabel,
    scopeLabel: "Todos os condomínios",
    companyName: appCfg.companyName,
    customLogoBase64: appCfg.companyLogoBase64,
  });

  const dateTag = now.toISOString().slice(0, 10);
  const filename = `relatorio_executivo_${days}d_${dateTag}.pdf`;
  const caption = `📄 <b>Relatório Executivo de Atendimentos (${periodLabel})</b>\n📊 Total: ${rows.length} ligações • 🔥 Pico: ${peakHour.count > 0 ? `${String(peakHour.hour).padStart(2, "0")}h (${peakHour.count})` : "--"} • 👥 Máx. simultâneas: ${maxConcurrent}`;

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, pdfBuf, filename, caption);
  }
  return { filename, totalCalls: rows.length };
}

async function checkWeeklyPdfReport(db) {
  try {
    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.weeklyPdf || !cfg.botToken || cfg.chatIds.length === 0) return;

    const now = new Date();
    // Segunda-feira (getDay() === 1) a partir das 08:00
    if (now.getDay() !== 1 || now.getHours() < 8) return;
    const today = now.toISOString().slice(0, 10);
    if (cfg.lastWeeklyPdfDate === today) return;
    if (weeklyPdfRunning) return;

    weeklyPdfRunning = true;
    try {
      await sendExecutivePdfToTelegram(db, 7);
      await upsertSetting(db, "telegram_last_weekly_pdf_date", today);
      console.log(`✅ [PDF Semanal Telegram] Relatório executivo enviado (${today}).`);
    } finally {
      weeklyPdfRunning = false;
    }
  } catch (err) {
    console.warn("[PDF Semanal Telegram] Aviso:", err.message);
  }
}

async function sendStatusReportPdfToTelegram(db, targetChatId = null, partnerFilter = null) {
  const { generateCondosStatusPdf } = require("./pdfReport");
  const { getAppSettings } = require("./appSettings");
  const { checkDevice } = require("./monitor");

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) throw new Error("Bot Token do Telegram não configurado.");
  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) throw new Error("Chat ID do Telegram não configurado.");

  let condos = (await db.query("SELECT * FROM condos ORDER BY name")).rows;
  let scopeLabel = "Todos os condomínios";
  if (partnerFilter) {
    if (partnerFilter === "__none__") {
      condos = condos.filter((c) => !String(c.partner || "").trim());
      scopeLabel = "Próprios / Sem Parceiro";
    } else {
      const targetLower = partnerFilter.toLowerCase();
      condos = condos.filter((c) => String(c.partner || "").trim().toLowerCase() === targetLower);
      scopeLabel = `Parceiro: ${partnerFilter}`;
    }
  }
  const condoIds = new Set(condos.map((c) => Number(c.id)));
  let devices = (await db.query("SELECT * FROM devices ORDER BY type, name")).rows
    .filter((d) => !partnerFilter || condoIds.has(Number(d.condo_id)));

  // Teste ao vivo de todos os equipamentos (VPNs, NVRs/DVRs, Faciais e Controladoras)
  if (devices.length > 0) {
    const condoNameById = new Map(condos.map((c) => [c.id, c.name]));
    const updated = [];
    let idx = 0;
    const workers = Array.from({ length: Math.min(12, devices.length) }, async () => {
      while (idx < devices.length) {
        const cur = idx++;
        const dev = { ...devices[cur], condo_name: condoNameById.get(devices[cur].condo_id) || "" };
        try {
          updated[cur] = (await checkDevice(db, dev)) || dev;
        } catch {
          updated[cur] = dev;
        }
      }
    });
    await Promise.all(workers);
    devices = updated;
  }

  const orderWeight = { vpn: 0, nvr: 1, facial: 2, centralizadora: 3 };
  const condosData = condos.map((c) => ({
    id: c.id,
    name: c.name,
    city: c.city || "",
    partner: c.partner || "",
    devices: devices
      .filter((d) => d.condo_id === c.id)
      .sort((a, b) => (orderWeight[a.type] ?? 9) - (orderWeight[b.type] ?? 9)),
  }));

  const appCfg = await getAppSettings(db);
  const pdfBuf = await generateCondosStatusPdf({
    condosData,
    scopeLabel,
    liveChecked: true,
    companyName: appCfg.companyName,
    customLogoBase64: appCfg.companyLogoBase64,
  });

  const total = devices.length;
  const online = devices.filter((d) => d.status === "online" && !(d.sip_enabled && d.sip_registered === false)).length;
  const offline = total - online;
  const nvrs = devices.filter((d) => d.type === "nvr");
  const nvrOn = nvrs.filter((d) => d.status === "online").length;

  const dateTag = new Date().toISOString().slice(0, 10);
  const pSlug = partnerFilter ? `_${slugifyFilename(partnerFilter === "__none__" ? "proprios" : partnerFilter)}` : "";
  const filename = `relatorio_equipamentos${pSlug}_${dateTag}.pdf`;
  const partnerLabel = partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : partnerFilter;
  const caption = [
    `📋 <b>Relatório de Equipamentos${partnerFilter ? ` — ${escapeHtml(partnerLabel)}` : " (Teste ao Vivo)"}</b>`,
    partnerFilter ? `🤝 Parceiro: <b>${escapeHtml(partnerLabel)}</b>` : null,
    `🏢 Condomínios: ${condos.length} • ✅ Online: ${online}/${total} • 🔴 Falha: ${offline}`,
    nvrs.length > 0 ? `🎥 NVRs/DVRs: ${nvrOn}/${nvrs.length} online` : null,
  ].filter(Boolean).join("\n");

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, pdfBuf, filename, caption);
  }
  return { filename, total, online, offline };
}

async function checkDailyStatusPdfReport(db) {
  try {
    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.dailyStatusPdf || !cfg.botToken || cfg.chatIds.length === 0) return;

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (cfg.lastDailyStatusDate === today) return;

    const m = String(cfg.dailyStatusTime || "07:30").match(/^(\d{1,2}):(\d{2})$/);
    const targetMin = m ? Number(m[1]) * 60 + Number(m[2]) : 7 * 60 + 30;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (nowMin < targetMin) return;
    if (dailyStatusPdfRunning) return;

    dailyStatusPdfRunning = true;
    try {
      await sendStatusReportPdfToTelegram(db);
      await upsertSetting(db, "telegram_last_daily_status_date", today);
      console.log(`✅ [PDF Diário Equipamentos] Relatório enviado (${today} ${cfg.dailyStatusTime}).`);
    } finally {
      dailyStatusPdfRunning = false;
    }
  } catch (err) {
    console.warn("[PDF Diário Equipamentos] Aviso:", err.message);
  }
}

async function sendDigifortPdfToTelegram(db, targetChatId = null, partnerFilter = null, partnerFilters = null) {
  const { runDigifortCheck, getDigifortConfig } = require("./digifort");
  const { generateDigifortCftvPdf } = require("./pdfReport");
  const { getAppSettings } = require("./appSettings");

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) throw new Error("Bot Token do Telegram não configurado.");
  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) throw new Error("Chat ID do Telegram não configurado.");

  const digiCfg = await getDigifortConfig(db);
  if (!digiCfg.host) throw new Error("Servidor Digifort não configurado.");

  const explicitFilters = Array.isArray(partnerFilters) && partnerFilters.length > 0
    ? partnerFilters
    : (!partnerFilter && Array.isArray(digiCfg.dailyPartners) && digiCfg.dailyPartners.length > 0
        ? digiCfg.dailyPartners
        : null);

  const reportData = await runDigifortCheck(db, {
    doPing: digiCfg.pingDvrs,
    partnerFilter: explicitFilters ? null : (partnerFilter || null),
    partnerFilters: explicitFilters,
    includeIgnored: false,
  });
  const appCfg = await getAppSettings(db);
  let scopeLabel = "Todos os parceiros";
  if (explicitFilters && explicitFilters.length > 0) {
    scopeLabel = explicitFilters.length === 1
      ? (explicitFilters[0] === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${explicitFilters[0]}`)
      : `${explicitFilters.length} parceiros selecionados`;
  } else if (partnerFilter) {
    scopeLabel = partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilter}`;
  }

  const pdfBuf = await generateDigifortCftvPdf({
    reportData,
    scopeLabel,
    companyName: appCfg.companyName,
    customLogoBase64: appCfg.companyLogoBase64,
  });

  const s = reportData.summary || {};
  const dateTag = new Date().toISOString().slice(0, 10);
  const singlePartnerName = partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : partnerFilter;
  const pSlug = partnerFilter ? `_${slugifyFilename(partnerFilter === "__none__" ? "proprios" : partnerFilter)}` : "";
  const filename = `relatorio_cftv${pSlug}_${dateTag}.pdf`;
  const caption = [
    `🎥 <b>Relatório de CFTV — Digifort${partnerFilter ? ` (${escapeHtml(singlePartnerName)})` : ""}</b>`,
    partnerFilter ? `🤝 Parceiro: <b>${escapeHtml(singlePartnerName)}</b>` : null,
    `📼 DVRs/NVRs: ${s.totalDvrs || 0}${s.pingTestedCount > 0 ? ` (Ping: ${s.pingOnlineCount}/${s.pingTestedCount} OK)` : ""}`,
    `📷 Câmeras: ✅ ${s.workingCameras || 0}/${s.activeCameras || 0} OK • 🔴 ${s.offlineCameras || 0} com falha`,
    !partnerFilter ? `🤝 Seções/Parceiros: ${s.sectionsCount || 0} (PR: ${s.prCount || 0} • PF: ${s.pfCount || 0})` : null,
  ].filter(Boolean).join("\n");

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, pdfBuf, filename, caption);
  }
  return { filename, summary: s };
}

async function sendUnifiedFinalPdfToTelegram(db, targetChatId = null, partnerFilter = null, partnerFilters = null) {
  const { runDigifortCheck, getDigifortConfig, assembleUnifiedFinalReport } = require("./digifort");
  const { generateUnifiedFinalPdf } = require("./pdfReport");
  const { getAppSettings } = require("./appSettings");
  const { checkDevice } = require("./monitor");

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) throw new Error("Bot Token do Telegram não configurado.");
  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) throw new Error("Chat ID do Telegram não configurado.");

  const digiCfg = await getDigifortConfig(db);
  const explicitFilters = Array.isArray(partnerFilters) && partnerFilters.length > 0
    ? partnerFilters
    : (!partnerFilter && Array.isArray(digiCfg.dailyPartners) && digiCfg.dailyPartners.length > 0
        ? digiCfg.dailyPartners
        : null);

  let condos = (await db.query("SELECT * FROM condos ORDER BY name")).rows;
  if (explicitFilters && explicitFilters.length > 0) {
    const pSet = new Set(explicitFilters.map((p) => p.toLowerCase()));
    const incNone = pSet.has("__none__");
    condos = condos.filter((c) => {
      const cp = String(c.partner || "").trim().toLowerCase();
      return cp ? pSet.has(cp) : incNone;
    });
  } else if (partnerFilter) {
    if (partnerFilter === "__none__") {
      condos = condos.filter((c) => !String(c.partner || "").trim());
    } else {
      condos = condos.filter(
        (c) => String(c.partner || "").trim().toLowerCase() === partnerFilter.toLowerCase()
      );
    }
  }

  const condoIds = new Set(condos.map((c) => Number(c.id)));
  let devices = (await db.query("SELECT * FROM devices ORDER BY type, name")).rows
    .filter((d) => condoIds.has(Number(d.condo_id)));

  if (devices.length > 0) {
    const condoNameById = new Map(condos.map((c) => [c.id, c.name]));
    const updated = [];
    let idx = 0;
    const workers = Array.from({ length: Math.min(12, devices.length) }, async () => {
      while (idx < devices.length) {
        const cur = idx++;
        const dev = { ...devices[cur], condo_name: condoNameById.get(devices[cur].condo_id) || "" };
        try {
          updated[cur] = (await checkDevice(db, dev)) || dev;
        } catch {
          updated[cur] = dev;
        }
      }
    });
    await Promise.all(workers);
    devices = updated;
  }

  const orderWeight = { vpn: 0, voip: 1, facial: 2, centralizadora: 3, nvr: 4 };
  const condosData = condos.map((c) => ({
    id: c.id,
    name: c.name,
    city: c.city || "",
    partner: c.partner || "",
    devices: devices
      .filter((d) => Number(d.condo_id) === Number(c.id))
      .sort((a, b) => (orderWeight[a.type] ?? 9) - (orderWeight[b.type] ?? 9))
      .map(({ senha: _ignored, ...safe }) => safe),
  }));

  let digifortData = null;
  let digifortError = null;
  if (digiCfg.host) {
    try {
      digifortData = await runDigifortCheck(db, {
        doPing: digiCfg.pingDvrs,
        partnerFilter: explicitFilters ? null : (partnerFilter || null),
        partnerFilters: explicitFilters,
        includeIgnored: false,
      });
    } catch (err) {
      digifortError = err.message || "Falha ao consultar Digifort";
    }
  }

  const unifiedData = assembleUnifiedFinalReport({
    condosData,
    digifortData,
    digifortError,
    onlyIssues: false,
  });

  const appCfg = await getAppSettings(db);
  let scopeLabel = "Todos os parceiros";
  if (explicitFilters && explicitFilters.length > 0) {
    scopeLabel = explicitFilters.length === 1
      ? (explicitFilters[0] === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${explicitFilters[0]}`)
      : `${explicitFilters.length} parceiros selecionados`;
  } else if (partnerFilter) {
    scopeLabel = partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilter}`;
  }

  const pdfBuf = await generateUnifiedFinalPdf({
    unifiedData,
    scopeLabel,
    liveChecked: true,
    showIp: false,
    groupByPartner: true,
    companyName: appCfg.companyName,
    customLogoBase64: appCfg.companyLogoBase64,
  });

  const s = unifiedData.summary || {};
  const dateTag = new Date().toISOString().slice(0, 10);
  const singlePartnerName = partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : partnerFilter;
  const pSlug = partnerFilter ? `_${slugifyFilename(partnerFilter === "__none__" ? "proprios" : partnerFilter)}` : "";
  const filename = `relatorio_final${pSlug}_${dateTag}.pdf`;
  const caption = [
    `📋 <b>Relatório Final — Acesso e CFTV${partnerFilter ? ` (${escapeHtml(singlePartnerName)})` : " (Por Parceiro)"}</b>`,
    partnerFilter ? `🤝 Parceiro: <b>${escapeHtml(singlePartnerName)}</b>` : null,
    `🏢 Condomínios: ${s.condosCount || 0} • 🔐 Acesso: ${s.accessOk || 0}/${s.accessTotal || 0} OK`,
    `🎥 CFTV (Digifort): ${s.dvrsTotal || 0} DVRs • 📷 ${s.camerasOk || 0}/${s.camerasTotal || 0} câmeras OK`,
    (s.pendingCount || 0) > 0 ? `⚠️ Pendências: ${s.pendingCount}` : `✅ Tudo operacional`,
  ].filter(Boolean).join("\n");

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, pdfBuf, filename, caption);
  }
  return { filename, summary: s, unified: true };
}

async function checkDailyDigifortPdfReport(db) {
  try {
    const { getDigifortConfig } = require("./digifort");
    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.botToken || cfg.chatIds.length === 0) return;

    const digiCfg = await getDigifortConfig(db);
    if (!digiCfg.enabled || !digiCfg.dailyPdf || !digiCfg.host) return;

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (digiCfg.lastDailyDate === today) return;

    const m = String(digiCfg.dailyTime || "07:30").match(/^(\d{1,2}):(\d{2})$/);
    const targetMin = m ? Number(m[1]) * 60 + Number(m[2]) : 7 * 60 + 30;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (nowMin < targetMin) return;
    if (dailyDigifortPdfRunning) return;

    dailyDigifortPdfRunning = true;
    try {
      if (digiCfg.dailyUnified) {
        await sendUnifiedFinalPdfToTelegram(db);
      } else {
        await sendDigifortPdfToTelegram(db);
      }
      await upsertSetting(db, "digifort_last_daily_date", today);
      console.log(`✅ [PDF Diário Digifort] Relatório ${digiCfg.dailyUnified ? "Final Unificado" : "CFTV"} enviado (${today} ${digiCfg.dailyTime}).`);
    } finally {
      dailyDigifortPdfRunning = false;
    }
  } catch (err) {
    console.warn("[PDF Diário Digifort] Aviso:", err.message);
  }
}

async function notifyVoipAccountTelegram(db, { label, username, server, transport, online, reason = "", durationSeconds = 0 }) {
  const cfg = await getTelegramConfig(db);
  if (!cfg.enabled || !cfg.notifyVoipAccounts || !cfg.botToken || cfg.chatIds.length === 0) return;

  const lines = online
    ? [
        `✅ <b>CONTA SIP ONLINE — Central VoIP</b>`,
        `🎧 <b>Posto:</b> ${escapeHtml(label || username)} (<code>${escapeHtml(username)}</code>)`,
        `🌐 <b>Servidor:</b> <code>${escapeHtml(server || "")}</code> (${escapeHtml(transport || "UDP")})`,
        durationSeconds > 0 ? `⏱️ <b>Tempo offline:</b> ${formatDuration(durationSeconds)}` : null,
        `🕒 ${new Date().toLocaleString("pt-BR")}`,
      ]
    : [
        `🚨 <b>CONTA SIP OFFLINE — Central VoIP</b>`,
        `🎧 <b>Posto:</b> ${escapeHtml(label || username)} (<code>${escapeHtml(username)}</code>)`,
        `🌐 <b>Servidor:</b> <code>${escapeHtml(server || "")}</code> (${escapeHtml(transport || "UDP")})`,
        reason ? `ℹ️ <b>Motivo:</b> ${escapeHtml(reason)}` : null,
        `🕒 ${new Date().toLocaleString("pt-BR")}`,
      ];

  const message = lines.filter(Boolean).join("\n");
  for (const cid of cfg.chatIds) {
    try {
      await sendTelegramRaw(cfg.botToken, cid, message);
    } catch (err) {
      console.warn(`[Telegram] Falha ao enviar alerta SIP ${username} para ${cid}:`, err.message);
    }
  }
}

async function notifyVoipMissedTelegram(db, { condoName, deviceName, callerId, accountLabel, waitSeconds = 0, viaAi = false, note = "" }) {
  const cfg = await getTelegramConfig(db);
  if (!cfg.enabled || !cfg.notifyVoipMissed || !cfg.botToken || cfg.chatIds.length === 0) return;

  const key = String(callerId || condoName || "unknown").toLowerCase();
  const now = Date.now();
  const lastAt = voipMissedLastAt.get(key) || 0;
  if (now - lastAt < VOIP_MISSED_COOLDOWN_MS) return;
  voipMissedLastAt.set(key, now);

  const lines = [
    `📵 <b>CHAMADA PERDIDA — Central VoIP</b>`,
    `🏢 <b>Local:</b> ${escapeHtml(condoName || "Desconhecido")}`,
    `📍 <b>Origem:</b> ${escapeHtml(deviceName || "Interfone")} (<code>${escapeHtml(callerId || "-")}</code>)`,
    accountLabel ? `🎧 <b>Conta:</b> ${escapeHtml(accountLabel)}` : null,
    `⏱️ <b>Espera:</b> ${Math.max(0, Number(waitSeconds) || 0)}s${viaAi ? " • 🤖 Passou pela IA" : ""}`,
    note ? `ℹ️ ${escapeHtml(note)}` : null,
    `🕒 ${new Date().toLocaleString("pt-BR")}`,
  ];

  const message = lines.filter(Boolean).join("\n");
  for (const cid of cfg.chatIds) {
    try {
      await sendTelegramRaw(cfg.botToken, cid, message);
    } catch (err) {
      console.warn(`[Telegram] Falha ao enviar alerta de chamada perdida para ${cid}:`, err.message);
    }
  }
}

async function sendVoipReportPdfToTelegram(db, days = 1, targetChatId = null) {
  const { generateVoipReportPdf } = require("./pdfReport");
  const { getAppSettings } = require("./appSettings");

  const cfg = await getTelegramConfig(db);
  if (!cfg.botToken) throw new Error("Bot Token do Telegram não configurado.");
  const destinations = targetChatId ? [String(targetChatId)] : cfg.chatIds;
  if (destinations.length === 0) throw new Error("Chat ID do Telegram não configurado.");

  const safeDays = Math.min(90, Math.max(1, Number(days) || 1));
  const since = new Date(Date.now() - safeDays * 86400 * 1000);
  const res = await db.query(
    "SELECT * FROM voip_call_logs WHERE ended_at >= $1 ORDER BY ended_at DESC LIMIT 500",
    [since]
  );
  const logs = res.rows || [];
  const appCfg = await getAppSettings(db);
  const periodLabel = safeDays === 1 ? "Últimas 24h" : `Últimos ${safeDays} dias`;

  const pdfBuf = await generateVoipReportPdf({
    logs,
    periodLabel,
    scopeLabel: "Todos os condomínios",
    companyName: appCfg.companyName,
    customLogoBase64: appCfg.companyLogoBase64 || "",
  });

  const answered = logs.filter((l) => l.status === "answered" || l.status === "transferred");
  const missed = logs.length - answered.length;
  const viaAi = logs.filter((l) => Boolean(l.via_ai)).length;
  const slaOk = answered.filter((l) => Number(l.wait_seconds) <= 15).length;
  const slaPct = answered.length ? Math.round((slaOk / answered.length) * 100) : 100;

  const dateTag = new Date().toISOString().slice(0, 10);
  const filename = `relatorio_voip_${safeDays}d_${dateTag}.pdf`;
  const caption = [
    `🎧 <b>Relatório da Central VoIP (${periodLabel})</b>`,
    `📊 Total: ${logs.length} • ✅ Atendidas: ${answered.length} • 📵 Perdidas: ${missed}`,
    `⏱️ SLA ≤ 15s: ${slaPct}% • 🤖 Retidas pela IA: ${viaAi}`,
  ].join("\n");

  for (const cid of destinations) {
    await sendTelegramDocument(cfg.botToken, cid, pdfBuf, filename, caption);
  }
  return { filename, totalCalls: logs.length, answered: answered.length, missed, slaPct, viaAi };
}

async function checkDailyVoipPdfReport(db) {
  try {
    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.dailyVoipPdf || !cfg.botToken || cfg.chatIds.length === 0) return;

    const now = new Date();
    const today = `${now.getFullYear()}-${String(now.getMonth() + 1).padStart(2, "0")}-${String(now.getDate()).padStart(2, "0")}`;
    if (cfg.lastDailyVoipDate === today) return;

    const m = String(cfg.dailyVoipTime || "08:00").match(/^(\d{1,2}):(\d{2})$/);
    const targetMin = m ? Number(m[1]) * 60 + Number(m[2]) : 8 * 60;
    const nowMin = now.getHours() * 60 + now.getMinutes();
    if (nowMin < targetMin) return;
    if (dailyVoipPdfRunning) return;

    dailyVoipPdfRunning = true;
    try {
      await sendVoipReportPdfToTelegram(db, 1);
      await upsertSetting(db, "telegram_last_daily_voip_date", today);
      console.log(`✅ [PDF Diário VoIP] Relatório enviado (${today} ${cfg.dailyVoipTime}).`);
    } finally {
      dailyVoipPdfRunning = false;
    }
  } catch (err) {
    console.warn("[PDF Diário VoIP] Aviso:", err.message);
  }
}

async function notifySecurityTelegram(db, title, details = "") {
  try {
    const key = String(title || "SEGURANCA").trim().toUpperCase();
    const now = Date.now();
    const lastAt = securityAlertLastAt.get(key) || 0;
    if (now - lastAt < SECURITY_ALERT_COOLDOWN_MS) return;

    const cfg = await getTelegramConfig(db);
    if (!cfg.enabled || !cfg.botToken || cfg.chatIds.length === 0) return;

    securityAlertLastAt.set(key, now);
    const lines = [
      `🛡️ <b>Alerta de Segurança — ID Pulse</b>`,
      `<b>Evento:</b> ${escapeHtml(title)}`,
    ];
    if (details) {
      lines.push(`<b>Detalhes:</b> ${escapeHtml(String(details).slice(0, 350))}`);
    }
    lines.push(`🕒 ${new Date().toLocaleString("pt-BR")}`);
    const message = lines.join("\n");

    for (const cid of cfg.chatIds) {
      await sendTelegramRaw(cfg.botToken, cid, message).catch(() => {});
    }
  } catch (err) {
    console.warn("[Telegram Segurança] Aviso:", err.message);
  }
}

module.exports = {
  getTelegramConfig,
  toPublicTelegramConfig,
  upsertSetting,
  parseChatIds,
  sendTelegramRaw,
  sendTelegramDocument,
  answerTelegramCallback,
  slugifyFilename,
  sendDatabaseBackupToTelegram,
  checkDailyTelegramBackup,
  sendExecutivePdfToTelegram,
  checkWeeklyPdfReport,
  sendStatusReportPdfToTelegram,
  checkDailyStatusPdfReport,
  sendDigifortPdfToTelegram,
  sendUnifiedFinalPdfToTelegram,
  checkDailyDigifortPdfReport,
  sendVoipReportPdfToTelegram,
  checkDailyVoipPdfReport,
  notifyTelegramEvent,
  notifyFlappingTelegram,
  notifyVoipAccountTelegram,
  notifyVoipMissedTelegram,
  notifySecurityTelegram,
  formatDuration,
  escapeHtml,
};
