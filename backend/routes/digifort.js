const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const {
  getDigifortConfig,
  saveDigifortConfig,
  saveDigifortMappings,
  assembleUnifiedFinalReport,
  runDigifortCheck,
} = require("../services/digifort");
const { generateDigifortCftvPdf, generateUnifiedFinalPdf } = require("../services/pdfReport");
const { checkDevice } = require("../services/monitor");
const { getAppSettings } = require("../services/appSettings");
const { sendDigifortPdfToTelegram, sendUnifiedFinalPdfToTelegram } = require("../services/telegram");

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
    dailyUnified: cfg.dailyUnified,
    dailyTime: cfg.dailyTime,
    dailyPartners: Array.isArray(cfg.dailyPartners) ? cfg.dailyPartners : [],
    lastDailyDate: cfg.lastDailyDate,
  };
}

function parseListParam(val) {
  if (Array.isArray(val)) {
    return Array.from(new Set(val.map((s) => String(s || "").trim()).filter(Boolean)));
  }
  if (typeof val === "string" && val.trim()) {
    return Array.from(new Set(val.split(",").map((s) => s.trim()).filter(Boolean)));
  }
  return [];
}

function formatDigifortScopeLabel({ partnerFilter, partnerFilters, dvrKeys }) {
  if (Array.isArray(dvrKeys) && dvrKeys.length > 0 && (!partnerFilters || partnerFilters.length === 0)) {
    return `${dvrKeys.length} DVR${dvrKeys.length !== 1 ? "s" : ""} selecionado${dvrKeys.length !== 1 ? "s" : ""}`;
  }
  if (Array.isArray(partnerFilters) && partnerFilters.length > 0) {
    if (partnerFilters.length === 1) {
      return partnerFilters[0] === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilters[0]}`;
    }
    return `${partnerFilters.length} parceiros selecionados`;
  }
  if (partnerFilter) {
    return partnerFilter === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilter}`;
  }
  return "Todos os parceiros";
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

async function handleReportPdf(req, res, source = {}) {
  try {
    const doPing = source.ping != null ? String(source.ping) !== "false" && source.ping !== false : null;
    const partnerFilter = typeof source.partner === "string" && source.partner.trim() ? source.partner.trim() : null;
    const partnerFilters = parseListParam(source.partners);
    const dvrKeys = parseListParam(source.dvrKeys);

    const reportData = await runDigifortCheck(db, {
      doPing,
      includeIgnored: false,
      partnerFilter: partnerFilters.length > 0 ? null : partnerFilter,
      partnerFilters: partnerFilters.length > 0 ? partnerFilters : null,
      dvrKeys: dvrKeys.length > 0 ? dvrKeys : null,
    });
    const appCfg = await getAppSettings(db);
    const scopeLabel = formatDigifortScopeLabel({ partnerFilter, partnerFilters, dvrKeys });

    const pdfBuffer = await generateDigifortCftvPdf({
      reportData,
      scopeLabel,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const singleName = partnerFilters.length === 1 && partnerFilters[0] !== "__none__"
      ? partnerFilters[0]
      : (partnerFilter && partnerFilter !== "__none__" ? partnerFilter : "");
    const suffix = singleName ? `_${singleName.replace(/[^a-zA-Z0-9_-]/g, "_")}` : "";
    const filename = `relatorio_cftv_digifort${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[Digifort] report-pdf erro:", err.message);
    res.status(400).json({ error: err.message || "Erro ao gerar relatório PDF de CFTV" });
  }
}

router.get("/report-pdf", authRequired("viewer"), async (req, res) => {
  await handleReportPdf(req, res, req.query || {});
});

router.post("/report-pdf", authRequired("viewer"), async (req, res) => {
  await handleReportPdf(req, res, req.body || {});
});

router.post("/final-report-pdf", authRequired("viewer"), async (req, res) => {
  try {
    const body = req.body || {};
    const partnerFilter = typeof body.partner === "string" && body.partner.trim() ? body.partner.trim() : null;
    const partnerFilters = parseListParam(body.partners);
    const condoIdList = Array.isArray(body.condoIds)
      ? body.condoIds.map((x) => Number(x)).filter((n) => Number.isInteger(n) && n > 0)
      : [];
    const condoIdSet = condoIdList.length > 0 ? new Set(condoIdList) : null;
    const liveCheck = body.liveCheck !== false;
    const includeDigifort = body.includeDigifort !== false;
    const pingDvrs = body.pingDvrs !== false;
    const showIp = Boolean(body.showIp);
    const onlyIssues = Boolean(body.onlyIssues);
    const groupByPartner = body.groupByPartner !== false;

    let condos = (await db.query("SELECT * FROM condos ORDER BY name")).rows;
    if (condoIdSet) {
      condos = condos.filter((c) => condoIdSet.has(Number(c.id)));
    } else if (partnerFilters.length > 0) {
      const pSet = new Set(partnerFilters.map((p) => p.toLowerCase()));
      const incNone = pSet.has("__none__");
      condos = condos.filter((c) => {
        const cp = String(c.partner || "").trim().toLowerCase();
        return cp ? pSet.has(cp) : incNone;
      });
    } else if (partnerFilter) {
      condos = condos.filter(
        (c) => String(c.partner || "").trim().toLowerCase() === partnerFilter.toLowerCase()
      );
    }

    const selectedCondoIds = new Set(condos.map((c) => Number(c.id)));
    let devices = (await db.query("SELECT * FROM devices ORDER BY type, name")).rows
      .filter((d) => selectedCondoIds.has(Number(d.condo_id)));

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
    if (includeDigifort) {
      try {
        digifortData = await runDigifortCheck(db, {
          doPing: pingDvrs,
          includeIgnored: false,
          partnerFilter: partnerFilters.length > 0 ? null : partnerFilter,
          partnerFilters: partnerFilters.length > 0 ? partnerFilters : null,
        });
      } catch (err) {
        digifortError = err.message || "Falha ao consultar Digifort";
      }
    }

    const unifiedData = assembleUnifiedFinalReport({
      condosData,
      digifortData,
      digifortError,
      onlyIssues,
    });

    const appCfg = await getAppSettings(db);
    let scopeLabel = "Todos os condomínios";
    if (partnerFilter) {
      scopeLabel = `Parceiro: ${partnerFilter}`;
    } else if (partnerFilters.length === 1) {
      scopeLabel = partnerFilters[0] === "__none__" ? "Próprios / Sem Parceiro" : `Parceiro: ${partnerFilters[0]}`;
    } else if (partnerFilters.length > 1) {
      scopeLabel = `${partnerFilters.length} parceiros selecionados`;
    } else if (condos.length === 1) {
      scopeLabel = condos[0].name;
    } else if (condoIdSet) {
      scopeLabel = `${condos.length} condomínios`;
    }

    const pdfBuffer = await generateUnifiedFinalPdf({
      unifiedData,
      scopeLabel,
      liveChecked: liveCheck,
      showIp,
      groupByPartner,
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64,
    });

    const suffix = partnerFilter ? `_${partnerFilter.replace(/[^a-zA-Z0-9_-]/g, "_")}` : "";
    const filename = `relatorio_final_acesso_cftv${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/pdf");
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[Digifort] final-report-pdf erro:", err.message);
    res.status(500).json({ error: err.message || "Erro ao gerar relatório final unificado" });
  }
});

router.post("/telegram-now", authRequired("admin"), async (req, res) => {
  try {
    const body = req.body || {};
    const partnerFilter = typeof body.partner === "string" && body.partner.trim()
      ? body.partner.trim()
      : null;
    const partnerFilters = parseListParam(body.partners);
    const savedCfg = await getDigifortConfig(db);
    const useUnified = body.unified != null ? Boolean(body.unified) : Boolean(savedCfg.dailyUnified);
    const sender = useUnified ? sendUnifiedFinalPdfToTelegram : sendDigifortPdfToTelegram;
    const info = await sender(
      db,
      null,
      partnerFilters.length > 0 ? null : partnerFilter,
      partnerFilters.length > 0 ? partnerFilters : null
    );
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message || "Erro ao enviar PDF no Telegram" });
  }
});

module.exports = router;
