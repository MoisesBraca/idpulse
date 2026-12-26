const axios = require("axios");
const {
  getTelegramConfig,
  sendTelegramRaw,
  sendDatabaseBackupToTelegram,
  sendExecutivePdfToTelegram,
  sendStatusReportPdfToTelegram,
  sendDigifortPdfToTelegram,
  sendUnifiedFinalPdfToTelegram,
  sendVoipReportPdfToTelegram,
  formatDuration,
  escapeHtml,
} = require("../services/telegram");
const { getAppSettings } = require("../services/appSettings");
const { getGlobalVoipStatus } = require("./monitorWorker");
const { voipEngine } = require("../services/voipEngine");
const { getActiveCalls } = require("./callWorker");
const { isLicenseActive, hasFeature } = require("../services/license");

let pollingActive = false;
let lastUpdateId = 0;
let pollTimeout = null;

function buildMenuKeyboard() {
  const voipCenter = hasFeature("voip_center");
  const digifort = hasFeature("digifort");

  const rows = [
    [{ text: "📊 Status" }, { text: "🔴 Offline" }],
    [{ text: "🛡️ VPNs" }, { text: "🏢 Condomínios" }],
    voipCenter
      ? [{ text: "🎧 Central VoIP" }, { text: "📞 Picos Hoje" }]
      : [{ text: "📞 Picos Hoje" }],
    digifort
      ? [{ text: "🖥️ Equipamentos PDF" }, { text: "📋 Relatório Final" }]
      : [{ text: "🖥️ Equipamentos PDF" }],
  ];

  const row5 = [];
  if (voipCenter) row5.push({ text: "📄 PDF VoIP" });
  if (digifort) row5.push({ text: "🎥 CFTV Digifort" });
  if (row5.length > 0) rows.push(row5);

  rows.push([{ text: "📄 PDF Picos 7d" }, { text: "💾 Backup Agora" }]);

  return {
    reply_markup: {
      keyboard: rows,
      resize_keyboard: true,
      one_time_keyboard: false,
    },
  };
}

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
  const appCfg = await getAppSettings(db).catch(() => ({ companyName: "ID Pulse" }));
  const devices = devRes.rows;

  const total = devices.length;
  const online = devices.filter((d) => d.status === "online").length;
  const offline = devices.filter((d) => d.status === "offline").length;
  const vpns = devices.filter((d) => d.type === "vpn");
  const vpnsOnline = vpns.filter((d) => d.status === "online").length;
  const sipDevs = devices.filter((d) => d.sip_enabled);
  const sipOk = sipDevs.filter((d) => d.sip_registered === true).length;
  const activeCalls = getActiveCalls();
  const gVoip = getGlobalVoipStatus();

  const lines = [
    `📊 <b>Resumo Geral — ${escapeHtml(appCfg.companyName || "ID Pulse")}</b>`,
    ``,
    `🏢 <b>Condomínios:</b> ${condosRes.rows.length}`,
    `🖥️ <b>Dispositivos:</b> ${total} (✅ ${online} online | 🔴 ${offline} offline)`,
    `🛡️ <b>VPNs:</b> ${vpnsOnline}/${vpns.length} online`,
    `📞 <b>SIP Faciais:</b> ${sipOk}/${sipDevs.length} registrados`,
  ];

  if (gVoip?.enabled) {
    lines.push(
      `🌐 <b>Servidor VoIP (Nuvem):</b> ${gVoip.status === "online" ? `✅ Online (${gVoip.latency != null ? `${gVoip.latency}ms` : "OK"})` : "🚨 OFFLINE"}`
    );
  }

  if (hasFeature("voip_center")) {
    const snap = voipEngine.getSnapshot();
    const accs = snap.accounts || [];
    const accOn = accs.filter((a) => a.regState === "registered").length;
    const ringing = (snap.calls || []).filter((c) => c.state === "ringing").length;
    const aiHeld = (snap.calls || []).filter((c) => c.state === "ai_held").length;
    const active = snap.activeCallId ? 1 : 0;
    lines.push(
      `🎧 <b>Central VoIP:</b> ${accOn}/${accs.length} contas online • IA: ${snap.aiConfig?.enabled ? "ON" : "OFF"}`,
      `   ↳ Ativas: ${active} • 🤖 IA espera: ${aiHeld} • Tocando: ${ringing}`
    );
  }

  lines.push(`🔊 <b>Faciais em chamada agora:</b> ${activeCalls.length}`);

  if (activeCalls.length > 0) {
    const names = activeCalls.map((c) => `${escapeHtml(c.condoName)} (${c.elapsedSeconds}s)`).join(", ");
    lines.push(`   ↳ ${names}`);
  }

  lines.push(``, `🕒 ${new Date().toLocaleString("pt-BR")}`);
  return lines.join("\n");
}

async function buildVoipMessage(db) {
  const snap = voipEngine.getSnapshot();
  const accs = snap.accounts || [];
  const calls = snap.calls || [];
  const ringing = calls.filter((c) => c.state === "ringing").length;
  const aiHeld = calls.filter((c) => c.state === "ai_held").length;
  const held = calls.filter((c) => c.state === "held").length;
  const active = snap.activeCallId ? 1 : 0;

  const lines = [
    `🎧 <b>Central de Atendimento VoIP</b>`,
    ``,
    `🤖 <b>IA Pré-Atendimento:</b> ${snap.aiConfig?.enabled ? `✅ ON (${escapeHtml(snap.aiConfig.mode)}, ${snap.aiConfig.delaySec}s)` : "⏸ OFF"}`,
    `⚡ <b>Auto-Atender:</b> ${snap.autoAnswer ? "ON" : "OFF"}`,
    `📞 <b>Agora:</b> ${active} ativa • ${aiHeld} em espera IA • ${ringing} tocando • ${held} hold`,
    ``,
    `<b>Contas SIP (${accs.length}):</b>`,
  ];

  if (accs.length === 0) {
    lines.push(`• Nenhuma conta cadastrada.`);
  } else {
    for (const a of accs) {
      const ok = a.regState === "registered";
      lines.push(
        `${ok ? "✅" : "🚨"} <b>${escapeHtml(a.label)}</b> (<code>${escapeHtml(a.username)}</code>) — ${ok ? "ONLINE" : "OFFLINE"}`
      );
    }
  }

  try {
    const startOfDay = new Date();
    startOfDay.setHours(0, 0, 0, 0);
    const res = await db.query(
      "SELECT status, wait_seconds, via_ai FROM voip_call_logs WHERE ended_at >= $1",
      [startOfDay]
    );
    const logs = res.rows || [];
    const answered = logs.filter((l) => l.status === "answered" || l.status === "transferred");
    const missed = logs.length - answered.length;
    const viaAi = logs.filter((l) => Boolean(l.via_ai)).length;
    const slaOk = answered.filter((l) => Number(l.wait_seconds) <= 15).length;
    const slaPct = answered.length ? Math.round((slaOk / answered.length) * 100) : 100;

    lines.push(
      ``,
      `📊 <b>Hoje na Central:</b> ${logs.length} cham. • ✅ ${answered.length} atend. • 📵 ${missed} perd.`,
      `⏱️ <b>SLA ≤ 15s:</b> ${slaPct}% • 🤖 <b>Via IA:</b> ${viaAi}`
    );
  } catch { /* ignora se tabela ainda vazia */ }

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
    const appCfg = await getAppSettings(db).catch(() => ({ companyName: "ID Pulse" }));
    const lines = [
      `👋 <b>Assistente ${escapeHtml(appCfg.companyName || "ID Pulse")}</b>`,
      ``,
      `Use os botões abaixo ou digite um comando:`,
      `• /status — resumo geral (acesso, VPN, VoIP e Central)`,
      `• /offline — listar VPNs, faciais e SIP fora`,
      `• /vpns — status e ping de todas as VPNs`,
      `• /condominios — resumo por condomínio`,
    ];
    if (hasFeature("voip_center")) {
      lines.push(
        `• /voip — contas SIP, IA e métricas ao vivo da Central`,
        `• /voippdf — relatório PDF da Central VoIP (24h)`
      );
    }
    lines.push(
      `• /picos — ligações e horário de pico de hoje`,
      `• /equipamentos — PDF ao vivo de equipamentos`,
      `• /pdf — PDF executivo de picos (7 dias)`
    );
    if (hasFeature("digifort")) {
      lines.push(
        `• /cftv — PDF de DVRs e câmeras (Digifort)`,
        `• /final — PDF final unificado (Acesso + CFTV)`
      );
    }
    lines.push(`• /backup — enviar cópia criptografada do banco`);
    reply = lines.join("\n");
  } else if (cmd === "/voippdf" || cmd.includes("pdf voip")) {
    try {
      await sendVoipReportPdfToTelegram(db, 1, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF VoIP: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/voip" || cmd.includes("central voip")) {
    reply = await buildVoipMessage(db);
  } else if (cmd === "/equipamentos" || cmd.includes("equipamentos")) {
    try {
      await sendStatusReportPdfToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF de equipamentos: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/final" || cmd.includes("relatorio final")) {
    try {
      await sendUnifiedFinalPdfToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o Relatório Final: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/cftv" || cmd === "/cameras" || cmd.includes("cftv") || cmd.includes("digifort")) {
    try {
      await sendDigifortPdfToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF de CFTV: ${escapeHtml(err.message)}`;
    }
  } else if (cmd === "/pdf" || cmd.includes("pdf")) {
    try {
      await sendExecutivePdfToTelegram(db, 7, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF: ${escapeHtml(err.message)}`;
    }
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
  } else if (cmd === "/backup" || cmd.includes("backup")) {
    try {
      await sendDatabaseBackupToTelegram(db, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível enviar o backup: ${escapeHtml(err.message)}`;
    }
  }

  if (reply) {
    await sendTelegramRaw(botToken, chatId, reply, buildMenuKeyboard());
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

module.exports = { startTelegramBot, stopTelegramBot, buildStatusMessage, buildVoipMessage, buildMenuKeyboard };
