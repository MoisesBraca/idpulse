const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const {
  getDigifortConfig,
  saveDigifortConfig,
  saveDigifortMappings,
  runDigifortCheck,
} = require("../services/digifort");
const { generateDigifortCftvPdf } = require("../services/pdfReport");
const { getAppSettings } = require("../services/appSettings");
const { sendDigifortPdfToTelegram } = require("../services/telegram");

const router = express.Router();

function publicDigifortConfig(cfg) {
  return {
    enabled: cfg.enabled,
    host: cfg.host,
    port: cfg.port,
    user: cfg.user,
    hasPass: Boolean(cfg.pass),
    pingDvrs: cfg.pingDvrs,
    dailyPdf: cfg.dailyPdf,
    dailyTime: cfg.dailyTime,
    lastDailyDate: cfg.lastDailyDate,
  };
}

router.get("/config", authRequired("admin"), async (_req, res) => {
  try {
    const cfg = await getDigifortConfig(db);
    res.json({ config: publicDigifortConfig(cfg) });
  } catch (err) {
    console.error("GET /api/digifort/config erro:", err.message);
    res.status(500).json({ error: "Erro ao carregar configuração do Digifort" });
  }
});

router.put("/config", authRequired("admin"), async (req, res) => {
  try {
    const saved = await saveDigifortConfig(db, req.body || {});
    await logAudit(
      req,
      "ALTERAR_DIGIFORT",
      saved.host ? `${saved.host}:${saved.port}` : "Digifort",
      `Ativo: ${saved.enabled ? "Sim" : "Não"} • PDF diário: ${saved.dailyPdf ? saved.dailyTime : "Não"}`
    );
    res.json({ success: true, config: publicDigifortConfig(saved) });
  } catch (err) {
    console.error("PUT /api/digifort/config erro:", err.message);
    res.status(500).json({ error: "Erro ao salvar configuração do Digifort" });
  }
});

router.post("/test", authRequired("admin"), async (req, res) => {
  try {
    const body = req.body || {};
    const overrideConfig = {};
    if (typeof body.host === "string" && body.host.trim()) overrideConfig.host = body.host.trim();
    if (body.port != null) overrideConfig.port = Number(body.port) || 8601;
    if (typeof body.user === "string") overrideConfig.user = body.user.trim();
    if (typeof body.pass === "string" && body.pass !== "") overrideConfig.pass = body.pass;

    const result = await runDigifortCheck(db, {
      doPing: false,
      includeIgnored: true,
      overrideConfig: Object.keys(overrideConfig).length > 0 ? overrideConfig : null,
    });
    res.json({
      success: true,
      host: result.host,
      port: result.port,
      summary: result.summary,
    });
  } catch (err) {
    res.status(400).json({ error: err.message || "Falha ao conectar no Digifort" });
  }
});

router.get("/scan", authRequired("viewer"), async (req, res) => {
  try {
    const doPing = req.query.ping !== "false";
    const includeIgnored = req.query.includeIgnored === "true";
    const partnerFilter = typeof req.query.partner === "string" ? req.query.partner.trim() : null;

    const result = await runDigifortCheck(db, {
      doPing,
      includeIgnored,
      partnerFilter,
    });
    res.json(result);
  } catch (err) {
    console.error("GET /api/digifort/scan erro:", err.message);
    res.status(400).json({ error: err.message || "Erro ao consultar Digifort" });
  }
});

router.put("/mappings", authRequired("admin"), async (req, res) => {
  try {
    const items = Array.isArray(req.body?.mappings) ? req.body.mappings : [];
    if (items.length === 0) {
      return res.status(400).json({ error: "Nenhum vínculo enviado." });
    }
    const saved = await saveDigifortMappings(db, items);
    await logAudit(req, "MAPEAMENTO_DIGIFORT", "DVRs Digifort", `${saved.length} vínculo(s) atualizado(s)`);
    res.json({ success: true, count: saved.length, mappings: saved });
  } catch (err) {
    console.error("PUT /api/digifort/mappings erro:", err.message);
    res.status(500).json({ error: "Erro ao salvar vínculos dos DVRs" });
  }
});

router.get("/report-pdf", authRequired("viewer"), async (req, res) => {
  try {
    const doPing = req.query.ping != null ? req.query.ping !== "false" : null;
    const partnerFilter = typeof req.query.partner === "string" ? req.query.partner.trim() : null;

    const reportData = await runDigifortCheck(db, {
      doPing,
      includeIgnored: false,
      partnerFilter,
    });
    const appCfg = await getAppSettings(db);
    const scopeLabel = partnerFilter
      ? (partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilter}`)
      : "Todos os parceiros (separados por seção)";

    const pdfBuffer = await generateDigifortCftvPdf({
      reportData,
      scopeLabel,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const suffix = partnerFilter && partnerFilter !== "__none__"
      ? `_${partnerFilter.replace(/[^a-zA-Z0-9_-]/g, "_")}`
      : "";
    const filename = `relatorio_cftv_digifort${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("GET /api/digifort/report-pdf erro:", err.message);
    res.status(400).json({ error: err.message || "Erro ao gerar relatório PDF de CFTV" });
  }
});

router.post("/telegram-now", authRequired("admin"), async (req, res) => {
  try {
    const partnerFilter = typeof req.body?.partner === "string" && req.body.partner.trim()
      ? req.body.partner.trim()
      : null;
    const info = await sendDigifortPdfToTelegram(db, null, partnerFilter);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message || "Erro ao enviar PDF de CFTV no Telegram" });
  }
});

module.exports = router;
