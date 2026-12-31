const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const {
  getLicenseState,
  isLicenseActive,
  activateLicenseKey,
  syncLicenseWithServer,
} = require("../services/license");
const { reconnectCloudRelay, getCloudRelayStatus } = require("../services/cloudRelay");
const { safeErrorMessage } = require("../services/security");

const router = express.Router();

// Status público da licença (usado na tela de login / bloqueio / boot do app)
router.get("/status", (_req, res) => {
  res.json({ license: getLicenseState() });
});

// Ativação de chave:
// - Se a licença já está ativa, exige admin autenticado para trocar de chave;
// - Se a licença está bloqueada/não ativada, permite ativar direto na tela de bloqueio.
router.post("/activate", async (req, res, next) => {
  if (isLicenseActive()) {
    return authRequired("admin")(req, res, next);
  }
  return next();
}, async (req, res) => {
  const licenseKey = typeof req.body?.licenseKey === "string" ? req.body.licenseKey.trim() : "";
  const serverUrl = typeof req.body?.serverUrl === "string" ? req.body.serverUrl.trim() : "";
  if (!licenseKey) {
    return res.status(400).json({ error: "Informe a chave de licença." });
  }
  try {
    const state = await activateLicenseKey(db, licenseKey, serverUrl || undefined);
    if (!state.active) {
      return res.status(402).json({
        success: false,
        error: state.message || "Licença não está ativa.",
        license: state,
      });
    }
    reconnectCloudRelay();
    res.json({ success: true, license: state });
  } catch (err) {
    res.status(400).json({ error: safeErrorMessage(err, "Falha ao ativar licença.") });
  }
});

// Revalidação manual imediata (sem esperar os 15 min)
router.post("/refresh", async (_req, res) => {
  try {
    const state = await syncLicenseWithServer(db);
    if (state.active && !getCloudRelayStatus().connected) {
      reconnectCloudRelay();
    }
    res.json({ success: true, license: state });
  } catch (err) {
    res.status(400).json({ error: safeErrorMessage(err, "Erro ao sincronizar licença.") });
  }
});

module.exports = router;
