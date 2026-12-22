const express = require("express");
const xlsx = require("xlsx");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { formatDuration } = require("../services/telegram");
const { generateEventsPdf, generateCondosStatusPdf } = require("../services/pdfReport");
const { checkDevice } = require("../services/monitor");
const { getAppSettings } = require("../services/appSettings");
const { logAudit } = require("../services/audit");

const router = express.Router();

function buildEventsFilter(query) {
  const conditions = [];
  const params = [];

  if (query.condoId && !Number.isNaN(Number(query.condoId))) {
    params.push(Number(query.condoId));
    conditions.push(`condo_id = $${params.length}`);
  }
  if (query.eventType && ["HTTP", "SIP", "VPN", "NVR", "VOIP"].includes(String(query.eventType).toUpperCase())) {
    params.push(String(query.eventType).toUpperCase());
    conditions.push(`event_type = $${params.length}`);
  }
  if (query.days && !Number.isNaN(Number(query.days))) {
    const days = Math.min(Math.max(parseInt(query.days, 10), 1), 365);
    const since = new Date();
    since.setDate(since.getDate() - days);
    params.push(since);
    conditions.push(`created_at >= $${params.length}`);
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
  return { where, params };
}

router.post("/", authRequired("admin"), async (req, res) => {
  const { condoId, condoName, deviceId, deviceName, ip, port, eventType, status, details, sipRamal, durationSeconds } = req.body;
  try {
    await db.query(
      `INSERT INTO events (condo_id, condo_name, device_id, device_name, ip, port, event_type, status, details, sip_ramal, duration_seconds)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        condoId || null,
        condoName || "",
        deviceId || null,
        deviceName || "",
        ip || "",
        port || "",
        eventType || "HTTP",
        status || null,
        details || null,
        sipRamal || null,
        durationSeconds || null,
      ]
    );
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false, error: "Erro ao registrar evento" });
  }
});

router.get("/", authRequired("viewer"), async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit) || 500, 1000);
    const offset = Math.max(parseInt(req.query.offset) || 0, 0);
    const { where, params } = buildEventsFilter(req.query);

    params.push(limit, offset);
    const result = await db.query(
      `SELECT * FROM events ${where} ORDER BY created_at DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params
    );
    res.json({ events: result.rows });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao carregar eventos" });
  }
});

router.get("/download", authRequired("viewer"), async (req, res) => {
  try {
    const { where, params } = buildEventsFilter(req.query);
    const result = await db.query(`SELECT * FROM events ${where} ORDER BY created_at DESC`, params);
    const rows = result.rows;

    const headers = ["Data/Hora", "Condomínio", "Aparelho", "IP:Porta", "Tipo", "Status", "Duração", "Ramal SIP", "Detalhes"];
    const data = rows.map((e) => [
      new Date(e.created_at).toLocaleString("pt-BR"),
      e.condo_name || "",
      e.device_name || "",
      e.event_type === "VPN" || !e.port || e.port === "0" ? e.ip : `${e.ip}:${e.port}`,
      e.event_type || "",
      e.status || "",
      formatDuration(e.duration_seconds),
      e.sip_ramal || "",
      e.details || "",
    ]);

    const wsData = [
      ["ID Pulse — Relatório de Eventos"],
      [],
      headers,
      ...data,
    ];

    const ws = xlsx.utils.aoa_to_sheet(wsData);
    ws["!merges"] = [{ s: { r: 0, c: 0 }, e: { r: 0, c: 8 } }];
    ws["!cols"] = [
      { wch: 20 }, { wch: 22 }, { wch: 22 }, { wch: 18 },
      { wch: 8 }, { wch: 14 }, { wch: 14 }, { wch: 12 }, { wch: 32 },
    ];
    ws["!rows"] = [{ hpt: 24 }, { hpt: 8 }, { hpt: 18 }];

    const wb = xlsx.utils.book_new();
    xlsx.utils.book_append_sheet(wb, ws, "Eventos");
    const excelBuffer = xlsx.write(wb, { type: "buffer", bookType: "xlsx" });

    const filename = `eventos_${new Date().toISOString().slice(0, 10)}.xlsx`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
    res.send(excelBuffer);
  } catch (err) {
    console.error(err);
    res.status(500).send("Erro ao gerar Excel");
  }
});

router.get("/report-pdf", authRequired("viewer"), async (req, res) => {
  try {
    const { where, params } = buildEventsFilter(req.query);
    const result = await db.query(`SELECT * FROM events ${where} ORDER BY created_at DESC`, params);

    const days = parseInt(req.query.days, 10) || 30;
    const periodLabel = days <= 1 ? "Últimas 24h" : `Últimos ${days} dias`;
    const typeLabel = req.query.eventType ? ` • Tipo ${String(req.query.eventType).toUpperCase()}` : "";
    let scopeLabel = "Todos os condomínios";
    if (req.query.condoId && !Number.isNaN(Number(req.query.condoId))) {
      const cRes = await db.query("SELECT name FROM condos WHERE id = $1", [Number(req.query.condoId)]);
      scopeLabel = cRes.rows[0]?.name || `Condomínio #${req.query.condoId}`;
    }

    const appCfg = await getAppSettings(db);
    const pdfBuffer = await generateEventsPdf({
      rows: result.rows,
      periodLabel: `${periodLabel}${typeLabel}`,
      scopeLabel,
      days,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const filename = `relatorio_ocorrencias_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("GET /api/events/report-pdf erro:", err.message);
    res.status(500).send("Erro ao gerar relatório PDF");
  }
});

async function collectCondosStatusData(query) {
  const partnerFilter = typeof query.partner === "string" ? query.partner.trim() : "";
  const condoIdFilter = query.condoId && !Number.isNaN(Number(query.condoId)) ? Number(query.condoId) : null;
  const condoIdsFilter = typeof query.condoIds === "string" && query.condoIds.trim()
    ? new Set(
        query.condoIds
          .split(",")
          .map((s) => Number(s.trim()))
          .filter((n) => Number.isInteger(n) && n > 0)
      )
    : null;
  const liveCheck = query.liveCheck !== "false";

  const condosRes = await db.query("SELECT * FROM condos ORDER BY name");
  let condos = condosRes.rows;

  if (condoIdsFilter && condoIdsFilter.size > 0) {
    condos = condos.filter((c) => condoIdsFilter.has(c.id));
  } else if (condoIdFilter) {
    condos = condos.filter((c) => c.id === condoIdFilter);
  } else if (partnerFilter) {
    const pLower = partnerFilter.toLowerCase();
    condos = condos.filter((c) => (c.partner || "").trim().toLowerCase() === pLower);
  }

  const condoIds = new Set(condos.map((c) => c.id));
  const devicesRes = await db.query("SELECT * FROM devices ORDER BY type, name");
  let devices = devicesRes.rows.filter((d) => condoIds.has(d.condo_id));

  // Executa teste ao vivo em todos os aparelhos (VPN, Faciais, Controladoras e NVRs/DVRs) antes de gerar o relatório
  if (liveCheck && devices.length > 0) {
    const condoNameById = new Map(condos.map((c) => [c.id, c.name]));
    const updated = [];
    let idx = 0;
    const concurrency = 12;
    const workers = Array.from({ length: Math.min(concurrency, devices.length) }, async () => {
      while (idx < devices.length) {
        const cur = idx++;
        const dev = { ...devices[cur], condo_name: condoNameById.get(devices[cur].condo_id) || "" };
        try {
          const fresh = await checkDevice(db, dev);
          updated[cur] = fresh || dev;
        } catch {
          updated[cur] = dev;
        }
      }
    });
    await Promise.all(workers);
    devices = updated;
  }

  const orderWeight = { vpn: 0, voip: 1, nvr: 2, facial: 3, centralizadora: 4 };
  const condosData = condos.map((c) => ({
    id: c.id,
    name: c.name,
    city: c.city || "",
    partner: c.partner || "",
    devices: devices
      .filter((d) => d.condo_id === c.id)
      .sort((a, b) => (orderWeight[a.type] ?? 9) - (orderWeight[b.type] ?? 9))
      .map(({ senha: _ignored, ...safe }) => safe),
  }));

  let scopeLabel = "Todos os condomínios";
  if (condoIdsFilter && condoIdsFilter.size > 0) {
    scopeLabel = partnerFilter
      ? `Parceiro: ${partnerFilter} (${condos.length} condomínio${condos.length !== 1 ? "s" : ""})`
      : condos.length === 1
        ? condos[0].name
        : `${condos.length} condomínios selecionados`;
  } else if (condoIdFilter && condos[0]) {
    scopeLabel = condos[0].name;
  } else if (partnerFilter) {
    scopeLabel = `Parceiro: ${partnerFilter}`;
  }

  return { condosData, scopeLabel, liveCheck };
}

router.get("/status-summary", authRequired("viewer"), async (req, res) => {
  try {
    const { condosData, scopeLabel, liveCheck } = await collectCondosStatusData(req.query);
    res.json({ scopeLabel, liveCheck, generatedAt: new Date().toISOString(), condos: condosData });
  } catch (err) {
    console.error("GET /api/events/status-summary erro:", err.message);
    res.status(500).json({ error: "Erro ao gerar resumo de equipamentos" });
  }
});

router.get("/status-report-pdf", authRequired("viewer"), async (req, res) => {
  try {
    const { condosData, scopeLabel, liveCheck } = await collectCondosStatusData(req.query);
    const appCfg = await getAppSettings(db);
    const pdfBuffer = await generateCondosStatusPdf({
      condosData,
      scopeLabel,
      liveChecked: liveCheck,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const filename = `relatorio_equipamentos_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("GET /api/events/status-report-pdf erro:", err.message);
    res.status(500).send("Erro ao gerar relatório de equipamentos");
  }
});

router.delete("/", authRequired("admin"), async (req, res) => {
  try {
    await db.query("DELETE FROM events");
    await logAudit(req, "LIMPAR_LOGS", "Histórico de Eventos");
    res.json({ ok: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ ok: false });
  }
});

module.exports = router;
