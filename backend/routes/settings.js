const express = require("express");
const fs = require("fs");
const db = require("../db");
const initDatabase = require("../init-db");
const { authRequired } = require("../middleware/auth");
const {
  getTelegramConfig,
  toPublicTelegramConfig,
  upsertSetting,
  parseChatIds,
  sendTelegramRaw,
  sendDatabaseBackupToTelegram,
  sendExecutivePdfToTelegram,
  sendStatusReportPdfToTelegram,
  sendVoipReportPdfToTelegram,
} = require("../services/telegram");
const { getAppSettings, saveAppSettings } = require("../services/appSettings");
const { checkGlobalVoipServer } = require("../workers/monitorWorker");
const { logAudit } = require("../services/audit");
const { encryptSecret, decryptBuffer, migrateSecrets } = require("../services/secrets");
const { featureRequired } = require("../services/license");
const { safeErrorMessage } = require("../services/security");
const { listLocalBackups, runLocalBackup } = require("../services/localBackup");

const router = express.Router();

let onTimersChanged = null;
function setTimersReloadHook(fn) {
  onTimersChanged = fn;
}

router.get("/general", authRequired("admin"), async (_req, res) => {
  try {
    const general = await getAppSettings(db);
    const tg = await getTelegramConfig(db);
    res.json({
      general,
      telegram: toPublicTelegramConfig(tg, db.driver === "sqlite"),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao carregar configurações" });
  }
});

router.put("/general", express.json({ limit: "3mb" }), authRequired("admin"), async (req, res) => {
  try {
    const saved = await saveAppSettings(db, req.body || {});
    if (typeof onTimersChanged === "function") {
      onTimersChanged(saved);
    }
    checkGlobalVoipServer(db).catch(() => {});
    await logAudit(req, "ALTERAR_CONFIGURACOES", "Monitoramento / Marca", `Polling ${saved.pollingIntervalSec}s • Ligações ${saved.callPollingSec}s`);
    res.json({ success: true, general: saved });
  } catch (err) {
    if (err.statusCode === 400) {
      return res.status(400).json({ error: err.message });
    }
    console.error(err);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao salvar configurações gerais") });
  }
});

router.post("/voip/check", authRequired("viewer"), async (_req, res) => {
  try {
    const voipStatus = await checkGlobalVoipServer(db, { manual: true });
    res.json({ success: true, voipStatus });
  } catch (err) {
    console.error("POST /api/settings/voip/check erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao testar Servidor VoIP") });
  }
});

router.get("/telegram", authRequired("admin"), async (_req, res) => {
  try {
    const cfg = await getTelegramConfig(db);
    res.json(toPublicTelegramConfig(cfg, db.driver === "sqlite"));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao carregar configurações do Telegram" });
  }
});

router.put("/telegram", authRequired("admin"), featureRequired("telegram"), async (req, res) => {
  const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
  const enabled = Boolean(req.body.enabled);
  const botToken = typeof req.body.botToken === "string" ? req.body.botToken.trim() : "";
  const chatId = typeof req.body.chatId === "string" ? req.body.chatId.trim() : "";
  // Categorias globais (mantém compatibilidade com o antigo vpnOnly)
  const notifyInfra = req.body.notifyInfra !== false;
  const notifyDevices = req.body.notifyDevices !== undefined
    ? Boolean(req.body.notifyDevices)
    : req.body.vpnOnly === false;
  const notifyFlapping = req.body.notifyFlapping !== false;
  const notifyMassOutage = req.body.notifyMassOutage !== false;
  const notifyVoipAccounts = req.body.notifyVoipAccounts !== false;
  const notifyVoipMissed = Boolean(req.body.notifyVoipMissed);
  // Backup do banco é opt-in: só envia se o admin marcar explicitamente.
  const dailyBackup = req.body.dailyBackup === true;
  const weeklyPdf = req.body.weeklyPdf !== false;
  const dailyStatusPdf = Boolean(req.body.dailyStatusPdf);
  const rawTime = typeof req.body.dailyStatusTime === "string" ? req.body.dailyStatusTime.trim() : "07:30";
  const dailyStatusTime = timeRegex.test(rawTime) ? rawTime : "07:30";
  const dailyVoipPdf = Boolean(req.body.dailyVoipPdf);
  const rawVoipTime = typeof req.body.dailyVoipTime === "string" ? req.body.dailyVoipTime.trim() : "08:00";
  const dailyVoipTime = timeRegex.test(rawVoipTime) ? rawVoipTime : "08:00";

  try {
    await upsertSetting(db, "telegram_enabled", enabled ? "true" : "false");
    if (botToken) {
      await upsertSetting(db, "telegram_bot_token", encryptSecret(botToken));
    }
    await upsertSetting(db, "telegram_chat_id", chatId);
    await upsertSetting(db, "telegram_notify_infra", notifyInfra ? "true" : "false");
    await upsertSetting(db, "telegram_notify_devices", notifyDevices ? "true" : "false");
    await upsertSetting(db, "telegram_notify_flapping", notifyFlapping ? "true" : "false");
    await upsertSetting(db, "telegram_notify_mass_outage", notifyMassOutage ? "true" : "false");
    await upsertSetting(db, "telegram_notify_voip_accounts", notifyVoipAccounts ? "true" : "false");
    await upsertSetting(db, "telegram_notify_voip_missed", notifyVoipMissed ? "true" : "false");
    await upsertSetting(db, "telegram_vpn_only", notifyDevices ? "false" : "true");
    await upsertSetting(db, "telegram_daily_backup", dailyBackup ? "true" : "false");
    await upsertSetting(db, "telegram_weekly_pdf", weeklyPdf ? "true" : "false");
    await upsertSetting(db, "telegram_daily_status_pdf", dailyStatusPdf ? "true" : "false");
    await upsertSetting(db, "telegram_daily_status_time", dailyStatusTime);
    await upsertSetting(db, "telegram_daily_voip_pdf", dailyVoipPdf ? "true" : "false");
    await upsertSetting(db, "telegram_daily_voip_time", dailyVoipTime);

    const updated = await getTelegramConfig(db);
    await logAudit(req, "ALTERAR_TELEGRAM", "Telegram & Backup", `Ativo: ${updated.enabled ? "Sim" : "Não"}`);
    res.json({
      success: true,
      config: toPublicTelegramConfig(updated, db.driver === "sqlite"),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao salvar configurações do Telegram" });
  }
});

router.post("/telegram/test", authRequired("admin"), featureRequired("telegram"), async (req, res) => {
  try {
    const saved = await getTelegramConfig(db);
    const appCfg = await getAppSettings(db).catch(() => ({ companyName: "ID Pulse" }));
    const botToken = (typeof req.body.botToken === "string" && req.body.botToken.trim()) || saved.botToken;
    const rawChat = (typeof req.body.chatId === "string" && req.body.chatId.trim()) || saved.chatId;
    const chatIds = parseChatIds(rawChat);

    if (!botToken || chatIds.length === 0) {
      return res.status(400).json({ error: "Informe o Bot Token e o Chat ID antes de testar." });
    }

    for (const cid of chatIds) {
      await sendTelegramRaw(
        botToken,
        cid,
        `✅ <b>${appCfg.companyName || "ID Pulse"} — Teste OK!</b>\nAlertas e comandos (/status, /offline, /vpns, /voip, /equipamentos, /final, /backup) prontos para uso.\n🕒 ${new Date().toLocaleString("pt-BR")}`
      );
    }
    res.json({ success: true });
  } catch (err) {
    const desc = err.response?.data?.description || err.message;
    res.status(400).json({ error: `Falha ao enviar para o Telegram: ${desc}` });
  }
});

router.post("/telegram/backup-now", authRequired("admin"), featureRequired("telegram"), async (_req, res) => {
  try {
    const info = await sendDatabaseBackupToTelegram(db);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/telegram/pdf-now", authRequired("admin"), featureRequired("telegram"), async (_req, res) => {
  try {
    const info = await sendExecutivePdfToTelegram(db, 7);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/telegram/status-pdf-now", authRequired("admin"), featureRequired("telegram"), async (_req, res) => {
  try {
    const info = await sendStatusReportPdfToTelegram(db);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/telegram/voip-pdf-now", authRequired("admin"), featureRequired("telegram"), async (req, res) => {
  try {
    const days = Math.min(90, Math.max(1, Number(req.body?.days) || 1));
    const info = await sendVoipReportPdfToTelegram(db, days);
    res.json({ success: true, ...info });
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get("/backup-download", authRequired("admin"), async (_req, res) => {
  try {
    if (db.driver !== "sqlite" || !db.dbPath) {
      return res.status(400).json({ error: "Download direto disponível apenas no modo SQLite." });
    }
    if (typeof db.flush === "function") db.flush();
    if (!fs.existsSync(db.dbPath)) {
      return res.status(404).json({ error: "Arquivo de banco de dados não encontrado." });
    }
    const filename = `idpulse_backup_${new Date().toISOString().slice(0, 10)}.db`;
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.setHeader("Content-Type", "application/octet-stream");
    res.sendFile(db.dbPath);
  } catch (err) {
    console.error("GET /api/settings/backup-download erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao baixar backup") });
  }
});

router.post("/backup-restore", express.json({ limit: "30mb" }), authRequired("admin"), async (req, res) => {
  try {
    if (db.driver !== "sqlite" || !db.dbPath || typeof db.reloadFromDisk !== "function") {
      return res.status(400).json({ error: "Restauração direta disponível apenas no modo SQLite." });
    }
    const rawBase64 = typeof req.body?.dataBase64 === "string" ? req.body.dataBase64 : "";
    if (!rawBase64) {
      return res.status(400).json({ error: "Nenhum arquivo de backup enviado." });
    }

    const clean = rawBase64.replace(/^data:[^;]+;base64,/, "");
    const rawBuf = Buffer.from(clean, "base64");

    // Aceita backups novos (.db.enc) e legados (.db em texto puro).
    let buf;
    let wasEncrypted = false;
    try {
      const decrypted = decryptBuffer(rawBuf);
      buf = decrypted.data;
      wasEncrypted = decrypted.encrypted;
    } catch (decErr) {
      return res.status(400).json({ error: decErr.message });
    }

    // Valida assinatura mágica oficial de arquivo SQLite 3
    if (buf.length < 100 || buf.subarray(0, 16).toString("utf-8") !== "SQLite format 3\0") {
      return res.status(400).json({ error: "Arquivo inválido. Selecione um backup .db ou .db.enc válido do ID Pulse." });
    }

    if (typeof db.flush === "function") db.flush();
    if (fs.existsSync(db.dbPath)) {
      const safetyPath = `${db.dbPath}.antes-restore-${Date.now()}`;
      fs.copyFileSync(db.dbPath, safetyPath);
    }

    const tmpPath = `${db.dbPath}.restore.tmp`;
    fs.writeFileSync(tmpPath, buf);
    fs.renameSync(tmpPath, db.dbPath);

    await db.reloadFromDisk();
    await initDatabase();
    // Backups antigos podem ter credenciais em texto puro; normaliza já na restauração.
    await migrateSecrets(db);
    await logAudit(
      req,
      "RESTAURAR_BACKUP",
      "idpulse.db",
      `${Math.round(buf.length / 1024)} KB${wasEncrypted ? " • criptografado" : ""}`
    );

    res.json({ success: true, message: "Backup restaurado com sucesso! Recarregando painel..." });
  } catch (err) {
    console.error("Erro ao restaurar backup:", err);
    res.status(500).json({ error: safeErrorMessage(err, "Falha ao restaurar backup") });
  }
});

router.get("/local-backups", authRequired("admin"), (_req, res) => {
  try {
    res.json({
      enabled: process.env.LOCAL_BACKUP_ENABLED !== "false",
      backups: listLocalBackups(db),
    });
  } catch (err) {
    console.error("GET /api/settings/local-backups erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao listar backups locais") });
  }
});

router.post("/local-backups/run", authRequired("admin"), async (req, res) => {
  try {
    const result = await runLocalBackup(db, { force: true });
    if (result.created) {
      await logAudit(req, "BACKUP_LOCAL_MANUAL", result.filename, `${result.sizeKb} KB • criptografado`);
    }
    res.json({ success: Boolean(result.created), ...result });
  } catch (err) {
    console.error("POST /api/settings/local-backups/run erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao gerar backup local") });
  }
});

module.exports = router;
module.exports.setTimersReloadHook = setTimersReloadHook;
