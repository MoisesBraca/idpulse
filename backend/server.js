const express = require("express");
const cors = require("cors");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const crypto = require("crypto");
const path = require("path");

require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const db = require("./db");
const initDatabase = require("./init-db");
const authRoutes = require("./routes/auth");
const userRoutes = require("./routes/users");
const condoRoutes = require("./routes/condos");
const deviceRoutes = require("./routes/devices");
const eventRoutes = require("./routes/events");
const settingsRoutes = require("./routes/settings");
const callRoutes = require("./routes/calls");
const auditRoutes = require("./routes/audit");
const agentRoutes = require("./routes/agents");
const partnerRoutes = require("./routes/partners");
const handoverRoutes = require("./routes/handovers");
const rtspRoutes = require("./routes/rtsp");
const digifortRoutes = require("./routes/digifort");
const licenseRoutes = require("./routes/license");
const voipRoutes = require("./routes/voip");
const { voipEngine } = require("./services/voipEngine");
const { authRequired } = require("./middleware/auth");
const {
  syncLicenseWithServer,
  getLicenseState,
  licenseGuardMiddleware,
  featureRequired,
  isLicenseActive,
  hasFeature,
  onLicenseChange,
} = require("./services/license");
const { stopRtspBridge } = require("./services/rtspBridge");
const { closeVoipSocket } = require("./services/monitor");
const { runMonitoringWorker, getGlobalVoipStatus } = require("./workers/monitorWorker");
const { runCallWorker, getActiveCallDeviceIds, flushActiveCalls } = require("./workers/callWorker");
const { startTelegramBot, stopTelegramBot } = require("./workers/telegramBot");
const { checkDailyTelegramBackup, checkWeeklyPdfReport, checkDailyStatusPdfReport, checkDailyDigifortPdfReport, checkDailyVoipPdfReport } = require("./services/telegram");
const { getAppSettings } = require("./services/appSettings");
const { runLogPruning } = require("./workers/logPruner");
const { migrateSecrets } = require("./services/secrets");
const { isOriginAllowed } = require("./services/security");
const { runLocalBackup } = require("./services/localBackup");
const { startCloudRelay, stopCloudRelay } = require("./services/cloudRelay");

const DEVICE_PUBLIC_COLUMNS =
  "id, condo_id, name, type, ip, port, login, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, suppress_condo_alerts, status, latency, sip_registered, sip_status, offline_since, last_checked, created_at";

function createApp() {
  const app = express();

  if (!process.env.JWT_SECRET) {
    console.error("JWT_SECRET não definido. Recomendado: " + crypto.randomBytes(32).toString("hex"));
    process.exitCode = 1;
    throw new Error("JWT_SECRET é obrigatório");
  }

  if (process.env.TRUST_PROXY === "true") {
    app.set("trust proxy", 1);
  }

  // Permissions-Policy, HSTS (quando HTTPS/proxy TLS) e redirecionamento opcional FORCE_HTTPS=true
  const LOOPBACK_IPS = new Set(["127.0.0.1", "::1", "::ffff:127.0.0.1"]);
  app.use((req, res, next) => {
    res.setHeader(
      "Permissions-Policy",
      "geolocation=(), payment=(), usb=(), camera=(self), microphone=(self)"
    );
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "")
      .split(",")[0]
      .trim()
      .toLowerCase();
    const isHttps = req.secure || forwardedProto === "https";
    if (isHttps) {
      res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    }
    if (process.env.FORCE_HTTPS === "true" && !isHttps) {
      const remoteIp = String(req.socket?.remoteAddress || req.ip || "");
      if (!LOOPBACK_IPS.has(remoteIp)) {
        if (req.method === "GET" || req.method === "HEAD") {
          const host = req.headers.host || "";
          return res.redirect(301, `https://${host}${req.originalUrl}`);
        }
        return res.status(426).json({ error: "HTTPS é obrigatório para esta operação." });
      }
    }
    next();
  });

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        // O frontend usa muitos estilos inline; fontes vêm do Google Fonts (App.css).
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "blob:"],
        mediaSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'", "ws:", "wss:"],
        workerSrc: ["'self'", "blob:"],
        objectSrc: ["'none'"],
        frameAncestors: ["'self'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        // O app pode rodar em HTTP na LAN; não force upgrade dos assets para HTTPS.
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }));
  app.use(cors((req, cb) => {
    const origin = req.headers.origin;
    cb(null, { origin: isOriginAllowed(origin, req) });
  }));
  app.use(express.json({ limit: "512kb" }));

  const globalLimiter = rateLimit({
    windowMs: 60 * 1000,
    max: 600,
    skip: (req) => req.path.startsWith("/rtsp") || req.path.startsWith("/calls/stats") || req.path.startsWith("/calls/live-check"),
    message: { error: "Muitas requisições. Tente novamente em 1 minuto." },
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use("/api", globalLimiter);

  const authLimiter = rateLimit({
    windowMs: 15 * 60 * 1000,
    max: 20,
    message: { error: "Muitas tentativas de login. Tente novamente em 15 minutos." },
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use("/api/login", authLimiter);
  app.use("/api/me/password", authLimiter);

  const licenseLimiter = rateLimit({
    windowMs: 5 * 60 * 1000,
    max: 10,
    message: { error: "Muitas requisições de licença. Tente novamente em alguns minutos." },
    standardHeaders: true,
    legacyHeaders: false,
  });
  app.use("/api/license/refresh", licenseLimiter);
  app.use("/api/license/activate", licenseLimiter);

  const frontendDist = process.env.FRONTEND_DIST_PATH || path.join(__dirname, "../frontend/dist");
  app.use(express.static(frontendDist));

  app.use("/api/license", licenseRoutes);
  app.use("/api", authRoutes);
  app.use("/api/users", licenseGuardMiddleware, userRoutes);
  app.use("/api/condos", licenseGuardMiddleware, condoRoutes);
  app.use("/api/devices", licenseGuardMiddleware, deviceRoutes);
  app.use("/api/events", licenseGuardMiddleware, eventRoutes);
  app.use("/api/settings", licenseGuardMiddleware, settingsRoutes);
  app.use("/api/calls", licenseGuardMiddleware, featureRequired("sip_calls"), callRoutes);
  app.use("/api/audit", licenseGuardMiddleware, auditRoutes);
  app.use("/api/agents", licenseGuardMiddleware, featureRequired("agents"), agentRoutes);
  app.use("/api/partners", licenseGuardMiddleware, featureRequired("partner_reports"), partnerRoutes);
  app.use("/api/handovers", licenseGuardMiddleware, featureRequired("handover"), handoverRoutes);
  app.use("/api/rtsp", licenseGuardMiddleware, featureRequired("rtsp_popup"), rtspRoutes);
  app.use("/api/digifort", licenseGuardMiddleware, featureRequired("digifort"), digifortRoutes);
  app.use("/api/voip", licenseGuardMiddleware, featureRequired("voip_center"), voipRoutes);

  app.get("/api/data", authRequired("viewer"), licenseGuardMiddleware, async (req, res) => {
    try {
      const condos = await db.query("SELECT * FROM condos ORDER BY created_at");
      const devicesRes = await db.query(`SELECT ${DEVICE_PUBLIC_COLUMNS} FROM devices ORDER BY created_at`);
      const agentsRes = await db.query("SELECT * FROM agents ORDER BY created_at");
      const partnersRes = await db.query("SELECT * FROM partners ORDER BY name");
      const activeIds = getActiveCallDeviceIds();

      // Conta quedas nas últimas 2h por dispositivo para o detector de instabilidade crônica (flapping)
      const since2h = new Date(Date.now() - 2 * 60 * 60 * 1000);
      const dropsRes = await db.query(
        `SELECT device_id, COUNT(*) AS cnt FROM events
         WHERE created_at >= $1 AND status IN ('OFFLINE', 'VPN OFF', 'SIP OFF')
         GROUP BY device_id`,
        [since2h]
      );
      const dropsByDev = new Map(dropsRes.rows.map((r) => [r.device_id, Number(r.cnt) || 0]));

      const devices = devicesRes.rows.map((d) => ({
        ...d,
        in_call: activeIds.has(d.id),
        recent_drops_2h: dropsByDev.get(d.id) || 0,
      }));
      const appCfg = await getAppSettings(db);
      res.json({
        condos: condos.rows,
        devices,
        agents: agentsRes.rows,
        partners: partnersRes.rows,
        voipStatus: getGlobalVoipStatus(),
        license: getLicenseState(),
        settings: {
          concurrentAlertThreshold: appCfg.concurrentAlertThreshold,
          highLatencyMs: appCfg.highLatencyMs,
          companyName: appCfg.companyName,
        },
      });
    } catch (err) {
      console.error("GET /api/data erro:", err.message);
      res.status(500).json({ error: "Erro ao carregar dados" });
    }
  });

  app.get("/api/health", async (_req, res) => {
    try {
      await db.query("SELECT 1");
      res.json({ ok: true, driver: db.driver, ts: new Date() });
    } catch (err) {
      console.error("[Health] Erro no banco:", err.message);
      res.status(503).json({ ok: false, error: "Banco de dados indisponível", ts: new Date() });
    }
  });

  // Rotas /api desconhecidas devem responder JSON 404 (e não o index.html do SPA).
  app.use("/api", (_req, res) => {
    res.status(404).json({ error: "Rota de API não encontrada" });
  });

  const mobileDist = process.env.MOBILE_DIST_PATH || path.join(__dirname, "../mobile/dist");
  app.use("/mobile", express.static(mobileDist));
  app.get(["/mobile", "/mobile/*"], (_req, res, next) => {
    res.sendFile(path.join(mobileDist, "index.html"), (err) => {
      if (err) next();
    });
  });

  app.get("*", (req, res) => {
    res.sendFile(path.join(frontendDist, "index.html"), (err) => {
      if (err) {
        res.status(200).send("Backend rodando. Frontend ainda não compilado.");
      }
    });
  });

  return app;
}

let serverInstance = null;
let monitorTimer = null;
let callTimer = null;
let prunerTimer = null;
let backupTimer = null;
let localBackupTimer = null;
let licenseTimer = null;
let unsubLicenseChange = null;
let stoppingPromise = null;

/**
 * Ao reiniciar o processo, chamadas que ficaram abertas no banco (ended_at NULL)
 * não estão mais ativas em memória. Encerra para não aparecerem como "Em andamento".
 */
async function closeStaleCalls(db) {
  try {
    const res = await db.query("SELECT id, started_at FROM calls WHERE ended_at IS NULL");
    if (res.rows.length === 0) return;
    const now = new Date();
    for (const row of res.rows) {
      const startMs = new Date(row.started_at).getTime();
      const duration = Number.isNaN(startMs)
        ? null
        : Math.max(1, Math.round((now.getTime() - startMs) / 1000));
      await db.query("UPDATE calls SET ended_at = $1, duration_seconds = $2 WHERE id = $3", [
        now,
        duration,
        row.id,
      ]);
    }
    console.log(`[Startup] ${res.rows.length} chamada(s) em aberto encerrada(s) por reinício do servidor.`);
  } catch (err) {
    console.error("[Startup] Falha ao encerrar chamadas antigas:", err.message);
  }
}

async function startServer(customPort) {
  stoppingPromise = null;
  const PORT = customPort || process.env.PORT || 3001;
  const HOST = process.env.HOST || "0.0.0.0";
  const maxAttempts = 5;
  let attempt = 1;
  let dbReady = false;

  while (attempt <= maxAttempts && !dbReady) {
    try {
      console.log(`Conectando ao banco (Tentativa ${attempt}/${maxAttempts})...`);
      await db.query("SELECT NOW()");
      dbReady = true;
      console.log("Conexão com o banco estabelecida!");
    } catch (err) {
      console.error(`Erro na tentativa ${attempt}:`, err.message);
      attempt++;
      if (attempt <= maxAttempts) {
        await new Promise((resolve) => setTimeout(resolve, 5000));
      }
    }
  }

  if (!dbReady) {
    throw new Error("Falha crítica: não foi possível conectar ao banco.");
  }

  await initDatabase();
  await migrateSecrets(db);
  await closeStaleCalls(db);
  await syncLicenseWithServer(db).catch((err) => console.warn("[License] Aviso inicial:", err.message));
  const licenseSyncMs = Math.max(15, Number(process.env.LICENSE_SYNC_INTERVAL_SEC) || 30) * 1000;
  licenseTimer = setInterval(() => {
    syncLicenseWithServer(db).catch((err) => console.warn("[License] Aviso sync:", err.message));
  }, licenseSyncMs);

  const app = createApp();

  await new Promise((resolve, reject) => {
    serverInstance = app.listen(PORT, HOST, () => {
      const displayHost = HOST === "0.0.0.0" ? "localhost" : HOST;
      console.log(`\nID Pulse Monitor v2 — Online em http://${displayHost}:${PORT} (${HOST})`);
      resolve();
    });
    serverInstance.on("error", reject);
  });

  if (typeof rtspRoutes.attachRtspWebSocketProxy === "function") {
    rtspRoutes.attachRtspWebSocketProxy(serverInstance);
  }
  if (typeof voipRoutes.attachVoipWebSocket === "function") {
    voipRoutes.attachVoipWebSocket(serverInstance);
  }
  voipEngine.init(db).catch((err) => console.warn("[VoIP] Aviso inicial:", err.message));
  if (unsubLicenseChange) unsubLicenseChange();
  unsubLicenseChange = onLicenseChange(({ prev, next }) => {
    const prevVoip = Boolean(prev?.active && prev?.features?.voip_center !== false);
    const nextVoip = Boolean(next?.active && next?.features?.voip_center !== false);
    if (prevVoip !== nextVoip) {
      console.log(`[License] Central VoIP ${nextVoip ? "LIBERADA" : "DESATIVADA"} em tempo real — sincronizando contas SIP...`);
      voipEngine.reloadAccountsFromDb().catch((err) => console.warn("[VoIP] Erro ao sincronizar licença:", err.message));
    }
  });
  startCloudRelay({ db, localPort: PORT });

  const applyDynamicTimers = (cfg) => {
    if (monitorTimer) clearInterval(monitorTimer);
    if (callTimer) clearInterval(callTimer);

    const pollMs = Math.max(10, cfg.pollingIntervalSec || 30) * 1000;
    monitorTimer = setInterval(() => runMonitoringWorker(db), pollMs);

    if (cfg.callPollingSec > 0) {
      callTimer = setInterval(() => runCallWorker(db), Math.max(3, cfg.callPollingSec) * 1000);
    } else {
      callTimer = null;
    }
  };

  if (typeof settingsRoutes.setTimersReloadHook === "function") {
    settingsRoutes.setTimersReloadHook(applyDynamicTimers);
  }

  const initialCfg = await getAppSettings(db);
  runMonitoringWorker(db).catch((err) => console.error("[Worker] Erro inicial:", err.message));
  applyDynamicTimers(initialCfg);

  runLogPruning(db).catch((err) => console.error("[Pruner] Erro inicial:", err.message));
  prunerTimer = setInterval(() => runLogPruning(db), 24 * 60 * 60 * 1000);

  runLocalBackup(db).catch((err) => console.warn("[LocalBackup] Aviso inicial:", err.message));
  localBackupTimer = setInterval(() => {
    runLocalBackup(db).catch((err) => console.warn("[LocalBackup] Aviso:", err.message));
  }, 6 * 60 * 60 * 1000);

  startTelegramBot(db);
  const runScheduledTelegramJobs = () => {
    if (!isLicenseActive() || !hasFeature("telegram")) return;
    checkDailyTelegramBackup(db).catch(() => {});
    checkWeeklyPdfReport(db).catch(() => {});
    checkDailyStatusPdfReport(db).catch(() => {});
    if (hasFeature("digifort")) {
      checkDailyDigifortPdfReport(db).catch(() => {});
    }
    if (hasFeature("voip_center")) {
      checkDailyVoipPdfReport(db).catch(() => {});
    }
  };
  runScheduledTelegramJobs();
  backupTimer = setInterval(runScheduledTelegramJobs, 5 * 60 * 1000);

  return { server: serverInstance, port: PORT };
}

async function stopServer() {
  if (stoppingPromise) return stoppingPromise;

  stoppingPromise = (async () => {
    if (monitorTimer) {
      clearInterval(monitorTimer);
      monitorTimer = null;
    }
    if (callTimer) {
      clearInterval(callTimer);
      callTimer = null;
    }
    if (prunerTimer) {
      clearInterval(prunerTimer);
      prunerTimer = null;
    }
    if (backupTimer) {
      clearInterval(backupTimer);
      backupTimer = null;
    }
    if (localBackupTimer) {
      clearInterval(localBackupTimer);
      localBackupTimer = null;
    }
    if (licenseTimer) {
      clearInterval(licenseTimer);
      licenseTimer = null;
    }
    if (unsubLicenseChange) {
      unsubLicenseChange();
      unsubLicenseChange = null;
    }
    stopTelegramBot();
    stopCloudRelay();
    stopRtspBridge();
    await voipEngine.stopAll().catch(() => {});
    closeVoipSocket();
    await flushActiveCalls(db);
    if (serverInstance) {
      const srv = serverInstance;
      serverInstance = null;
      await new Promise((resolve) => {
        srv.close(resolve);
        if (typeof srv.closeAllConnections === "function") {
          srv.closeAllConnections();
        }
      });
    }
    if (db.close) {
      await db.close();
    }
  })();

  return stoppingPromise;
}

if (require.main === module) {
  process.on("unhandledRejection", (reason) => {
    console.error("UNHANDLED REJECTION:", reason);
  });

  const shutdown = async () => {
    console.log("Encerrando servidor...");
    await stopServer();
    process.exit(0);
  };
  process.on("SIGTERM", shutdown);
  process.on("SIGINT", shutdown);

  startServer().catch((err) => {
    console.error("Falha ao iniciar servidor:", err.message);
    process.exit(1);
  });
}

module.exports = { startServer, stopServer };
