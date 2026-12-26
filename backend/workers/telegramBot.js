const axios = require("axios");
const {
  getTelegramConfig,
  sendTelegramRaw,
  answerTelegramCallback,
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

// Teclado fixo sempre simétrico: 4 linhas × 2 botões (sem botões órfãos esticados)
function buildMenuKeyboard() {
  const voipCenter = hasFeature("voip_center");
  const rows = [
    [{ text: "📊 Status" }, { text: "🔴 Offline" }],
    [{ text: "🛡️ VPNs" }, { text: "🏢 Condomínios" }],
    [{ text: "🤝 Parceiros" }, { text: "📄 Relatórios" }],
    [
      voipCenter ? { text: "🎧 Central VoIP" } : { text: "📞 Picos Hoje" },
      { text: "💾 Backup" },
    ],
  ];

  return {
    reply_markup: {
      keyboard: rows,
      resize_keyboard: true,
      one_time_keyboard: false,
    },
  };
}

function normalizePartnerKey(str) {
  return String(str || "")
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ");
}

async function listDistinctPartners(db) {
  const map = new Map();
  let hasUnassigned = false;

  try {
    const pRes = await db.query("SELECT name FROM partners");
    for (const r of pRes.rows || []) {
      const clean = String(r.name || "").trim().replace(/\s+/g, " ");
      if (!clean) continue;
      const key = normalizePartnerKey(clean);
      if (!map.has(key)) map.set(key, clean);
    }
  } catch { /* ignora */ }

  try {
    const cRes = await db.query("SELECT DISTINCT partner FROM condos");
    for (const r of cRes.rows || []) {
      const clean = String(r.partner || "").trim().replace(/\s+/g, " ");
      if (!clean) {
        hasUnassigned = true;
        continue;
      }
      const key = normalizePartnerKey(clean);
      if (!map.has(key)) map.set(key, clean);
    }
  } catch { /* ignora */ }

  try {
    const dRes = await db.query("SELECT DISTINCT partner FROM digifort_dvr_partners");
    for (const r of dRes.rows || []) {
      const clean = String(r.partner || "").trim().replace(/\s+/g, " ");
      if (!clean) continue;
      const key = normalizePartnerKey(clean);
      if (!map.has(key)) map.set(key, clean);
    }
  } catch { /* ignora */ }

  const list = Array.from(map.values()).sort((a, b) => a.localeCompare(b, "pt-BR"));
  return { list, hasUnassigned };
}

async function resolvePartnerArg(db, rawArg) {
  const clean = normalizePartnerKey(rawArg);
  if (!clean) return null;
  if (["proprio", "proprios", "sem parceiro", "sem_parceiro", "none"].includes(clean)) {
    return "__none__";
  }
  const { list } = await listDistinctPartners(db);
  const exact = list.find((name) => normalizePartnerKey(name) === clean);
  if (exact) return exact;
  const starts = list.find((name) => normalizePartnerKey(name).startsWith(clean));
  if (starts) return starts;
  const partial = list.find((name) => normalizePartnerKey(name).includes(clean));
  return partial || null;
}

async function buildPartnersInlineMessage(db) {
  const { list, hasUnassigned } = await listDistinctPartners(db);
  const items = list.map((name) => ({
    text: `📄 ${name}`,
    callback_data: `pf:${name.slice(0, 56)}`,
  }));
  if (hasUnassigned) {
    items.push({ text: "📄 Próprios", callback_data: "pf:__none__" });
  }

  if (items.length === 0) {
    return {
      text: "🤝 <b>Relatórios por Parceiro</b>\nNenhum parceiro cadastrado ainda.",
      extra: buildMenuKeyboard(),
    };
  }

  const inlineKeyboard = [];
  for (let i = 0; i < items.length; i += 2) {
    inlineKeyboard.push(items.slice(i, i + 2));
  }
  inlineKeyboard.push([
    { text: "📦 Enviar TODOS separados (1 PDF cada)", callback_data: "pf_all" },
  ]);

  return {
    text: [
      `🤝 <b>Relatórios por Parceiro</b>`,
      `Toque no parceiro para receber o PDF individual (pronto para encaminhar no WhatsApp):`,
    ].join("\n"),
    extra: { reply_markup: { inline_keyboard: inlineKeyboard } },
  };
}

function buildReportsInlineMessage() {
  const digifort = hasFeature("digifort");
  const voipCenter = hasFeature("voip_center");
  const rows = [];

  if (digifort) {
    rows.push([
      { text: "📋 Final (Todos)", callback_data: "rep:final" },
      { text: "🤝 Por Parceiro", callback_data: "rep:partners" },
    ]);
    rows.push([
      { text: "🖥️ Equipamentos", callback_data: "rep:equip" },
      { text: "🎥 CFTV Digifort", callback_data: "rep:cftv" },
    ]);
  } else {
    rows.push([
      { text: "🖥️ Equipamentos", callback_data: "rep:equip" },
      { text: "🤝 Por Parceiro", callback_data: "rep:partners" },
    ]);
  }

  if (voipCenter) {
    rows.push([
      { text: "🎧 VoIP (24h)", callback_data: "rep:voip" },
      { text: "📞 Picos (7d)", callback_data: "rep:picos" },
    ]);
    rows.push([{ text: "📞 Picos Hoje (texto)", callback_data: "rep:picos_hoje" }]);
  } else {
    rows.push([{ text: "📞 Picos (7d)", callback_data: "rep:picos" }]);
  }

  return {
    text: [
      `📄 <b>Central de Relatórios PDF</b>`,
      `Escolha o relatório para gerar e receber agora:`,
    ].join("\n"),
    extra: { reply_markup: { inline_keyboard: rows } },
  };
}

async function sendAllPartnersSeparately(db, botToken, chatId) {
  const { list, hasUnassigned } = await listDistinctPartners(db);
  const targets = [...list];
  if (hasUnassigned) targets.push("__none__");

  if (targets.length === 0) {
    await sendTelegramRaw(botToken, chatId, "🤝 Nenhum parceiro encontrado para gerar relatórios separados.", buildMenuKeyboard());
    return;
  }

  await sendTelegramRaw(
    botToken,
    chatId,
    `⏳ Gerando <b>${targets.length} PDF${targets.length > 1 ? "s" : ""} individuais</b> por parceiro...`
  );

  const useUnified = hasFeature("digifort");
  let sent = 0;
  for (const p of targets) {
    try {
      if (useUnified) {
        await sendUnifiedFinalPdfToTelegram(db, chatId, p);
      } else {
        await sendStatusReportPdfToTelegram(db, chatId, p);
      }
      sent += 1;
    } catch (err) {
      const label = p === "__none__" ? "Próprios / Sem Parceiro" : p;
      await sendTelegramRaw(botToken, chatId, `⚠️ Falha ao gerar PDF de <b>${escapeHtml(label)}</b>: ${escapeHtml(err.message)}`);
    }
  }
  await sendTelegramRaw(botToken, chatId, `✅ Concluído: <b>${sent}/${targets.length}</b> relatórios individuais enviados.`, buildMenuKeyboard());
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
  const raw = String(text || "").trim();
  const cmd = normalizeCmd(raw);
  // Extrai comando base + argumento (ex.: "/final 2BSpace" -> base="/final", arg="2BSpace")
  const parts = raw.split(/\s+/);
  const baseCmd = normalizeCmd(parts[0] || "");
  const rawArg = parts.slice(1).join(" ").trim();
  const argNorm = normalizeCmd(rawArg);
  let reply = null;

  if (cmd === "/start" || cmd === "/ajuda" || cmd === "ajuda" || cmd === "oi" || cmd === "ola" || cmd === "menu") {
    const appCfg = await getAppSettings(db).catch(() => ({ companyName: "ID Pulse" }));
    const lines = [
      `👋 <b>Assistente ${escapeHtml(appCfg.companyName || "ID Pulse")}</b>`,
      ``,
      `Use o menu fixo abaixo ou digite:`,
      `• /status — resumo geral da operação`,
      `• /offline — listar itens fora do ar`,
      `• /vpns — status e ping das VPNs`,
      `• /condominios — resumo por condomínio`,
      `• /parceiros — botões p/ PDF individual de cada parceiro`,
      `• /relatorios — menu rápido de todos os PDFs`,
    ];
    if (hasFeature("voip_center")) {
      lines.push(`• /voip — Central VoIP, IA e SLA de hoje`);
      lines.push(`• /voippdf — PDF da Central VoIP (24h)`);
    }
    if (hasFeature("digifort")) {
      lines.push(`• /final <i>Parceiro</i> — PDF final só do parceiro`);
      lines.push(`• /final separados — 1 PDF para cada parceiro`);
      lines.push(`• /cftv <i>Parceiro</i> — PDF CFTV (Digifort)`);
    }
    lines.push(
      `• /equipamentos <i>Parceiro</i> — PDF ao vivo`,
      `• /picos • /pdf — ligações e picos (7d)`,
      `• /backup — cópia criptografada do banco`
    );
    reply = lines.join("\n");
  } else if (baseCmd === "/parceiros" || cmd === "parceiros" || cmd.includes("parceiro")) {
    const picker = await buildPartnersInlineMessage(db);
    await sendTelegramRaw(botToken, chatId, picker.text, picker.extra);
    return;
  } else if (baseCmd === "/relatorios" || cmd === "relatorios" || cmd.includes("relatorio pdf") || cmd === "📄 relatorios") {
    const menu = buildReportsInlineMessage();
    await sendTelegramRaw(botToken, chatId, menu.text, menu.extra);
    return;
  } else if (baseCmd === "/voippdf" || cmd.includes("pdf voip")) {
    try {
      await sendVoipReportPdfToTelegram(db, 1, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF VoIP: ${escapeHtml(err.message)}`;
    }
  } else if (baseCmd === "/voip" || cmd.includes("central voip")) {
    reply = await buildVoipMessage(db);
  } else if (baseCmd === "/equipamentos" || cmd.includes("equipamentos")) {
    try {
      let partnerFilter = null;
      if (baseCmd === "/equipamentos" && rawArg) {
        if (["separados", "separado", "todos", "individual"].includes(argNorm)) {
          await sendAllPartnersSeparately(db, botToken, chatId);
          return;
        }
        partnerFilter = await resolvePartnerArg(db, rawArg);
        if (!partnerFilter) {
          const picker = await buildPartnersInlineMessage(db);
          await sendTelegramRaw(botToken, chatId, `❓ Parceiro <b>${escapeHtml(rawArg)}</b> não encontrado.\n\n${picker.text}`, picker.extra);
          return;
        }
      }
      await sendStatusReportPdfToTelegram(db, chatId, partnerFilter);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF de equipamentos: ${escapeHtml(err.message)}`;
    }
  } else if (baseCmd === "/final" || cmd.includes("relatorio final")) {
    try {
      let partnerFilter = null;
      if (baseCmd === "/final" && rawArg) {
        if (["separados", "separado", "todos", "individual"].includes(argNorm)) {
          await sendAllPartnersSeparately(db, botToken, chatId);
          return;
        }
        partnerFilter = await resolvePartnerArg(db, rawArg);
        if (!partnerFilter) {
          const picker = await buildPartnersInlineMessage(db);
          await sendTelegramRaw(botToken, chatId, `❓ Parceiro <b>${escapeHtml(rawArg)}</b> não encontrado.\n\n${picker.text}`, picker.extra);
          return;
        }
      }
      await sendUnifiedFinalPdfToTelegram(db, chatId, partnerFilter);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o Relatório Final: ${escapeHtml(err.message)}`;
    }
  } else if (baseCmd === "/cftv" || baseCmd === "/cameras" || cmd.includes("cftv") || cmd.includes("digifort")) {
    try {
      let partnerFilter = null;
      if ((baseCmd === "/cftv" || baseCmd === "/cameras") && rawArg) {
        partnerFilter = await resolvePartnerArg(db, rawArg);
        if (!partnerFilter) {
          const picker = await buildPartnersInlineMessage(db);
          await sendTelegramRaw(botToken, chatId, `❓ Parceiro <b>${escapeHtml(rawArg)}</b> não encontrado.\n\n${picker.text}`, picker.extra);
          return;
        }
      }
      await sendDigifortPdfToTelegram(db, chatId, partnerFilter);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF de CFTV: ${escapeHtml(err.message)}`;
    }
  } else if (baseCmd === "/pdf" || cmd.includes("pdf")) {
    try {
      await sendExecutivePdfToTelegram(db, 7, chatId);
      return;
    } catch (err) {
      reply = `⚠️ Não foi possível gerar/enviar o PDF: ${escapeHtml(err.message)}`;
    }
  } else if (baseCmd === "/status" || cmd.includes("status")) {
    reply = await buildStatusMessage(db);
  } else if (baseCmd === "/offline" || cmd.includes("offline")) {
    reply = await buildOfflineMessage(db);
  } else if (baseCmd === "/vpns" || baseCmd === "/vpn" || cmd.includes("vpn")) {
    reply = await buildVpnsMessage(db);
  } else if (baseCmd === "/condominios" || cmd.includes("condominio")) {
    reply = await buildCondosMessage(db);
  } else if (baseCmd === "/picos" || cmd.includes("pico") || cmd.includes("atendimento")) {
    reply = await buildPeaksMessage(db);
  } else if (baseCmd === "/backup" || cmd.includes("backup")) {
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

async function handleCallbackQuery(db, botToken, cb) {
  const data = String(cb.data || "");
  const chatId = cb.message?.chat?.id;
  if (!chatId) return;

  if (data === "pf_all") {
    await answerTelegramCallback(botToken, cb.id, "Gerando PDFs individuais...");
    await sendAllPartnersSeparately(db, botToken, chatId);
    return;
  }

  if (data.startsWith("pf:")) {
    const partner = data.slice(3);
    const label = partner === "__none__" ? "Próprios" : partner;
    await answerTelegramCallback(botToken, cb.id, `Gerando PDF de ${label}...`);
    try {
      if (hasFeature("digifort")) {
        await sendUnifiedFinalPdfToTelegram(db, chatId, partner);
      } else {
        await sendStatusReportPdfToTelegram(db, chatId, partner);
      }
    } catch (err) {
      await sendTelegramRaw(botToken, chatId, `⚠️ Erro ao gerar PDF de <b>${escapeHtml(label)}</b>: ${escapeHtml(err.message)}`);
    }
    return;
  }

  if (data === "rep:partners") {
    await answerTelegramCallback(botToken, cb.id, "Abrindo parceiros...");
    const picker = await buildPartnersInlineMessage(db);
    await sendTelegramRaw(botToken, chatId, picker.text, picker.extra);
    return;
  }
  if (data === "rep:final") {
    await answerTelegramCallback(botToken, cb.id, "Gerando Relatório Final...");
    await sendUnifiedFinalPdfToTelegram(db, chatId);
    return;
  }
  if (data === "rep:equip") {
    await answerTelegramCallback(botToken, cb.id, "Testando equipamentos...");
    await sendStatusReportPdfToTelegram(db, chatId);
    return;
  }
  if (data === "rep:cftv") {
    await answerTelegramCallback(botToken, cb.id, "Gerando PDF CFTV...");
    await sendDigifortPdfToTelegram(db, chatId);
    return;
  }
  if (data === "rep:voip") {
    await answerTelegramCallback(botToken, cb.id, "Gerando PDF VoIP...");
    await sendVoipReportPdfToTelegram(db, 1, chatId);
    return;
  }
  if (data === "rep:picos") {
    await answerTelegramCallback(botToken, cb.id, "Gerando PDF Picos 7d...");
    await sendExecutivePdfToTelegram(db, 7, chatId);
    return;
  }
  if (data === "rep:picos_hoje") {
    await answerTelegramCallback(botToken, cb.id, "Consultando picos de hoje...");
    const msg = await buildPeaksMessage(db);
    await sendTelegramRaw(botToken, chatId, msg, buildMenuKeyboard());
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
          allowed_updates: JSON.stringify(["message", "callback_query"]),
        },
        timeout: 15000,
      });

      const updates = res.data?.result || [];
      for (const upd of updates) {
        if (upd.update_id > lastUpdateId) lastUpdateId = upd.update_id;

        if (upd.callback_query) {
          const cb = upd.callback_query;
          const cid = String(cb.message?.chat?.id || "");
          if (!allowedChats.has(cid)) continue;
          await handleCallbackQuery(db, cfg.botToken, cb).catch((err) => {
            console.warn("[TelegramBot] Erro ao processar botão:", err.message);
          });
          continue;
        }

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

module.exports = {
  startTelegramBot,
  stopTelegramBot,
  buildStatusMessage,
  buildVoipMessage,
  buildMenuKeyboard,
  listDistinctPartners,
  resolvePartnerArg,
  buildPartnersInlineMessage,
  buildReportsInlineMessage,
};
