const fs = require("fs");
const path = require("path");
const PDFDocument = require("pdfkit");
const { formatDuration } = require("./telegram");

let cachedLogoBuffer = null;
function getCompanyLogo() {
  if (cachedLogoBuffer !== null) return cachedLogoBuffer;
  try {
    const logoPath = path.resolve(__dirname, "../assets/company-logo.png");
    if (fs.existsSync(logoPath)) {
      cachedLogoBuffer = fs.readFileSync(logoPath);
      return cachedLogoBuffer;
    }
  } catch { /* ignore */ }
  cachedLogoBuffer = false;
  return false;
}

const COLORS = {
  navy: "#0f172a",
  slate: "#1e293b",
  primary: "#2563eb",
  primaryLight: "#3b82f6",
  amber: "#d97706",
  amberBg: "#fef3c7",
  purple: "#7c3aed",
  green: "#059669",
  greenBg: "#d1fae5",
  red: "#dc2626",
  redBg: "#fee2e2",
  text: "#0f172a",
  muted: "#64748b",
  border: "#e2e8f0",
  zebra: "#f8fafc",
  white: "#ffffff",
};

function createDoc() {
  return new PDFDocument({
    size: "A4",
    margin: 40,
    bufferPages: true,
    info: {
      Title: "ID Pulse - Relatorio Executivo",
      Author: "ID Pulse Monitor",
    },
  });
}

function drawHeader(doc, { title, subtitle, periodLabel, scopeLabel, companyName, customLogoBase64 }) {
  const pageW = doc.page.width;
  const brand = companyName || "GRUPO FOX PROTEGE — SERVIÇOS E SISTEMAS";

  // Faixa superior azul-marinho
  doc.save();
  doc.rect(0, 0, pageW, 92).fill(COLORS.navy);
  doc.rect(0, 92, pageW, 3).fill(COLORS.primaryLight);

  // Logo customizada (base64) ou logo padrão da empresa
  let logoBuf = null;
  if (customLogoBase64) {
    try {
      const clean = customLogoBase64.replace(/^data:image\/\w+;base64,/, "");
      logoBuf = Buffer.from(clean, "base64");
    } catch { logoBuf = null; }
  }
  if (!logoBuf) logoBuf = getCompanyLogo();

  const lx = 34;
  const ly = 16;
  if (logoBuf) {
    try {
      doc.image(logoBuf, lx, ly, { fit: [54, 60], align: "center", valign: "center" });
    } catch {
      doc.roundedRect(40, 24, 42, 42, 9).fill(COLORS.primaryLight);
    }
  } else {
    doc.roundedRect(40, 24, 42, 42, 9).fill(COLORS.primaryLight);
  }

  // Título, subtítulo e marca bem espaçados (sem sobreposição!)
  doc
    .fillColor(COLORS.white)
    .font("Helvetica-Bold")
    .fontSize(12.2)
    .text(title, 96, 20, { width: 295, height: 15, lineBreak: false, ellipsis: true });
  doc
    .fillColor("#94a3b8")
    .font("Helvetica")
    .fontSize(8.2)
    .text(subtitle, 96, 40, { width: 295, height: 12, lineBreak: false, ellipsis: true });
  doc
    .fillColor("#fbbf24")
    .font("Helvetica-Bold")
    .fontSize(7.6)
    .text(brand.toUpperCase(), 96, 58, { width: 295, height: 12, lineBreak: false, ellipsis: true });

  // Metadados à direita
  const generated = new Date().toLocaleString("pt-BR");
  doc
    .fillColor("#cbd5e1")
    .font("Helvetica")
    .fontSize(7.5)
    .text(`Período: ${periodLabel}`, pageW - 205, 22, { width: 165, height: 12, align: "right", lineBreak: false, ellipsis: true })
    .text(`Escopo: ${scopeLabel}`, pageW - 205, 39, { width: 165, height: 12, align: "right", lineBreak: false, ellipsis: true })
    .text(`Gerado em: ${generated}`, pageW - 205, 56, { width: 165, height: 12, align: "right", lineBreak: false, ellipsis: true });

  doc.restore();
  doc.y = 110;
}

function drawKpiCards(doc, cards) {
  const startX = 40;
  const totalW = doc.page.width - 80;
  const gap = 10;
  const cardW = (totalW - gap * (cards.length - 1)) / cards.length;
  const cardH = 58;
  const y = doc.y;

  cards.forEach((c, idx) => {
    const x = startX + idx * (cardW + gap);
    doc.save();
    doc
      .roundedRect(x, y, cardW, cardH, 6)
      .fillAndStroke(COLORS.white, COLORS.border);

    // Barra colorida no topo do card
    doc.rect(x + 1, y + 1, cardW - 2, 4).fill(c.color || COLORS.primary);

    doc
      .fillColor(COLORS.muted)
      .font("Helvetica-Bold")
      .fontSize(7.2)
      .text(c.label.toUpperCase(), x + 10, y + 13, { width: cardW - 20 });

    doc
      .fillColor(COLORS.text)
      .font("Helvetica-Bold")
      .fontSize(14)
      .text(String(c.value), x + 10, y + 25, { width: cardW - 20 });

    if (c.sub) {
      doc
        .fillColor(COLORS.muted)
        .font("Helvetica")
        .fontSize(7.2)
        .text(c.sub, x + 10, y + 43, { width: cardW - 20 });
    }
    doc.restore();
  });

  doc.y = y + cardH + 16;
}

function drawSectionTitle(doc, text) {
  doc
    .fillColor(COLORS.navy)
    .font("Helvetica-Bold")
    .fontSize(10.5)
    .text(text, 40, doc.y);
  doc
    .moveTo(40, doc.y + 3)
    .lineTo(doc.page.width - 40, doc.y + 3)
    .lineWidth(0.8)
    .strokeColor(COLORS.border)
    .stroke();
  doc.y += 10;
}

function drawHourlyBarChart(doc, byHour, peakHour) {
  const x = 40;
  const y = doc.y;
  const w = doc.page.width - 80;
  const h = 128;

  doc.save();
  doc.roundedRect(x, y, w, h, 6).fillAndStroke(COLORS.white, COLORS.border);

  const chartX = x + 16;
  const chartY = y + 22;
  const chartW = w - 32;
  const chartH = 78;
  const maxVal = Math.max(1, ...byHour.map((b) => b.count));

  // Linhas de grade horizontais
  for (let i = 0; i <= 3; i++) {
    const gy = chartY + (chartH / 3) * i;
    doc
      .moveTo(chartX, gy)
      .lineTo(chartX + chartW, gy)
      .lineWidth(0.5)
      .strokeColor("#e2e8f0")
      .stroke();
  }

  const slotW = chartW / 24;
  const barW = Math.max(8, slotW - 5);

  byHour.forEach((item, idx) => {
    const bx = chartX + idx * slotW + (slotW - barW) / 2;
    const barH = item.count > 0 ? Math.max(4, (item.count / maxVal) * chartH) : 2;
    const by = chartY + chartH - barH;
    const isPeak = peakHour.count > 0 && item.hour === peakHour.hour;

    doc
      .roundedRect(bx, by, barW, barH, 2)
      .fill(item.count === 0 ? "#cbd5e1" : isPeak ? COLORS.amber : COLORS.primaryLight);

    if (item.count > 0) {
      doc
        .fillColor(isPeak ? COLORS.amber : COLORS.slate)
        .font("Helvetica-Bold")
        .fontSize(6.5)
        .text(String(item.count), bx - 3, by - 9, { width: barW + 6, align: "center" });
    }

    doc
      .fillColor(COLORS.muted)
      .font("Helvetica")
      .fontSize(6.2)
      .text(`${String(item.hour).padStart(2, "0")}h`, bx - 3, chartY + chartH + 4, {
        width: barW + 6,
        align: "center",
      });
  });

  // Legenda no canto superior direito do gráfico
  doc.circle(x + w - 120, y + 11, 3).fill(COLORS.primaryLight);
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(7).text("Ligações/hora", x + w - 114, y + 7.5);
  doc.circle(x + w - 52, y + 11, 3).fill(COLORS.amber);
  doc.fillColor(COLORS.muted).font("Helvetica").fontSize(7).text("Pico", x + w - 46, y + 7.5);

  doc.restore();
  doc.y = y + h + 14;
}

function drawCondoRanking(doc, byCondo, totalCalls) {
  if (!byCondo.length) return;
  const top = byCondo.slice(0, 8);
  const maxVal = Math.max(1, ...top.map((c) => c.count));
  const x = 40;
  const w = doc.page.width - 80;
  const rowH = 19;
  const boxH = top.length * rowH + 16;

  if (doc.y + boxH > doc.page.height - 60) {
    doc.addPage();
  }

  const y = doc.y;
  doc.save();
  doc.roundedRect(x, y, w, boxH, 6).fillAndStroke(COLORS.white, COLORS.border);

  top.forEach((c, idx) => {
    const ry = y + 10 + idx * rowH;
    const pct = totalCalls > 0 ? Math.round((c.count / totalCalls) * 100) : 0;
    const barMaxW = 195;
    const barW = Math.max(4, (c.count / maxVal) * barMaxW);

    doc
      .fillColor(COLORS.text)
      .font("Helvetica-Bold")
      .fontSize(8)
      .text(c.condoName.slice(0, 28), x + 12, ry + 2, { width: 155, ellipsis: true });

    doc.roundedRect(x + 172, ry + 3, barMaxW, 8, 4).fill("#e2e8f0");
    doc.roundedRect(x + 172, ry + 3, barW, 8, 4).fill(idx === 0 ? COLORS.amber : COLORS.primaryLight);

    doc
      .fillColor(COLORS.text)
      .font("Helvetica-Bold")
      .fontSize(7.8)
      .text(`${c.count} lig. (${pct}%)`, x + 375, ry + 2, { width: 72, align: "right" });

    doc
      .fillColor(COLORS.muted)
      .font("Helvetica")
      .fontSize(7.5)
      .text(`média ${formatDuration(c.avgDuration) || "--"}`, x + 450, ry + 2, { width: 55, align: "right" });
  });

  doc.restore();
  doc.y = y + boxH + 14;
}

function drawTable(doc, columns, rows) {
  const startX = 40;
  const totalW = doc.page.width - 80;
  const headerH = 22;
  const rowH = 19;

  const renderTableHeader = () => {
    const y = doc.y;
    doc.save();
    doc.roundedRect(startX, y, totalW, headerH, 4).fill(COLORS.slate);
    let cx = startX;
    columns.forEach((col) => {
      doc
        .fillColor(COLORS.white)
        .font("Helvetica-Bold")
        .fontSize(7.6)
        .text(col.label, cx + 6, y + 7, {
          width: col.width - 12,
          align: col.align || "left",
          ellipsis: true,
        });
      cx += col.width;
    });
    doc.restore();
    doc.y = y + headerH;
  };

  if (doc.y + headerH + rowH > doc.page.height - 55) {
    doc.addPage();
  }
  renderTableHeader();

  if (rows.length === 0) {
    doc
      .fillColor(COLORS.muted)
      .font("Helvetica")
      .fontSize(8.5)
      .text("Nenhum registro encontrado para os filtros selecionados.", startX, doc.y + 10, {
        width: totalW,
        align: "center",
      });
    doc.y += 30;
    return;
  }

  rows.forEach((row, rIdx) => {
    if (doc.y + rowH > doc.page.height - 50) {
      doc.addPage();
      renderTableHeader();
    }

    const y = doc.y;
    doc.save();
    if (rIdx % 2 === 1) {
      doc.rect(startX, y, totalW, rowH).fill(COLORS.zebra);
    }
    doc
      .moveTo(startX, y + rowH)
      .lineTo(startX + totalW, y + rowH)
      .lineWidth(0.4)
      .strokeColor(COLORS.border)
      .stroke();

    let cx = startX;
    columns.forEach((col) => {
      const cell = row[col.key];
      if (cell && typeof cell === "object" && cell.badge) {
        const bw = Math.min(col.width - 10, 62);
        const bx = cx + (col.align === "center" ? (col.width - bw) / 2 : 5);
        doc.roundedRect(bx, y + 3.5, bw, 12, 3).fill(cell.bg);
        doc
          .fillColor(cell.color)
          .font("Helvetica-Bold")
          .fontSize(6.8)
          .text(cell.text, bx, y + 6, { width: bw, align: "center" });
      } else {
        doc
          .fillColor(col.muted ? COLORS.muted : COLORS.text)
          .font(col.bold ? "Helvetica-Bold" : "Helvetica")
          .fontSize(7.5)
          .text(String(cell ?? ""), cx + 6, y + 6, {
            width: col.width - 12,
            height: 11,
            align: col.align || "left",
            ellipsis: true,
            lineBreak: false,
          });
      }
      cx += col.width;
    });
    doc.restore();
    doc.y = y + rowH;
  });
}

function addFooters(doc, companyName) {
  const brand = companyName || "Grupo FOX Protege";
  const range = doc.bufferedPageRange();
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    const prevBottom = doc.page.margins.bottom;
    doc.page.margins.bottom = 0;
    const y = doc.page.height - 28;
    doc.save();
    doc
      .moveTo(40, y - 6)
      .lineTo(doc.page.width - 40, y - 6)
      .lineWidth(0.6)
      .strokeColor(COLORS.border)
      .stroke();
    doc
      .fillColor(COLORS.muted)
      .font("Helvetica")
      .fontSize(7.5)
      .text(`${brand} • ID Pulse — Monitoramento de Portaria Remota & Infraestrutura`, 40, y, {
        lineBreak: false,
      });
    doc.text(`Página ${i + 1} de ${range.count}`, doc.page.width - 140, y, {
      width: 100,
      align: "right",
      lineBreak: false,
    });
    doc.restore();
    doc.page.margins.bottom = prevBottom;
  }
}

function renderDocToBuffer(doc) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    doc.on("data", (chunk) => chunks.push(chunk));
    doc.on("end", () => resolve(Buffer.concat(chunks)));
    doc.on("error", reject);
    doc.end();
  });
}

async function generateCallsPdf({
  rows, byHour, byCondo, peakHour, maxConcurrent, maxConcurrentAt, avgDuration,
  periodLabel, scopeLabel, companyName, customLogoBase64,
}) {
  const doc = createDoc();

  drawHeader(doc, {
    title: "RELATÓRIO EXECUTIVO DE ATENDIMENTOS",
    subtitle: "ID Pulse • Frequência, Horários de Pico e Demanda por Condomínio",
    periodLabel,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  const maxAtStr = maxConcurrentAt
    ? `às ${new Date(maxConcurrentAt).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" })}`
    : "no período";

  drawKpiCards(doc, [
    { label: "Total de Ligações", value: rows.length, sub: periodLabel, color: COLORS.primary },
    {
      label: "Horário de Pico",
      value: peakHour.count > 0 ? `${String(peakHour.hour).padStart(2, "0")}h` : "--",
      sub: peakHour.count > 0 ? `${peakHour.count} ligações nessa hora` : "Sem registros",
      color: COLORS.amber,
    },
    {
      label: "Máx. Simultâneas",
      value: maxConcurrent || 0,
      sub: maxConcurrent > 0 ? maxAtStr : "Sem simultaneidade",
      color: COLORS.purple,
    },
    {
      label: "Duração Média",
      value: formatDuration(avgDuration) || "--",
      sub: "por atendimento",
      color: COLORS.green,
    },
  ]);

  drawSectionTitle(doc, "Frequência de Ligações por Hora (00h – 23h)");
  drawHourlyBarChart(doc, byHour, peakHour);

  if (byCondo.length > 0) {
    drawSectionTitle(doc, "Ranking de Demanda por Condomínio");
    drawCondoRanking(doc, byCondo, rows.length);
  }

  // Quadro resumo executivo (sem detalhamento linha a linha de cada ligação)
  if (rows.length > 0) {
    const x = 40;
    const w = doc.page.width - 80;
    const y = doc.y + 4;
    const topCondo = byCondo[0];
    const summaryText = topCondo
      ? `Resumo operacional: Foram registradas ${rows.length} ligações no período (${periodLabel}), com maior concentração às ${String(peakHour.hour).padStart(2, "0")}h (${peakHour.count} ligações) e pico máximo de ${maxConcurrent} atendimento${maxConcurrent !== 1 ? "s" : ""} simultâneo${maxConcurrent !== 1 ? "s" : ""}. O condomínio com maior demanda foi ${topCondo.condoName} (${topCondo.count} ligações).`
      : `Resumo operacional: Foram registradas ${rows.length} ligações no período (${periodLabel}).`;

    doc.save();
    doc.roundedRect(x, y, w, 52, 6).fillAndStroke("#f1f5f9", COLORS.border);
    doc
      .fillColor(COLORS.slate)
      .font("Helvetica")
      .fontSize(8.5)
      .text(summaryText, x + 12, y + 11, { width: w - 24, lineGap: 3 });
    doc.restore();
  }

  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

async function generateEventsPdf({ rows, periodLabel, scopeLabel, days = 30, companyName, customLogoBase64 }) {
  const doc = createDoc();

  drawHeader(doc, {
    title: "RELATÓRIO DE OCORRÊNCIAS E SLA",
    subtitle: "ID Pulse • Disponibilidade, Quedas de VPN, Equipamentos e SIP",
    periodLabel,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  const vpnDrops = rows.filter((e) => e.event_type === "VPN" && e.status !== "VPN OK").length;
  const httpDrops = rows.filter((e) => e.event_type === "HTTP" && e.status !== "ONLINE").length;
  const sipDrops = rows.filter((e) => e.event_type === "SIP" && e.status !== "SIP OK").length;

  const totalDowntimeSec = rows.reduce((acc, e) => acc + (Number(e.duration_seconds) || 0), 0);
  const periodSec = Math.max(1, (Number(days) || 30) * 86400);
  const slaPct = Math.max(0, Math.min(100, (1 - totalDowntimeSec / periodSec) * 100));
  const slaText = `${slaPct.toFixed(2).replace(".", ",")}%`;

  drawKpiCards(doc, [
    {
      label: "Disponibilidade (SLA)",
      value: slaText,
      sub: totalDowntimeSec > 0 ? `Offline: ${formatDuration(totalDowntimeSec)}` : "Sem tempo offline",
      color: COLORS.green,
    },
    { label: "Quedas de VPN", value: vpnDrops, sub: "Túneis / links", color: COLORS.amber },
    { label: "Quedas HTTP", value: httpDrops, sub: "Faciais / Ctrl", color: COLORS.red },
    { label: "Falhas SIP", value: sipDrops, sub: `Total: ${rows.length} eventos`, color: COLORS.purple },
  ]);

  // SLA por condomínio
  const condoSlaMap = new Map();
  for (const e of rows) {
    const cname = e.condo_name || "Desconhecido";
    if (!condoSlaMap.has(cname)) {
      condoSlaMap.set(cname, { condoName: cname, drops: 0, downtime: 0 });
    }
    const item = condoSlaMap.get(cname);
    const isOk = e.status === "ONLINE" || e.status === "VPN OK" || e.status === "SIP OK";
    if (!isOk) item.drops++;
    item.downtime += Number(e.duration_seconds) || 0;
  }

  const condoSlaRows = Array.from(condoSlaMap.values())
    .sort((a, b) => b.downtime - a.downtime || b.drops - a.drops)
    .map((c) => {
      const pct = Math.max(0, Math.min(100, (1 - c.downtime / periodSec) * 100));
      return {
        condo: c.condoName,
        sla: {
          badge: true,
          text: `${pct.toFixed(2).replace(".", ",")}%`,
          bg: pct >= 99 ? COLORS.greenBg : pct >= 95 ? COLORS.amberBg : COLORS.redBg,
          color: pct >= 99 ? COLORS.green : pct >= 95 ? COLORS.amber : COLORS.red,
        },
        drops: `${c.drops} queda${c.drops !== 1 ? "s" : ""}`,
        downtime: formatDuration(c.downtime) || "--",
      };
    });

  if (condoSlaRows.length > 0) {
    drawSectionTitle(doc, "Disponibilidade (SLA) por Condomínio");
    drawTable(
      doc,
      [
        { key: "condo", label: "Condomínio", width: 225, bold: true },
        { key: "sla", label: "Uptime (SLA)", width: 95, align: "center" },
        { key: "drops", label: "Quedas", width: 95, align: "center" },
        { key: "downtime", label: "Tempo Offline", width: 100, align: "center", muted: true },
      ],
      condoSlaRows
    );
    doc.y += 12;
  }

  drawSectionTitle(doc, `Registro de Ocorrências (${rows.length > 400 ? "últimas 400" : rows.length})`);
  const columns = [
    { key: "date", label: "Data / Hora", width: 88 },
    { key: "status", label: "Status", width: 68, align: "center" },
    { key: "condo", label: "Condomínio", width: 96, bold: true },
    { key: "device", label: "Aparelho", width: 108 },
    { key: "ip", label: "IP", width: 78, muted: true },
    { key: "duration", label: "Duração", width: 77, align: "center" },
  ];

  const tableRows = rows.slice(0, 400).map((e) => {
    const st = e.status || e.event_type || "";
    const isOk = st === "ONLINE" || st === "VPN OK" || st === "SIP OK" || st === "VOIP OK";
    const isVpn = e.event_type === "VPN" || e.event_type === "VOIP";
    const badge = isOk
      ? { badge: true, text: st, bg: COLORS.greenBg, color: COLORS.green }
      : isVpn
        ? { badge: true, text: st, bg: COLORS.amberBg, color: COLORS.amber }
        : { badge: true, text: st, bg: COLORS.redBg, color: COLORS.red };

    return {
      date: new Date(e.created_at).toLocaleString("pt-BR"),
      status: badge,
      condo: e.condo_name || "Desconhecido",
      device: e.device_name || "",
      ip: e.event_type === "VPN" || !e.port || e.port === "0" ? e.ip : `${e.ip}:${e.port}`,
      duration: formatDuration(e.duration_seconds) || "--",
    };
  });

  drawTable(doc, columns, tableRows);
  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

/**
 * Relatório Executivo de Situação por Condomínio (Parceiros / NVRs / Faciais / VPNs).
 * Cada condomínio aparece em uma seção própria com a situação de cada aparelho.
 */
async function generateCondosStatusPdf({
  condosData = [],
  scopeLabel = "Todos os condomínios",
  liveChecked = false,
  companyName,
  customLogoBase64,
}) {
  const doc = createDoc();
  const generatedLabel = new Date().toLocaleString("pt-BR");

  drawHeader(doc, {
    title: "RELATÓRIO DE SITUAÇÃO DOS EQUIPAMENTOS",
    subtitle: liveChecked
      ? "Teste ao vivo executado antes da emissão (VPNs, Faciais, Controladoras e NVRs/DVRs)"
      : "Resumo consolidado por condomínio (VPNs, Faciais, Controladoras e NVRs/DVRs)",
    periodLabel: `Emitido em ${generatedLabel}`,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  const allDevices = condosData.flatMap((c) => c.devices || []);
  const totalDevices = allDevices.length;
  const onlineDevices = allDevices.filter((d) => d.status === "online" && !(d.sip_enabled && d.sip_registered === false)).length;
  const offlineDevices = totalDevices - onlineDevices;
  const nvrDevices = allDevices.filter((d) => d.type === "nvr");
  const nvrOnline = nvrDevices.filter((d) => d.status === "online").length;
  const healthPct = totalDevices > 0 ? Math.round((onlineDevices / totalDevices) * 100) : 100;

  drawKpiCards(doc, [
    { label: "CONDOMÍNIOS", value: String(condosData.length), sub: "No escopo", color: COLORS.primary },
    { label: "ONLINE AGORA", value: `${onlineDevices}/${totalDevices}`, sub: `${healthPct}% operacionais`, color: COLORS.green },
    { label: "OFFLINE / FALHA", value: String(offlineDevices), sub: offlineDevices > 0 ? "Requer atenção" : "Tudo normal", color: offlineDevices > 0 ? COLORS.red : COLORS.green },
    { label: "NVRs / DVRs", value: nvrDevices.length > 0 ? `${nvrOnline}/${nvrDevices.length}` : "--", sub: nvrDevices.length > 0 ? "CFTV testado" : "Nenhum cadastrado", color: COLORS.amber },
  ]);

  const typeLabels = {
    vpn: "VPN / Link",
    voip: "Servidor VoIP",
    facial: "Facial",
    centralizadora: "Controladora",
    nvr: "NVR / DVR",
  };

  const columns = [
    { key: "type", label: "Tipo", width: 76 },
    { key: "name", label: "Equipamento", width: 150, bold: true },
    { key: "addr", label: "IP / Porta", width: 100, muted: true },
    { key: "latency", label: "Latência", width: 52, align: "center" },
    { key: "sip", label: "SIP", width: 65, align: "center" },
    { key: "status", label: "Situação", width: 72, align: "center" },
  ];

  if (condosData.length === 0) {
    drawSectionTitle(doc, "Nenhum condomínio encontrado para o filtro selecionado");
  } else {
    for (const condo of condosData) {
      const devs = condo.devices || [];
      const okCount = devs.filter((d) => d.status === "online" && !(d.sip_enabled && d.sip_registered === false)).length;
      const partnerTag = condo.partner ? ` • Parceiro: ${condo.partner}` : "";
      const cityTag = condo.city ? ` (${condo.city})` : "";
      const headerText = `${condo.name}${cityTag}${partnerTag}  —  ${okCount}/${devs.length} Online`;

      // Evita deixar o título do condomínio sozinho no rodapé da página
      if (doc.y > doc.page.height - 140) {
        doc.addPage();
        doc.y = 44;
      }

      drawSectionTitle(doc, headerText);

      if (devs.length === 0) {
        doc.fillColor(COLORS.muted).font("Helvetica").fontSize(8.5).text("Nenhum equipamento cadastrado neste condomínio.", 40, doc.y);
        doc.y += 16;
        continue;
      }

      const rows = devs.map((d) => {
        const isSipOff = d.type === "facial" && d.sip_enabled && d.sip_registered === false;
        const isOk = d.status === "online" && !isSipOff;
        const statusBadge = isOk
          ? { badge: true, text: "ONLINE", bg: COLORS.greenBg, color: COLORS.green }
          : isSipOff
            ? { badge: true, text: "SIP OFF", bg: COLORS.amberBg, color: COLORS.amber }
            : { badge: true, text: "OFFLINE", bg: COLORS.redBg, color: COLORS.red };

        const sipText = d.type === "facial" && d.sip_enabled
          ? (d.sip_registered === true ? `OK [${d.sip_ramal || "-"}]` : `OFF [${d.sip_ramal || "-"}]`)
          : "--";

        const addrText = (d.type === "vpn" || !d.port || d.port === "0")
          ? d.ip
          : `${d.ip}:${d.port}`;

        return {
          type: typeLabels[d.type] || d.type,
          name: d.name || "",
          addr: addrText,
          latency: d.latency != null ? `${d.latency}ms` : "--",
          sip: sipText,
          status: statusBadge,
        };
      });

      drawTable(doc, columns, rows);
      doc.y += 12;
    }
  }

  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

/**
 * Relatório Executivo de CFTV (Digifort) separado em seções por Parceiro.
 * Mostra prefixo PR/PF, DVR/NVR, Ping ICMP (se executado), câmeras OK e câmeras com falha.
 */
async function generateDigifortCftvPdf({
  reportData,
  scopeLabel = "Todos os parceiros",
  companyName,
  customLogoBase64,
}) {
  const doc = createDoc();
  const data = reportData || { sections: [], summary: {} };
  const s = data.summary || {};
  const generatedLabel = new Date().toLocaleString("pt-BR");

  drawHeader(doc, {
    title: "RELATÓRIO DE CFTV — DIGIFORT",
    subtitle: data.pingExecuted
      ? "Status das câmeras via Digifort • Ping nos DVRs"
      : "Status consolidado das câmeras via Digifort",
    periodLabel: generatedLabel,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  const activeCams = Number(s.activeCameras) || 0;
  const workingCams = Number(s.workingCameras) || 0;
  const camPct = activeCams > 0 ? Math.round((workingCams / activeCams) * 100) : 100;
  const pingSub = (Number(s.pingTestedCount) || 0) > 0
    ? `Ping: ${s.pingOnlineCount || 0} OK / ${s.pingOfflineCount || 0} sem resp.`
    : "Câmeras via Digifort";

  drawKpiCards(doc, [
    { label: "DVRs / NVRs", value: String(s.totalDvrs || 0), sub: pingSub, color: COLORS.primary },
    { label: "CÂMERAS OK", value: `${workingCams}/${activeCams}`, sub: `${camPct}% funcionando`, color: COLORS.green },
    {
      label: "CÂMERAS C/ FALHA",
      value: String(s.offlineCameras || 0),
      sub: (s.offlineCameras || 0) > 0 ? "Sem vídeo / offline" : "Tudo normal",
      color: (s.offlineCameras || 0) > 0 ? COLORS.red : COLORS.green,
    },
    {
      label: "SEÇÕES / PARCEIROS",
      value: String(s.sectionsCount || 0),
      sub: `PR: ${s.prCount || 0} • PF: ${s.pfCount || 0}`,
      color: COLORS.amber,
    },
  ]);

  // Soma exata = 515px (A4 595 - 80 margens)
  const columns = [
    { key: "type", label: "Tipo", width: 34, align: "center" },
    { key: "dvr", label: "DVR / NVR", width: 160, bold: true },
    { key: "conn", label: "Conexão", width: 74, align: "center" },
    { key: "cams", label: "Câmeras", width: 52, align: "center" },
    { key: "status", label: "Situação", width: 58, align: "center" },
    { key: "details", label: "Detalhes / Falhas", width: 137 },
  ];

  const sections = Array.isArray(data.sections) ? data.sections : [];
  if (sections.length === 0) {
    drawSectionTitle(doc, "Nenhum DVR ou câmera encontrado para os filtros selecionados");
  } else {
    for (const sec of sections) {
      if (doc.y > doc.page.height - 135) {
        doc.addPage();
        doc.y = 44;
      }

      const secPrefix = sec.isUnassigned ? sec.label : `Parceiro: ${sec.label}`;
      const secTitle = `${secPrefix}  —  ${sec.totalDvrs} DVR${sec.totalDvrs !== 1 ? "s" : ""} • ${sec.workingCameras}/${sec.activeCameras} câmeras OK${sec.offlineCameras > 0 ? ` • ${sec.offlineCameras} c/ falha` : ""}`;
      drawSectionTitle(doc, secTitle);

      const rows = (sec.dvrs || []).map((d) => {
        let connCell = "--";
        if (d.pingOnline === true) {
          connCell = { badge: true, text: `${d.pingLatency != null ? d.pingLatency : 1}ms`, bg: COLORS.greenBg, color: COLORS.green };
        } else if (d.connectionType === "cloud") {
          connCell = "Nuvem P2P";
        } else if (d.pingOnline === false && d.workingCameras > 0) {
          connCell = "ICMP bloq.";
        } else if (d.pingOnline === false) {
          connCell = { badge: true, text: "Sem ping", bg: COLORS.redBg, color: COLORS.red };
        }

        let statusBadge;
        if (d.status === "ok") {
          statusBadge = { badge: true, text: "OK", bg: COLORS.greenBg, color: COLORS.green };
        } else if (d.status === "partial") {
          statusBadge = { badge: true, text: "PARCIAL", bg: COLORS.amberBg, color: COLORS.amber };
        } else if (d.status === "disabled") {
          statusBadge = { badge: true, text: "INATIVO", bg: COLORS.zebra, color: COLORS.muted };
        } else {
          statusBadge = { badge: true, text: "OFFLINE", bg: COLORS.redBg, color: COLORS.red };
        }

        let details = "Todas OK";
        if (d.status === "disabled") {
          details = `${d.disabledCameras} desativada(s)`;
        } else if (d.status === "offline") {
          const maxInact = Math.max(0, ...(d.failingCameras || []).map((c) => c.inactiveSeconds || 0));
          const durTxt = maxInact >= 60 ? ` • ${formatDuration(maxInact)}` : "";
          details = `Todas fora (${d.offlineCameras} câm${durTxt})`;
        } else if (d.offlineCameras > 0) {
          const list = (d.failingCameras || []).slice(0, 3).map((c) => c.shortLabel).join(", ");
          const extra = d.failingCameras.length > 3 ? ` +${d.failingCameras.length - 3}` : "";
          const maxInact = Math.max(0, ...(d.failingCameras || []).map((c) => c.inactiveSeconds || 0));
          const durTxt = maxInact >= 60 ? ` (${formatDuration(maxInact)})` : "";
          details = `${list}${extra}${durTxt}`;
        }

        return {
          type: d.portariaType || "--",
          dvr: d.dvrName || "",
          conn: connCell,
          cams: `${d.workingCameras}/${d.activeCameras}`,
          status: statusBadge,
          details,
        };
      });

      drawTable(doc, columns, rows);
      doc.y += 12;
    }
  }

  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

function formatDvrRowsForPdf(dvrs = []) {
  return dvrs.map((d) => {
    let connCell = "--";
    if (d.pingOnline === true) {
      connCell = { badge: true, text: `${d.pingLatency != null ? d.pingLatency : 1}ms`, bg: COLORS.greenBg, color: COLORS.green };
    } else if (d.connectionType === "cloud") {
      connCell = "Nuvem P2P";
    } else if (d.pingOnline === false && d.workingCameras > 0) {
      connCell = "ICMP bloq.";
    } else if (d.pingOnline === false) {
      connCell = { badge: true, text: "Sem ping", bg: COLORS.redBg, color: COLORS.red };
    }

    let statusBadge;
    if (d.status === "ok") {
      statusBadge = { badge: true, text: "OK", bg: COLORS.greenBg, color: COLORS.green };
    } else if (d.status === "partial") {
      statusBadge = { badge: true, text: "PARCIAL", bg: COLORS.amberBg, color: COLORS.amber };
    } else if (d.status === "disabled") {
      statusBadge = { badge: true, text: "INATIVO", bg: COLORS.zebra, color: COLORS.muted };
    } else {
      statusBadge = { badge: true, text: "OFFLINE", bg: COLORS.redBg, color: COLORS.red };
    }

    let details = "Todas OK";
    if (d.isManualNvr) {
      details = d.status === "ok" ? "NVR/DVR online" : "Sem resposta";
    } else if (d.status === "disabled") {
      details = `${d.disabledCameras} desativada(s)`;
    } else if (d.status === "offline") {
      const maxInact = Math.max(0, ...(d.failingCameras || []).map((c) => c.inactiveSeconds || 0));
      const durTxt = maxInact >= 60 ? ` • ${formatDuration(maxInact)}` : "";
      details = `Todas fora (${d.offlineCameras} câm${durTxt})`;
    } else if (d.offlineCameras > 0) {
      const list = (d.failingCameras || []).slice(0, 3).map((c) => c.shortLabel).join(", ");
      const extra = d.failingCameras.length > 3 ? ` +${d.failingCameras.length - 3}` : "";
      const maxInact = Math.max(0, ...(d.failingCameras || []).map((c) => c.inactiveSeconds || 0));
      const durTxt = maxInact >= 60 ? ` (${formatDuration(maxInact)})` : "";
      details = `${list}${extra}${durTxt}`;
    }

    return {
      dvr: d.dvrName || "",
      conn: connCell,
      cams: d.isManualNvr ? "--" : `${d.workingCameras}/${d.activeCameras}`,
      status: statusBadge,
      details,
    };
  });
}

function drawCondoBanner(doc, condo) {
  const x = 40;
  const w = doc.page.width - 80;
  const y = doc.y;
  const h = 24;

  doc.save();
  doc.roundedRect(x, y, w, h, 4).fillAndStroke("#f1f5f9", COLORS.border);

  let tx = x + 10;
  if (condo.portariaType === "PR" || condo.portariaType === "PF") {
    const isPr = condo.portariaType === "PR";
    doc.roundedRect(tx, y + 5.5, 22, 13, 3).fill(isPr ? "#dbeafe" : "#e2e8f0");
    doc
      .fillColor(isPr ? "#1d4ed8" : "#334155")
      .font("Helvetica-Bold")
      .fontSize(7)
      .text(condo.portariaType, tx, y + 8, { width: 22, height: 9, align: "center", lineBreak: false });
    tx += 28;
  }

  const metaParts = [];
  if (condo.city) metaParts.push(`(${condo.city})`);
  if (condo.partner) metaParts.push(`• ${condo.partner}`);
  const titleText = `${condo.name}${metaParts.length ? ` ${metaParts.join(" ")}` : ""}`;

  doc
    .fillColor(COLORS.navy)
    .font("Helvetica-Bold")
    .fontSize(9.2)
    .text(titleText, tx, y + 7.5, { width: w - (tx - x) - 160, height: 12, lineBreak: false, ellipsis: true });

  // Pills de resumo no lado direito (Acesso + CFTV)
  const accAllOk = condo.accessIssues === 0;
  const accLabel = `Acesso: ${condo.accessOk}/${condo.accessTotal}`;
  doc.roundedRect(x + w - 154, y + 5.5, 68, 13, 3).fill(accAllOk ? COLORS.greenBg : COLORS.amberBg);
  doc
    .fillColor(accAllOk ? COLORS.green : COLORS.amber)
    .font("Helvetica-Bold")
    .fontSize(6.8)
    .text(accLabel, x + w - 154, y + 8, { width: 68, height: 9, align: "center", lineBreak: false });

  const hasCftv = condo.dvrsCount > 0;
  const cftvAllOk = hasCftv && condo.dvrIssues === 0 && condo.camerasOffline === 0;
  const cftvLabel = condo.camerasTotal > 0
    ? `CFTV: ${condo.camerasOk}/${condo.camerasTotal} câm`
    : (hasCftv ? `CFTV: ${condo.dvrsCount - condo.dvrIssues}/${condo.dvrsCount} DVR` : "CFTV: --");
  doc.roundedRect(x + w - 82, y + 5.5, 74, 13, 3).fill(
    !hasCftv ? COLORS.zebra : cftvAllOk ? COLORS.greenBg : (condo.camerasOk === 0 && condo.camerasTotal > 0 ? COLORS.redBg : COLORS.amberBg)
  );
  doc
    .fillColor(!hasCftv ? COLORS.muted : cftvAllOk ? COLORS.green : (condo.camerasOk === 0 && condo.camerasTotal > 0 ? COLORS.red : COLORS.amber))
    .font("Helvetica-Bold")
    .fontSize(6.8)
    .text(cftvLabel, x + w - 82, y + 8, { width: 74, height: 9, align: "center", lineBreak: false });

  doc.restore();
  doc.y = y + h + 7;
}

/**
 * Relatório Final Unificado por Condomínio:
 * Dentro de cada local, exibe duas tabelas separadas:
 * 1. Controle de Acesso (VPN, Faciais/SIP e Controladoras)
 * 2. CFTV (DVRs/NVRs e Câmeras do Digifort)
 */
async function generateUnifiedFinalPdf({
  unifiedData,
  scopeLabel = "Todos os condomínios",
  liveChecked = false,
  showIp = false,
  groupByPartner = true,
  companyName,
  customLogoBase64,
}) {
  const doc = createDoc();
  const data = unifiedData || { condos: [], unmatchedDvrs: [], summary: {} };
  const s = data.summary || {};
  const generatedLabel = new Date().toLocaleString("pt-BR");

  drawHeader(doc, {
    title: "RELATÓRIO FINAL — ACESSO E CFTV",
    subtitle: liveChecked
      ? "Testes ao vivo de Faciais/SIP/VPN e DVRs/Câmeras (Digifort)"
      : "Resumo consolidado de Acesso e CFTV por condomínio",
    periodLabel: generatedLabel,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  drawKpiCards(doc, [
    {
      label: "CONDOMÍNIOS",
      value: String(s.condosCount || 0),
      sub: "No escopo",
      color: COLORS.primary,
    },
    {
      label: "ACESSO / FACIAIS",
      value: `${s.accessOk || 0}/${s.accessTotal || 0}`,
      sub: "VPN + Faciais + SIP",
      color: COLORS.green,
    },
    {
      label: "DVRs / CÂMERAS",
      value: s.camerasTotal > 0 ? `${s.camerasOk || 0}/${s.camerasTotal || 0}` : String(s.dvrsTotal || 0),
      sub: `${s.dvrsTotal || 0} DVR${s.dvrsTotal !== 1 ? "s" : ""}${s.camerasOffline > 0 ? ` • ${s.camerasOffline} c/ falha` : ""}`,
      color: COLORS.amber,
    },
    {
      label: "PENDÊNCIAS",
      value: String(s.pendingCount || 0),
      sub: (s.pendingCount || 0) > 0 ? "Requer atenção" : "Tudo operacional",
      color: (s.pendingCount || 0) > 0 ? COLORS.red : COLORS.green,
    },
  ]);

  if (data.digifortError) {
    doc.save();
    doc.roundedRect(40, doc.y, doc.page.width - 80, 22, 4).fillAndStroke(COLORS.amberBg, "#fcd34d");
    doc
      .fillColor(COLORS.amber)
      .font("Helvetica-Bold")
      .fontSize(7.5)
      .text(`Aviso Digifort: ${data.digifortError}`, 48, doc.y + 7, {
        width: doc.page.width - 96,
        height: 11,
        lineBreak: false,
        ellipsis: true,
      });
    doc.restore();
    doc.y += 30;
  }

  const typeLabels = {
    vpn: "VPN / Link",
    voip: "Servidor VoIP",
    facial: "Facial",
    centralizadora: "Controladora",
    nvr: "NVR / DVR",
  };

  // Soma exata = 515px
  const accessCols = showIp
    ? [
        { key: "type", label: "Tipo", width: 68 },
        { key: "name", label: "Equipamento", width: 148, bold: true },
        { key: "ip", label: "IP", width: 94, muted: true },
        { key: "latency", label: "Latência", width: 55, align: "center" },
        { key: "sip", label: "SIP", width: 78, align: "center" },
        { key: "status", label: "Situação", width: 72, align: "center" },
      ]
    : [
        { key: "type", label: "Tipo", width: 78 },
        { key: "name", label: "Equipamento", width: 212, bold: true },
        { key: "latency", label: "Latência", width: 65, align: "center" },
        { key: "sip", label: "SIP", width: 85, align: "center" },
        { key: "status", label: "Situação", width: 75, align: "center" },
      ];

  const cftvCols = [
    { key: "dvr", label: "DVR / NVR", width: 170, bold: true },
    { key: "conn", label: "Conexão", width: 78, align: "center" },
    { key: "cams", label: "Câmeras", width: 56, align: "center" },
    { key: "status", label: "Situação", width: 62, align: "center" },
    { key: "details", label: "Detalhes / Falhas", width: 149 },
  ];

  const renderCondoSection = (condo) => {
    if (doc.y > doc.page.height - 170) {
      doc.addPage();
      doc.y = 44;
    }

    drawCondoBanner(doc, condo);

    // Bloco 1: Controle de Acesso
    doc
      .fillColor("#1d4ed8")
      .font("Helvetica-Bold")
      .fontSize(7.4)
      .text("1. CONTROLE DE ACESSO — VPN, FACIAIS E CONTROLADORAS", 40, doc.y, {
        width: doc.page.width - 80,
        height: 11,
        lineBreak: false,
      });
    doc.y += 12;

    if ((condo.accessDevices || []).length === 0) {
      doc
        .fillColor(COLORS.muted)
        .font("Helvetica")
        .fontSize(7.8)
        .text("Nenhum equipamento de acesso cadastrado neste condomínio.", 44, doc.y, { lineBreak: false });
      doc.y += 14;
    } else {
      const accessRows = condo.accessDevices.map((d) => {
        const isSipOff = d.type === "facial" && d.sip_enabled && d.sip_registered === false;
        const isOk = d.status === "online" && !isSipOff;
        const statusBadge = isOk
          ? { badge: true, text: "OK", bg: COLORS.greenBg, color: COLORS.green }
          : isSipOff
            ? { badge: true, text: "SIP OFF", bg: COLORS.amberBg, color: COLORS.amber }
            : { badge: true, text: "OFFLINE", bg: COLORS.redBg, color: COLORS.red };
        const sipText = d.type === "facial" && d.sip_enabled
          ? (d.sip_registered === true ? `OK [${d.sip_ramal || "-"}]` : `OFF [${d.sip_ramal || "-"}]`)
          : "--";
        const addrText = d.type === "vpn" || !d.port || d.port === "0" ? d.ip : `${d.ip}:${d.port}`;
        return {
          type: typeLabels[d.type] || d.type,
          name: d.name || "",
          ip: addrText,
          latency: d.latency != null ? `${d.latency}ms` : "--",
          sip: sipText,
          status: statusBadge,
        };
      });
      drawTable(doc, accessCols, accessRows);
      doc.y += 8;
    }

    // Bloco 2: CFTV
    if (doc.y > doc.page.height - 105) {
      doc.addPage();
      doc.y = 44;
    }
    doc
      .fillColor("#b45309")
      .font("Helvetica-Bold")
      .fontSize(7.4)
      .text("2. CFTV — DVRs / NVRs E CÂMERAS (DIGIFORT)", 40, doc.y, {
        width: doc.page.width - 80,
        height: 11,
        lineBreak: false,
      });
    doc.y += 12;

    if ((condo.dvrs || []).length === 0) {
      doc
        .fillColor(COLORS.muted)
        .font("Helvetica")
        .fontSize(7.8)
        .text("Nenhum DVR/NVR vinculado a este condomínio.", 44, doc.y, { lineBreak: false });
      doc.y += 14;
    } else {
      drawTable(doc, cftvCols, formatDvrRowsForPdf(condo.dvrs));
    }

    doc.y += 14;
  };

  const condos = Array.isArray(data.condos) ? data.condos : [];
  const unmatched = Array.isArray(data.unmatchedDvrs) ? data.unmatchedDvrs : [];

  if (condos.length === 0 && unmatched.length === 0) {
    drawSectionTitle(doc, "Nenhum condomínio ou DVR encontrado para os filtros selecionados");
  } else if (groupByPartner) {
    const groupMap = new Map();
    const ensureGroup = (rawPartner) => {
      const cleanP = String(rawPartner || "").trim();
      const key = cleanP ? cleanP.toLowerCase() : "__none__";
      const label = cleanP ? `Parceiro: ${cleanP}` : "Próprios / Sem Parceiro";
      if (!groupMap.has(key)) {
        groupMap.set(key, { key, label, isUnassigned: !cleanP, condos: [], extraDvrs: [] });
      }
      return groupMap.get(key);
    };

    for (const c of condos) ensureGroup(c.partner).condos.push(c);
    for (const d of unmatched) ensureGroup(d.partner).extraDvrs.push(d);

    const groups = Array.from(groupMap.values()).sort((a, b) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.label.localeCompare(b.label, "pt-BR");
    });

    for (const grp of groups) {
      if (doc.y > doc.page.height - 190) {
        doc.addPage();
        doc.y = 44;
      }

      const parts = [];
      if (grp.condos.length > 0) parts.push(`${grp.condos.length} condomínio${grp.condos.length !== 1 ? "s" : ""}`);
      if (grp.extraDvrs.length > 0) parts.push(`${grp.extraDvrs.length} DVR${grp.extraDvrs.length !== 1 ? "s" : ""} avulso${grp.extraDvrs.length !== 1 ? "s" : ""}`);

      // Faixa de seção do Parceiro (sempre exibida quando groupByPartner=true, mesmo com 1 parceiro)
      const px = 40;
      const pw = doc.page.width - 80;
      const py = doc.y;
      doc.save();
      doc
        .fillColor(COLORS.navy)
        .font("Helvetica-Bold")
        .fontSize(10.5)
        .text(grp.label.toUpperCase(), px, py, { width: pw - 160, height: 14, lineBreak: false, ellipsis: true });
      doc
        .fillColor(COLORS.muted)
        .font("Helvetica-Bold")
        .fontSize(8)
        .text(parts.join(" • "), px + pw - 155, py + 2, { width: 155, height: 12, align: "right", lineBreak: false, ellipsis: true });
      doc
        .moveTo(px, py + 16)
        .lineTo(px + pw, py + 16)
        .lineWidth(1.5)
        .strokeColor(COLORS.primary)
        .stroke();
      doc.restore();
      doc.y = py + 24;

      for (const condo of grp.condos) renderCondoSection(condo);

      if (grp.extraDvrs.length > 0) {
        if (doc.y > doc.page.height - 115) {
          doc.addPage();
          doc.y = 44;
        }
        doc
          .fillColor("#b45309")
          .font("Helvetica-Bold")
          .fontSize(7.4)
          .text(
            `DVRs / NVRs ADICIONAIS DO PARCEIRO (SEM CONDOMÍNIO VINCULADO) — ${grp.extraDvrs.length} DVR${grp.extraDvrs.length !== 1 ? "s" : ""}`,
            40,
            doc.y,
            { width: doc.page.width - 80, height: 11, lineBreak: false, ellipsis: true }
          );
        doc.y += 12;
        drawTable(doc, cftvCols, formatDvrRowsForPdf(grp.extraDvrs));
        doc.y += 14;
      }
    }
  } else {
    for (const condo of condos) renderCondoSection(condo);
    if (unmatched.length > 0) {
      if (doc.y > doc.page.height - 135) {
        doc.addPage();
        doc.y = 44;
      }
      drawSectionTitle(doc, `Outros DVRs (Digifort — sem condomínio vinculado)  —  ${unmatched.length} DVR${unmatched.length !== 1 ? "s" : ""}`);
      drawTable(doc, cftvCols, formatDvrRowsForPdf(unmatched));
    }
  }

  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

const VOIP_DISP_LABELS = {
  entrega: "Entrega / iFood",
  visitante: "Visitante",
  prestador: "Prestador",
  morador: "Morador",
  emergencia: "Emergência",
  outro: "Outro / Engano",
};

function generateVoipReportPdf({ logs = [], periodLabel = "Últimos 7 dias", scopeLabel = "Todos os condomínios", companyName, customLogoBase64 }) {
  const doc = createDoc();
  drawHeader(doc, {
    title: "Relatório de Atendimentos VoIP",
    subtitle: "Central de Atendimento Multi-Conta • SLA, IA e Tabulações",
    periodLabel,
    scopeLabel,
    companyName,
    customLogoBase64,
  });

  const total = logs.length;
  const answered = logs.filter((l) => l.status === "answered" || l.status === "transferred");
  const missed = total - answered.length;
  const viaAi = logs.filter((l) => Boolean(l.via_ai)).length;
  const slaOk = answered.filter((l) => Number(l.wait_seconds) <= 15).length;
  const slaPct = answered.length ? Math.round((slaOk / answered.length) * 100) : 100;
  const avgWait = total ? Math.round(logs.reduce((s, l) => s + (Number(l.wait_seconds) || 0), 0) / total) : 0;
  const avgDur = answered.length ? Math.round(answered.reduce((s, l) => s + (Number(l.duration_seconds) || 0), 0) / answered.length) : 0;

  drawKpiCards(doc, [
    { label: "Total Chamadas", value: String(total), sub: `${answered.length} atendidas`, color: COLORS.primary },
    { label: "SLA <= 15s", value: `${slaPct}%`, sub: `${slaOk} no prazo`, color: slaPct >= 85 ? COLORS.green : COLORS.amber },
    { label: "Retidas pela IA", value: String(viaAi), sub: "Pré-atendimento", color: COLORS.purple },
    { label: "TME / TMA", value: `${avgWait}s`, sub: `Conv.: ${formatDuration(avgDur)}`, color: COLORS.slate },
    { label: "Perdidas", value: String(missed), sub: "P/ retorno", color: missed > 0 ? COLORS.red : COLORS.green },
  ]);

  drawSectionTitle(doc, "Distribuição por Tabulação / Motivo");
  const dispCounts = {};
  for (const l of answered) {
    const k = l.disposition || "nao_tabulado";
    dispCounts[k] = (dispCounts[k] || 0) + 1;
  }
  const dispRows = Object.entries(dispCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([key, count]) => {
      const pct = answered.length ? Math.round((count / answered.length) * 100) : 0;
      return {
        motivo: VOIP_DISP_LABELS[key] || "Não tabulado",
        qtd: String(count),
        pct: `${pct}%`,
      };
    });
  if (dispRows.length === 0) {
    dispRows.push({ motivo: "Sem atendimentos tabulados no período", qtd: "0", pct: "0%" });
  }
  drawTable(
    doc,
    [
      { key: "motivo", label: "Motivo / Tabulação", width: 320 },
      { key: "qtd", label: "Qtd.", width: 100, align: "center" },
      { key: "pct", label: "Participação", width: 95, align: "center" },
    ],
    dispRows
  );
  doc.y += 14;

  drawSectionTitle(doc, `Detalhamento de Chamadas (${Math.min(logs.length, 150)} exibidas)`);
  const detailRows = logs.slice(0, 150).map((l) => {
    const dt = l.ended_at ? new Date(l.ended_at).toLocaleString("pt-BR", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" }) : "--";
    const local = `${l.condo_name || "—"} (${l.caller_id || "-"})`;
    const waitSec = Number(l.wait_seconds) || 0;
    const waitStr = `${waitSec}s${waitSec <= 15 ? " OK" : " >15s"}`;
    const durStr = formatDuration(Number(l.duration_seconds) || 0);
    const aiStr = l.via_ai ? "Sim" : "Não";
    const motivo = VOIP_DISP_LABELS[l.disposition] || (l.status === "missed" ? "Perdida" : "—");
    const statusLabel = l.status === "answered" ? "Atendida" : l.status === "transferred" ? "Transf." : l.status === "rejected" ? "Desviada" : "Perdida";
    const statusBadge = l.status === "answered" || l.status === "transferred"
      ? { badge: true, text: statusLabel, bg: COLORS.greenBg, color: COLORS.green }
      : { badge: true, text: statusLabel, bg: COLORS.redBg, color: COLORS.red };
    return {
      dt,
      local,
      wait: waitStr,
      dur: durStr,
      ia: aiStr,
      motivo,
      status: statusBadge,
      obs: l.note || "—",
    };
  });

  drawTable(
    doc,
    [
      { key: "dt", label: "Data/Hora", width: 68 },
      { key: "local", label: "Condomínio / Ramal", width: 120 },
      { key: "wait", label: "Espera", width: 48, align: "center" },
      { key: "dur", label: "Dur.", width: 40, align: "center" },
      { key: "ia", label: "IA", width: 26, align: "center" },
      { key: "motivo", label: "Motivo", width: 68 },
      { key: "status", label: "Status", width: 52, align: "center" },
      { key: "obs", label: "Obs.", width: 93 },
    ],
    detailRows
  );

  addFooters(doc, companyName);
  return renderDocToBuffer(doc);
}

module.exports = { generateCallsPdf, generateEventsPdf, generateCondosStatusPdf, generateDigifortCftvPdf, generateUnifiedFinalPdf, generateVoipReportPdf };
