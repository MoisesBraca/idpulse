const express = require("express");
const xlsx = require("xlsx");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { getActiveCalls, checkDevicesCallStatusNow } = require("../workers/callWorker");
const { formatDuration } = require("../services/telegram");
const { generateCallsPdf } = require("../services/pdfReport");
const { getAppSettings } = require("../services/appSettings");

const router = express.Router();

function computeSinceDate(daysParam) {
  const days = parseInt(daysParam, 10) || 1;
  const now = new Date();
  if (days <= 1) {
    // Desde 00:00:00 do dia atual (horário local do servidor)
    return new Date(now.getFullYear(), now.getMonth(), now.getDate(), 0, 0, 0, 0);
  }
  const d = new Date(now);
  d.setDate(d.getDate() - Math.min(days, 90));
  d.setHours(0, 0, 0, 0);
  return d;
}

function parseLocalDate(str, endOfDay = false) {
  if (!str || !/^\d{4}-\d{2}-\d{2}$/.test(String(str).trim())) return null;
  const [y, m, d] = String(str).trim().split("-").map(Number);
  if (endOfDay) return new Date(y, m - 1, d, 23, 59, 59, 999);
  return new Date(y, m - 1, d, 0, 0, 0, 0);
}

function buildCallsQuery(query) {
  const startDt = parseLocalDate(query.startDate, false);
  const endDt = parseLocalDate(query.endDate, true);

  let since;
  let until = null;
  if (startDt) {
    since = startDt;
    until = endDt && endDt >= startDt ? endDt : parseLocalDate(query.startDate, true);
  } else {
    since = computeSinceDate(query.days);
  }

  const params = [since];
  const conditions = ["started_at >= $1"];

  if (until) {
    params.push(until);
    conditions.push(`started_at <= $${params.length}`);
  }

  if (query.condoId && !Number.isNaN(Number(query.condoId))) {
    params.push(Number(query.condoId));
    conditions.push(`condo_id = $${params.length}`);
  }

  return {
    where: `WHERE ${conditions.join(" AND ")}`,
    params,
    since,
    until,
  };
}

router.get("/live-check", authRequired("viewer"), async (req, res) => {
  try {
    const rawIds = typeof req.query.ids === "string" ? req.query.ids : "";
    const ids = rawIds
      .split(",")
      .map((s) => Number(s.trim()))
      .filter((n) => Number.isInteger(n) && n > 0)
      .slice(0, 5);

    if (ids.length === 0) {
      return res.json({ activeIds: [] });
    }
    const result = await checkDevicesCallStatusNow(db, ids);
    res.json(result);
  } catch (err) {
    console.error("GET /api/calls/live-check erro:", err.message);
    res.status(500).json({ error: "Erro ao verificar status da chamada" });
  }
});

router.get("/stats", authRequired("viewer"), async (req, res) => {
  try {
    const { where, params } = buildCallsQuery(req.query);
    const result = await db.query(
      `SELECT * FROM calls ${where} ORDER BY started_at DESC`,
      params
    );
    const rows = result.rows;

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
        condoMap.set(key, {
          condoId: c.condo_id,
          condoName: c.condo_name || "Desconhecido",
          count: 0,
          totalDur: 0,
          durCount: 0,
        });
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
        condoId: c.condoId,
        condoName: c.condoName,
        count: c.count,
        avgDuration: c.durCount > 0 ? Math.round(c.totalDur / c.durCount) : 0,
      }))
      .sort((a, b) => b.count - a.count);

    const allActive = getActiveCalls();
    const condoFilterId = req.query.condoId ? Number(req.query.condoId) : null;
    const activeCalls = condoFilterId
      ? allActive.filter((a) => a.condoId === condoFilterId)
      : allActive;

    if (activeCalls.length > maxConcurrent) {
      maxConcurrent = activeCalls.length;
      maxConcurrentAt = new Date().toISOString();
    }

    // Comparativo com período anterior (mesma duração do intervalo consultado)
    const { since: currentSince, until: currentUntil } = buildCallsQuery(req.query);
    const spanMs = currentUntil
      ? Math.max(86400000, currentUntil.getTime() - currentSince.getTime() + 1)
      : Math.max(1, parseInt(req.query.days, 10) || 1) * 86400000;
    const prevSince = new Date(currentSince.getTime() - spanMs);
    const prevParams = [prevSince, currentSince];
    let prevWhere = "WHERE started_at >= $1 AND started_at < $2";
    if (condoFilterId) {
      prevParams.push(condoFilterId);
      prevWhere += " AND condo_id = $3";
    }
    const prevRes = await db.query(`SELECT COUNT(*) AS cnt FROM calls ${prevWhere}`, prevParams);
    const previousTotalCalls = Number(prevRes.rows[0]?.cnt || 0);
    const deltaPct = previousTotalCalls > 0
      ? Math.round(((rows.length - previousTotalCalls) / previousTotalCalls) * 100)
      : (rows.length > 0 ? 100 : 0);

    // Mapa de calor 7x24 (0=Seg .. 6=Dom) + % dias úteis + % após 18h
    const heatmap = Array.from({ length: 7 }, () => Array(24).fill(0));
    let weekdayCalls = 0;
    let after18Calls = 0;
    const nightHours = Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));

    for (const c of rows) {
      const dt = new Date(c.started_at);
      if (Number.isNaN(dt.getTime())) continue;
      const jsDay = dt.getDay(); // 0=Dom, 1=Seg ... 6=Sab
      const monIdx = jsDay === 0 ? 6 : jsDay - 1;
      const hr = dt.getHours();
      if (hr >= 0 && hr < 24) {
        heatmap[monIdx][hr]++;
        if (monIdx <= 4) weekdayCalls++;
        if (hr >= 18 || hr < 6) {
          after18Calls++;
          nightHours[hr].count++;
        }
      }
    }

    let nightPeak = { hour: 18, count: 0 };
    for (const nh of nightHours) {
      if (nh.count > nightPeak.count) nightPeak = nh;
    }

    const weekdaySharePct = rows.length > 0 ? Math.round((weekdayCalls / rows.length) * 100) : 0;
    const after18Pct = rows.length > 0 ? Math.round((after18Calls / rows.length) * 100) : 0;

    res.json({
      activeCalls,
      activeCount: activeCalls.length,
      totalCalls: rows.length,
      previousTotalCalls,
      deltaPct,
      avgDuration: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
      maxConcurrent,
      maxConcurrentAt,
      peakHour,
      nightPeak,
      weekdaySharePct,
      after18Pct,
      heatmap,
      byHour,
      byCondo,
      recentCalls: rows.slice(0, 50),
    });
  } catch (err) {
    console.error("GET /api/calls/stats erro:", err.message);
    res.status(500).json({ error: "Erro ao carregar estatísticas de chamadas" });
  }
});

router.post("/ask", authRequired("viewer"), async (req, res) => {
  const rawQuestion = typeof req.body?.question === "string" ? req.body.question.trim() : "";
  if (!rawQuestion) {
    return res.status(400).json({ error: "Digite uma pergunta ou o nome de um condomínio." });
  }

  const q = rawQuestion
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");

  try {
    const condos = (await db.query("SELECT * FROM condos")).rows;
    const devices = (await db.query("SELECT id, condo_id, name, type, ip, status, latency, sip_enabled, sip_registered FROM devices")).rows;
    const since7d = new Date();
    since7d.setDate(since7d.getDate() - 7);
    const since24h = new Date();
    since24h.setHours(0, 0, 0, 0);

    // 1. Verifica se perguntou sobre um condomínio específico
    const matchedCondo = condos.find((c) => {
      const cname = String(c.name || "").toLowerCase().normalize("NFD").replace(/[\u0300-\u036f]/g, "");
      return cname.length >= 3 && q.includes(cname);
    });

    if (matchedCondo) {
      const cDevs = devices.filter((d) => d.condo_id === matchedCondo.id);
      const online = cDevs.filter((d) => d.status === "online").length;
      const vpn = cDevs.find((d) => d.type === "vpn");
      const callsToday = (await db.query("SELECT COUNT(*) AS cnt FROM calls WHERE condo_id = $1 AND started_at >= $2", [matchedCondo.id, since24h])).rows[0]?.cnt || 0;
      const drops7d = (await db.query("SELECT COUNT(*) AS cnt FROM events WHERE condo_id = $1 AND created_at >= $2 AND status IN ('OFFLINE', 'VPN OFF', 'SIP OFF')", [matchedCondo.id, since7d])).rows[0]?.cnt || 0;
      return res.json({
        answer: `${matchedCondo.name}: ${online}/${cDevs.length} aparelhos online${vpn ? ` • VPN ${vpn.status === "online" ? `OK (${vpn.latency ?? "--"}ms)` : "OFFLINE"}` : ""} • ${callsToday} ligações hoje • ${drops7d} quedas nos últimos 7 dias.`,
      });
    }

    // 2. Instabilidade / quedas / VPNs
    if (q.includes("instav") || q.includes("caindo") || q.includes("caiu") || q.includes("queda") || q.includes("vpn")) {
      const isVpn = q.includes("vpn");
      const evRes = await db.query(
        `SELECT condo_name, device_name, COUNT(*) AS cnt FROM events
         WHERE created_at >= $1 AND status IN ('OFFLINE', 'VPN OFF', 'SIP OFF') ${isVpn ? "AND event_type = 'VPN'" : ""}
         GROUP BY condo_name, device_name ORDER BY cnt DESC LIMIT 3`,
        [since7d]
      );
      if (evRes.rows.length === 0) {
        return res.json({ answer: `Nenhuma queda${isVpn ? " de VPN" : ""} registrada nos últimos 7 dias — operação estável!` });
      }
      const list = evRes.rows.map((r) => `${r.condo_name} (${r.device_name}: ${r.cnt}x)`).join(" • ");
      return res.json({ answer: `Maiores ocorrências${isVpn ? " de VPN" : ""} nos últimos 7 dias: ${list}.` });
    }

    // 3. Turno noturno / após 18h
    if (q.includes("noite") || q.includes("noturn") || q.includes("18h") || q.includes("madrugada")) {
      const calls = (await db.query("SELECT started_at FROM calls WHERE started_at >= $1", [since7d])).rows;
      let night = 0;
      const hrMap = new Map();
      for (const c of calls) {
        const hr = new Date(c.started_at).getHours();
        if (hr >= 18 || hr < 6) {
          night++;
          hrMap.set(hr, (hrMap.get(hr) || 0) + 1);
        }
      }
      const pct = calls.length > 0 ? Math.round((night / calls.length) * 100) : 0;
      let topHr = 19;
      let topCnt = 0;
      for (const [hr, cnt] of hrMap.entries()) {
        if (cnt > topCnt) { topHr = hr; topCnt = cnt; }
      }
      return res.json({
        answer: `Nos últimos 7 dias, o turno noturno (18h–06h) concentrou ${night} ligações (${pct}% do total), com pico às ${String(topHr).padStart(2, "0")}h (${topCnt} lig.).`,
      });
    }

    // 4. Condomínio que mais chamou / pico
    const calls7d = (await db.query("SELECT condo_name, started_at, concurrent_peak FROM calls WHERE started_at >= $1", [since7d])).rows;
    if (calls7d.length === 0) {
      return res.json({ answer: "Ainda não há ligações suficientes registradas nos últimos 7 dias para gerar comparativo." });
    }
    const cMap = new Map();
    const hMap = Array(24).fill(0);
    let maxConc = 1;
    for (const c of calls7d) {
      cMap.set(c.condo_name, (cMap.get(c.condo_name) || 0) + 1);
      const hr = new Date(c.started_at).getHours();
      if (hr >= 0 && hr < 24) hMap[hr]++;
      if ((Number(c.concurrent_peak) || 1) > maxConc) maxConc = Number(c.concurrent_peak);
    }
    const topCondos = Array.from(cMap.entries()).sort((a, b) => b[1] - a[1]).slice(0, 3);
    let bestHr = 0;
    for (let i = 1; i < 24; i++) if (hMap[i] > hMap[bestHr]) bestHr = i;

    return res.json({
      answer: `Últimos 7 dias: ${calls7d.length} ligações no total • Pico às ${String(bestHr).padStart(2, "0")}h (${hMap[bestHr]} lig.) • Máx. ${maxConc} simultâneas • Top condomínios: ${topCondos.map(([n, v]) => `${n} (${v})`).join(", ")}.`,
    });
  } catch (err) {
    console.error("POST /api/calls/ask erro:", err.message);
    res.status(500).json({ error: "Erro ao consultar dados da central" });
  }
});

router.get("/download", authRequired("viewer"), async (req, res) => {
  try {
    const { where, params } = buildCallsQuery(req.query);
    const result = await db.query(
      `SELECT * FROM calls ${where} ORDER BY started_at DESC`,
      params
    );
    const rows = result.rows;

    const headers = ["Data/Hora Início", "Condomínio", "Aparelho", "Ramal SIP", "Duração", "Simultâneas"];
    const data = rows.map((c) => [
      new Date(c.started_at).toLocaleString("pt-BR"),
      c.condo_name || "",
      c.device_name || "",
      c.sip_ramal || "",
      formatDuration(c.duration_seconds) || "Em andamento",
      c.concurrent_peak || 1,
    ]);

    const wsData = [
      ["ID Pulse — Relatório de Atendimentos (Ligações)"],
      [],
      headers,
      ...data,
    ];

    const ws = xlsx.utils.aoa_to_sheet(wsData);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 5 } }];
    ws["!cols"] = [{ wch: 20 }, { wch: 24 }, { wch: 24 }, { wch: 12 }, { wch: 14 }, { wch: 12 }];

    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Atendimentos");
    const excelBuffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });

    const filename = `atendimentos_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(excelBuffer);
  } catch (err) {
    console.error("GET /api/calls/download erro:", err.message);
    res.status(500).send("Erro ao gerar Excel de atendimentos");
  }
});

router.get("/report-pdf", authRequired("viewer"), async (req, res) => {
  try {
    const { where, params } = buildCallsQuery(req.query);
    const result = await db.query(
      `SELECT * FROM calls ${where} ORDER BY started_at DESC`,
      params
    );
    const rows = result.rows;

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

    const days = parseInt(req.query.days, 10) || 1;
    const fmtBr = (iso) => String(iso).split("-").reverse().join("/");
    const periodLabel = req.query.startDate
      ? `${fmtBr(req.query.startDate)} a ${fmtBr(req.query.endDate || req.query.startDate)}`
      : (days <= 1 ? "Hoje" : `Últimos ${days} dias`);
    let scopeLabel = "Todos os condomínios";
    if (req.query.condoId && !Number.isNaN(Number(req.query.condoId))) {
      const cRes = await db.query("SELECT name FROM condos WHERE id = $1", [Number(req.query.condoId)]);
      scopeLabel = cRes.rows[0]?.name || `Condomínio #${req.query.condoId}`;
    }

    const appCfg = await getAppSettings(db);
    const pdfBuffer = await generateCallsPdf({
      rows,
      byHour,
      byCondo,
      peakHour,
      maxConcurrent,
      maxConcurrentAt,
      avgDuration: durationCount > 0 ? Math.round(totalDuration / durationCount) : 0,
      periodLabel,
      scopeLabel,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const filename = `relatorio_atendimentos_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("GET /api/calls/report-pdf erro:", err.message);
    res.status(500).send("Erro ao gerar relatório PDF");
  }
});

module.exports = router;
