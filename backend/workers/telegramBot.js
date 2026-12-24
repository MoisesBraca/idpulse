const axios = require("axios");
const {
  getTelegramConfig,
  sendTelegramRaw,
  sendDatabaseBackupToTelegram,
  sendExecutivePdfToTelegram,
  sendDigifortPdfToTelegram,
  sendUnifiedFinalPdfToTelegram,
  formatDuration,
  escapeHtml,
} = require("../services/telegram");
const { getActiveCalls } = require("./callWorker");
const { isLicenseActive, hasFeature } = require("../services/license");

let pollingActive = false;
let lastUpdateId = 0;
let pollTimeout = null;

const MENU_KEYBOARD = {
  reply_markup: {
    keyboard: [
      [{ text: "📊 Status" }, { text: "🔴 Offline" }],
      [{ text: "🛡️ VPNs" }, { text: "🏢 Condomínios" }],
      [{ text: "📞 Picos Hoje" }, { text: "📄 PDF 7 Dias" }],
      [{ text: "💾 Backup Agora" }],
    ],
    resize_keyboard: true,
    one_time_keyboard: false,
  },
};

function normalizeCmd(text) {
  return String(text || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/@\w+/g, "")
    .trim();
}

async function buildStatusMessage(db) {
  const condosRes = await db.query("SELECT id, name FROM condos");
  const devRes = await db.query("SELECT id, type, status, sip_enabled, sip_registered FROM devices");
  const devices = devRes.rows;

  const total = devices.length;
  const online = devices.filter((d) => d.status === "online").length;
  const offline = devices.filter((d) => d.status === "offline").length;
  const vpns = devices.filter((d) => d.type === "vpn");
  const vpnsOnline = vpns.filter((d) => d.status === "online").length;
  const sipDevs = devices.filter((d) => d.sip_enabled);
  const sipOk = sipDevs.filter((d) => d.sip_registered === true).length;
  const activeCalls = getActiveCalls();

  const lines = [
    `📊 <b>Resumo Geral — ID Pulse (FOX Protege)</b>`,
    ``,
    `🏢 <b>Condomínios:</b> ${condosRes.rows.length}`,
    `🖥️ <b>Dispositivos:</b> ${total} (✅ ${online} online | 🔴 ${offline} offline)`,
    `🛡️ <b>VPNs:</b> ${vpnsOnline}/${vpns.length} online`,
    `📞 <b>SIP:</b> ${sipOk}/${sipDevs.length} registrados`,
    `🔊 <b>Em chamada agora:</b> ${activeCalls.length}`,
  ];

  if (activeCalls.length > 0) {
    const names = activeCalls.map((c) => `${escapeHtml(c.condoName)} (${c.elapsedSeconds}s)`).join(", ");
    lines.push(`   ↳ ${names}`);
  }

  lines.push(``, `🕒 ${new Date().toLocaleString("pt-BR")}`);
  return lines.join("\n");
}

async function buildOfflineMessage(db) {
  const res = await db.query(
    `SELECT d.*, c.name AS condo_name
     FROM devices d
     LEFT JOIN condos c ON c.id = d.condo_id
     ORDER BY c.name, d.name`
  );
  const failing = res.rows.filter(
    (d) => d.status === "offline" || (d.sip_enabled && d.sip_registered === false)
  );

  if (failing.length === 0) {
    return `✅ <b>Tudo 100% Online!</b>\nNenhuma VPN, facial ou ramal SIP offline no momento.\n🕒 ${new Date().toLocaleString("pt-BR")}`;
  }

  const lines = [`🔴 <b>Itens Offline / Com Falha (${failing.length}):</b>`, ``];
  for (const d of failing.slice(0, 30)) {
    const icon = d.type === "vpn" ? "🚨 VPN" : d.status === "offline" ? "🔴 HTTP" : "📞 SIP";
    const durSec = d.offline_since
      ? Math.max(1, Math.round((Date.now() - new Date(d.offline_since).getTime()) / 1000))
      : 0;
    const dur = durSec ? ` • há ${formatDuration(durSec)}` : "";
    lines.push(`${icon} — <b>${escapeHtml(d.condo_name || "Local")}</b>: ${escapeHtml(d.name)} (<code>${escapeHtml(d.ip)}</code>)${dur}`);
  }
  if (failing.length > 30) {
    lines.push(`... e mais ${failing.length - 30} itens.`);
  }
  return lines.join("\n");
}

async function buildVpnsMessage(db) {
  const res = await db.query(
    `SELECT d.*, c.name AS condo_name
     FROM devices d
     LEFT JOIN condos c ON c.id = d.condo_id
     WHERE d.type = 'vpn'
     ORDER BY d.status DESC, c.name`
  );
  if (res.rows.length === 0) {
    return `🛡️ Nenhuma VPN cadastrada ainda no ID Pulse.`;
  }

  const lines = [`🛡️ <b>Status das VPNs (${res.rows.length}):</b>`, ``];
  for (const v of res.rows) {
    const ok = v.status === "online";
    const icon = ok ? "✅" : "🚨";
    const info = ok ? `${v.latency != null ? `${v.latency}ms` : "OK"}` : "OFFLINE";
    lines.push(`${icon} <b>${escapeHtml(v.condo_name || "Local")}</b> — ${escapeHtml(v.name)} (<code>${escapeHtml(v.ip)}</code>) • ${info}`);
  }
  return lines.join("\n");
}

async function buildCondosMessage(db) {
  const condos = (await db.query("SELECT id, name FROM condos ORDER BY name")).rows;
  const devices = (await db.query("SELECT condo_id, type, status, sip_enabled, sip_registered FROM devices")).rows;

  if (condos.length === 0) return `🏢 Nenhum condomínio cadastrado.`;

  const lines = [`🏢 <b>Condomínios (${condos.length}):</b>`, ``];
  for (const c of condos) {
    const list = devices.filter((d) => d.condo_id === c.id);
    const online = list.filter((d) => d.status === "online").length;
    const vpnOff = list.some((d) => d.type === "vpn" && d.status === "offline");
    const anyOff = list.some((d) => d.status === "offline" || (d.sip_enabled && d.sip_registered === false));
    const icon = vpnOff ? "🚨" : anyOff ? "⚠️" : "✅";
    lines.push(`${icon} <b>${escapeHtml(c.name)}</b>: ${online}/${list.length} online${vpnOff ? " (VPN OFF)" : ""}`);
  }
  return lines.join("\n");
}

async function buildPeaksMessage(db) {
  const now = new Date();
  const startOfDay = new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  const res = await db.query("SELECT * FROM calls WHERE started_at >= $1 ORDER BY started_at DESC", [startOfDay]);
  const rows = res.rows;
  const active = getActiveCalls();

  if (rows.length === 0 && active.length === 0) {
    return `📞 <b>Picos de Atendimento — Hoje</b>\nNenhuma ligação registrada hoje até o momento.`;
  }

  const byHour = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const condoCounts = new Map();
  let maxConc = active.length;
  for (const r of rows) {
    const hr = new Date(r.started_at).getHours();
    if (hr >= 0 && hr < 24) byHour[hr].count++;
    if ((Number(r.concurrent_peak) || 1) > maxConc) maxConc = Number(r.concurrent_peak);
    const cname = r.condo_name || "Desconhecido";
    condoCounts.set(cname, (condoCounts.get(cname) || 0) + 1);
  }

  let peak = { hour: 0, count: 0 };
  for (const h of byHour) {
    if (h.count > peak.count) peak = h;
  }

  const top3 = Array.from(condoCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3);

  const lines = [
    `📞 <b>Picos de Atendimento — Hoje</b>`,
    ``,
    `🔊 <b>Em chamada agora:</b> ${active.length}`,
    `📊 <b>Total hoje:</b> ${rows.length} ligações`,
    `🔥 <b>Horário de pico:</b> ${peak.count > 0 ? `${String(peak.hour).padStart(2, "0")}h (${peak.count} lig.)` : "--"}`,
    `👥 <b>Máx. simultâneas:</b> ${maxConc}`,
  ];

  if (top3.length > 0) {
    lines.push(``, `🏆 <b>Top condomínios hoje:</b>`);
    top3.forEach(([name, count], idx) => {
      lines.push(`${idx + 1}. ${escapeHtml(name)} — <b>${count}</b> lig.`);
    });
  }
  return lines.join("\n");
}

async function handleIncomingMessage(db, botToken, chatId, text) {
  const cmd = normalizeCmd(text);
  let reply = null;

  if (cmd === "/start" || cmd === "/ajuda" || cmd === "ajuda" || cmd === "oi" || cmd === "ola" || cmd === "menu") {
    reply = [
      `👋 <b>Assistente ID Pulse — Grupo FOX Protege</b>`,
      ``,
      `Use os botões abaixo ou digite um comando:`,
      `• /status — resumo completo da central`,
      `• /offline — listar apenas VPNs/faciais/SIP fora`,
      `• /vpns — status e ping de todas as VPNs`,
      `• /condominios — resumo por condomínio`,
      `• /picos — ligações e horário de pico de hoje`,
      `• /pdf — receber o relatório PDF executivo (7 dias)`,
      `• /cftv — receber o relatório PDF de DVRs e câmeras (Digifort)`,
      `• /final — receber o relatório final unificado (Acesso + CFTV por parceiro)`,
      `• /backup — enviar cópia do banco SQLite agora`,
    ].join("\n");
  } else if (cmd === "/status" || cmd.includes("status")) {
    reply = await buildStatusMessage(db);
  } else if (cmd === "/offline" || cmd.includes("offline")) {
    reply = await buildOfflineMessage(db);
  } else if (cmd === "/vpns" || cmd === "/vpn" || cmd.includes("vpn")) {
    reply = await buildVpnsMessage(db);
  } else if (cmd === "/condominios" || cmd.includes("condominio")) {
    reply = await buildCondosMessage(db);
  } else if (cmd === "/picos" || cmd.includes("pico") || cmd.includes("atendimento")) {
    reply = await buildPeaksMessage(db);
  } else if (cmd === "/pdf" || cmd.includes("pdf")) {
    try {
      await sendExecutivePdfToTelegram(db, 7, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/cftv" || cmd === "/cameras" || cmd.includes("cftv") || cmd.includes("digifort")) {
    try {
      await sendDigifortPdfToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF de CFTV: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/final" || cmd.includes("relatorio final")) {
    try {
      await sendUnifiedFinalPdfToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o Relatório Final: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/backup" || cmd.includes("backup")) {
    try {
      await sendDatabaseBackupToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível enviar o backup: ${escapeHtml(err.message)}`;
    }
  }

  if (reply) {
    await sendTelegramRaw(botToken, chatId, reply, MENU_KEYBOARD);
  }
}

async function pollOnce(db) {
  if (!pollingActive) return;

  let nextDelay = 4000;
  try {
    if (!isLicenseActive() || !hasFeature("telegram")) {
      if (pollingActive) pollTimeout = setTimeout(() => pollOnce(db), 15000);
      return;
    }
    const cfg = await getTelegramConfig(db);
    if (cfg.enabled && cfg.botToken && cfg.chatIds.length > 0) {
      const allowedChats = new Set(cfg.chatIds.map(String));
      const url = `https://api.telegram.org/bot${encodeURIComponent(cfg.botToken)}/getUpdates`;
      const res = await axios.get(url, {
        params: {
          offset: lastUpdateId + 1,
          timeout: 10,
          allowed_updates: JSON.stringify(["message"]),
        },
        timeout: 15000,
      });

      const updates = res.data?.result || [];
      for (const upd of updates) {
        if (upd.update_id > lastUpdateId) lastUpdateId = upd.update_id;
        const msg = upd.message;
        if (!msg || !msg.text || !msg.chat?.id) continue;

        const cid = String(msg.chat.id);
        if (!allowedChats.has(cid)) continue;

        await handleIncomingMessage(db, cfg.botToken, cid, msg.text).catch((err) => {
          console.warn("[TelegramBot] Erro ao responder comando:", err.message);
        });
      }
      nextDelay = 1000;
    }
  } catch (err) {
    // 409 = outra instância rodando polling; aguarda um pouco mais sem poluir log
    if (err.response?.status === 409) {
      nextDelay = 15000;
    } else {
      nextDelay = 8000;
    }
  }

  if (pollingActive) {
    pollTimeout = setTimeout(() => pollOnce(db), nextDelay);
  }
}

function startTelegramBot(db) {
  if (pollingActive) return;
  pollingActive = true;
  pollTimeout = setTimeout(() => pollOnce(db), 3000);
}

function stopTelegramBot() {
  pollingActive = false;
  if (pollTimeout) {
    clearTimeout(pollTimeout);
    pollTimeout = null;
  }
}

module.exports = { startTelegramBot, stopTelegramBot, buildStatusMessage };
