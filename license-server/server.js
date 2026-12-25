const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");

const DEFAULT_FEATURES = {
  sip_calls: true,
  voip_center: true,
  rtsp_popup: true,
  digifort: true,
  partner_reports: true,
  telegram: true,
  tv_mode: true,
  agents: true,
  handover: true,
  branding: true,
};

const VALID_STATUSES = new Set(["active", "warning", "disabled"]);

function normalizeFeatures(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const key of Object.keys(DEFAULT_FEATURES)) {
    out[key] = src[key] !== undefined ? Boolean(src[key]) : DEFAULT_FEATURES[key];
  }
  return out;
}

function generateLicenseKey(prefix = "IDP") {
  const cleanPrefix = String(prefix || "IDP")
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, "")
    .slice(0, 4) || "IDP";
  const part = () => crypto.randomBytes(2).toString("hex").toUpperCase();
  return `${cleanPrefix}-${part()}-${part()}-${part()}`;
}

function loadOrCreateKeyPair(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const privPath = path.join(dataDir, "ed25519_private.pem");
  const pubPath = path.join(dataDir, "ed25519_public.pem");

  if (fs.existsSync(privPath) && fs.existsSync(pubPath)) {
    return {
      privateKeyPem: fs.readFileSync(privPath, "utf8"),
      publicKeyPem: fs.readFileSync(pubPath, "utf8"),
    };
  }

  const { privateKey, publicKey } = crypto.generateKeyPairSync("ed25519", {
    publicKeyEncoding: { type: "spki", format: "pem" },
    privateKeyEncoding: { type: "pkcs8", format: "pem" },
  });

  fs.writeFileSync(privPath, privateKey, { mode: 0o600 });
  fs.writeFileSync(pubPath, publicKey, { mode: 0o644 });
  return { privateKeyPem: privateKey, publicKeyPem: publicKey };
}

async function openLicenseDb(dataDir) {
  fs.mkdirSync(dataDir, { recursive: true });
  const dbPath = path.join(dataDir, "licenses.db");
  const SQL = await initSqlJs();
  const db = fs.existsSync(dbPath)
    ? new SQL.Database(fs.readFileSync(dbPath))
    : new SQL.Database();

  db.run(`
    CREATE TABLE IF NOT EXISTS licenses (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      license_key    TEXT UNIQUE NOT NULL,
      product        TEXT NOT NULL DEFAULT 'idpulse',
      client_name    TEXT NOT NULL,
      contact        TEXT DEFAULT '',
      status         TEXT NOT NULL DEFAULT 'active',
      message        TEXT DEFAULT '',
      expires_at     TEXT DEFAULT '',
      machine_id     TEXT DEFAULT '',
      machine_locked INTEGER NOT NULL DEFAULT 1,
      features_json  TEXT NOT NULL DEFAULT '{}',
      max_condos     INTEGER NOT NULL DEFAULT 0,
      max_users      INTEGER NOT NULL DEFAULT 0,
      last_seen_at   TEXT DEFAULT '',
      last_hostname  TEXT DEFAULT '',
      last_version   TEXT DEFAULT '',
      last_ip        TEXT DEFAULT '',
      notes          TEXT DEFAULT '',
      created_at     TEXT NOT NULL,
      updated_at     TEXT NOT NULL
    );
  `);

  function persist() {
    const tmp = `${dbPath}.tmp`;
    fs.writeFileSync(tmp, Buffer.from(db.export()));
    fs.renameSync(tmp, dbPath);
  }

  function all(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    const rows = [];
    while (stmt.step()) rows.push(stmt.getAsObject());
    stmt.free();
    return rows;
  }

  function get(sql, params = []) {
    const rows = all(sql, params);
    return rows[0] || null;
  }

  function run(sql, params = []) {
    const stmt = db.prepare(sql);
    stmt.bind(params);
    stmt.step();
    stmt.free();
    persist();
  }

  persist();

  return {
    db,
    all,
    get,
    run,
    persist,
    close() {
      persist();
      db.close();
    },
  };
}

function formatLicenseRow(row) {
  if (!row) return null;
  let features = { ...DEFAULT_FEATURES };
  try {
    features = normalizeFeatures(JSON.parse(row.features_json || "{}"));
  } catch { /* ignore */ }
  return {
    id: row.id,
    licenseKey: row.license_key,
    product: row.product || "idpulse",
    clientName: row.client_name,
    contact: row.contact || "",
    status: VALID_STATUSES.has(row.status) ? row.status : "disabled",
    message: row.message || "",
    expiresAt: row.expires_at || "",
    machineId: row.machine_id || "",
    machineLocked: Boolean(row.machine_locked),
    features,
    limits: {
      maxCondos: Math.max(0, Number(row.max_condos) || 0),
      maxUsers: Math.max(0, Number(row.max_users) || 0),
    },
    lastSeenAt: row.last_seen_at || "",
    lastHostname: row.last_hostname || "",
    lastVersion: row.last_version || "",
    lastIp: row.last_ip || "",
    notes: row.notes || "",
    createdAt: row.created_at || "",
    updatedAt: row.updated_at || "",
  };
}

function safeEqual(a, b) {
  const ba = Buffer.from(String(a || ""), "utf8");
  const bb = Buffer.from(String(b || ""), "utf8");
  if (ba.length !== bb.length) return false;
  return crypto.timingSafeEqual(ba, bb);
}

async function createLicenseServer(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, "data");
  const adminUser = options.adminUser || process.env.ADMIN_USER || "admin";
  const adminPass = options.adminPass || process.env.ADMIN_PASS || "admin123";
  const graceDays = Math.max(1, Math.min(30, Number(options.graceDays || process.env.GRACE_DAYS) || 3));

  const { privateKeyPem, publicKeyPem } = loadOrCreateKeyPair(dataDir);
  const store = await openLicenseDb(dataDir);

  // Segredo de sessão admin derivado da chave privada
  const sessionSecret = crypto.createHash("sha256").update(privateKeyPem).digest("hex");

  function signAdminToken(username) {
    const exp = Date.now() + 7 * 24 * 60 * 60 * 1000;
    const body = Buffer.from(JSON.stringify({ u: username, exp })).toString("base64url");
    const sig = crypto.createHmac("sha256", sessionSecret).update(body).digest("base64url");
    return `${body}.${sig}`;
  }

  function verifyAdminToken(token) {
    if (!token || typeof token !== "string" || !token.includes(".")) return null;
    const [body, sig] = token.split(".");
    const expected = crypto.createHmac("sha256", sessionSecret).update(body).digest("base64url");
    if (!safeEqual(sig, expected)) return null;
    try {
      const parsed = JSON.parse(Buffer.from(body, "base64url").toString("utf8"));
      if (!parsed?.exp || Date.now() > parsed.exp) return null;
      return parsed;
    } catch {
      return null;
    }
  }

  function adminRequired(req, res, next) {
    const auth = req.headers.authorization || "";
    const token = auth.startsWith("Bearer ") ? auth.slice(7).trim() : "";
    const verified = verifyAdminToken(token);
    if (!verified) {
      return res.status(401).json({ error: "Autenticação necessária" });
    }
    req.admin = verified;
    next();
  }

  function signLicensePayload(payload) {
    const payloadStr = JSON.stringify(payload);
    const signature = crypto
      .sign(null, Buffer.from(payloadStr, "utf8"), privateKeyPem)
      .toString("base64");
    return { payload, payloadStr, signature };
  }

  const app = express();
  app.use(helmet({
    contentSecurityPolicy: false,
    crossOriginEmbedderPolicy: false,
  }));
  app.use(express.json({ limit: "512kb" }));

  // =========================================================================
  // ROTAS PÚBLICAS (expostas via Tailscale Funnel em /api/license)
  // =========================================================================
  app.get("/api/license/health", (_req, res) => {
    res.json({ ok: true, service: "idpulse-license-server", ts: new Date().toISOString() });
  });

  app.get("/api/license/public-key", (_req, res) => {
    res.json({ publicKey: publicKeyPem });
  });

  app.post("/api/license/validate", (req, res) => {
    const rawKey = typeof req.body?.licenseKey === "string" ? req.body.licenseKey.trim().toUpperCase() : "";
    const product = typeof req.body?.product === "string" && req.body.product.trim()
      ? req.body.product.trim().toLowerCase()
      : "idpulse";
    const machineId = typeof req.body?.machineId === "string" ? req.body.machineId.trim().slice(0, 128) : "";
    const hostname = typeof req.body?.hostname === "string" ? req.body.hostname.trim().slice(0, 120) : "";
    const appVersion = typeof req.body?.appVersion === "string" ? req.body.appVersion.trim().slice(0, 40) : "";
    const clientIp = (req.headers["x-forwarded-for"] || req.socket?.remoteAddress || "").toString().split(",")[0].trim().slice(0, 60);

    if (!rawKey) {
      return res.status(400).json({ valid: false, status: "invalid", message: "Informe a chave de licença." });
    }

    const row = store.get("SELECT * FROM licenses WHERE UPPER(license_key) = ?", [rawKey]);
    if (!row) {
      return res.status(404).json({ valid: false, status: "invalid", message: "Chave de licença não encontrada." });
    }

    const lic = formatLicenseRow(row);
    if (lic.product.toLowerCase() !== product) {
      return res.status(403).json({
        valid: false,
        status: "invalid",
        message: `Esta chave pertence ao produto "${lic.product}" e não ao "${product}".`,
      });
    }

    const now = new Date();
    const nowIso = now.toISOString();

    // Vincula machineId automaticamente na primeira ativação
    let boundMachineId = lic.machineId;
    let effectiveStatus = lic.status;
    let effectiveMessage = lic.message;

    if (lic.machineLocked && machineId) {
      if (!boundMachineId) {
        boundMachineId = machineId;
        store.run(
          "UPDATE licenses SET machine_id = ?, updated_at = ? WHERE id = ?",
          [boundMachineId, nowIso, lic.id]
        );
      } else if (boundMachineId !== machineId) {
        effectiveStatus = "machine_mismatch";
        effectiveMessage = "Esta licença já está ativa em outro computador. Solicite a liberação de troca de PC ao suporte.";
      }
    }

    // Verifica data de vencimento (se informada)
    if (
      (effectiveStatus === "active" || effectiveStatus === "warning") &&
      lic.expiresAt &&
      /^\d{4}-\d{2}-\d{2}$/.test(lic.expiresAt)
    ) {
      const expEnd = new Date(`${lic.expiresAt}T23:59:59.999Z`);
      if (now.getTime() > expEnd.getTime()) {
        effectiveStatus = "expired";
        const [y, m, d] = lic.expiresAt.split("-");
        effectiveMessage = lic.message || `Licença vencida em ${d}/${m}/${y}. Entre em contato para renovar.`;
      }
    }

    // Atualiza telemetria de último acesso
    store.run(
      "UPDATE licenses SET last_seen_at = ?, last_hostname = ?, last_version = ?, last_ip = ? WHERE id = ?",
      [nowIso, hostname || lic.lastHostname, appVersion || lic.lastVersion, clientIp || lic.lastIp, lic.id]
    );

    const isUsable = effectiveStatus === "active" || effectiveStatus === "warning";
    const validUntil = new Date(now.getTime() + (isUsable ? graceDays * 24 * 60 * 60 * 1000 : 15 * 60 * 1000)).toISOString();

    const payload = {
      licenseKey: lic.licenseKey,
      product: lic.product,
      clientName: lic.clientName,
      status: effectiveStatus,
      message: effectiveMessage || (effectiveStatus === "disabled" ? "Licença desativada pelo administrador." : ""),
      machineId: boundMachineId || "",
      expiresAt: lic.expiresAt || null,
      features: lic.features,
      limits: lic.limits,
      issuedAt: nowIso,
      validUntil,
    };

    const signed = signLicensePayload(payload);
    res.json({ valid: isUsable, ...signed });
  });

  // =========================================================================
  // ROTAS ADMIN (acessadas só pela rede privada / Tailscale)
  // =========================================================================
  app.post("/api/admin/login", (req, res) => {
    const u = String(req.body?.username || "").trim();
    const p = String(req.body?.password || "");
    if (!safeEqual(u, adminUser) || !safeEqual(p, adminPass)) {
      return res.status(401).json({ error: "Usuário ou senha incorretos" });
    }
    res.json({ token: signAdminToken(u), username: u });
  });

  app.get("/api/admin/meta", adminRequired, (_req, res) => {
    res.json({
      publicKey: publicKeyPem,
      graceDays,
      defaultFeatures: DEFAULT_FEATURES,
    });
  });

  app.get("/api/admin/licenses", adminRequired, (_req, res) => {
    const rows = store.all("SELECT * FROM licenses ORDER BY created_at DESC");
    res.json({ licenses: rows.map(formatLicenseRow) });
  });

  app.post("/api/admin/licenses", adminRequired, (req, res) => {
    const body = req.body || {};
    const clientName = String(body.clientName || "").trim().slice(0, 120);
    if (!clientName) {
      return res.status(400).json({ error: "Nome do cliente é obrigatório." });
    }
    const product = String(body.product || "idpulse").trim().toLowerCase().slice(0, 40) || "idpulse";
    const licenseKey = String(body.licenseKey || "").trim().toUpperCase().slice(0, 40)
      || generateLicenseKey(product === "idpulse" ? "IDP" : product.slice(0, 3));
    const contact = String(body.contact || "").trim().slice(0, 120);
    const status = VALID_STATUSES.has(body.status) ? body.status : "active";
    const message = String(body.message || "").trim().slice(0, 300);
    const expiresAt = /^\d{4}-\d{2}-\d{2}$/.test(String(body.expiresAt || "").trim())
      ? String(body.expiresAt).trim()
      : "";
    const machineLocked = body.machineLocked !== false ? 1 : 0;
    const features = normalizeFeatures(body.features);
    const maxCondos = Math.max(0, parseInt(body.limits?.maxCondos ?? body.maxCondos, 10) || 0);
    const maxUsers = Math.max(0, parseInt(body.limits?.maxUsers ?? body.maxUsers, 10) || 0);
    const notes = String(body.notes || "").trim().slice(0, 500);
    const nowIso = new Date().toISOString();

    const exists = store.get("SELECT id FROM licenses WHERE UPPER(license_key) = ?", [licenseKey]);
    if (exists) {
      return res.status(409).json({ error: "Já existe uma licença com esta chave." });
    }

    store.run(
      `INSERT INTO licenses (
        license_key, product, client_name, contact, status, message, expires_at,
        machine_id, machine_locked, features_json, max_condos, max_users, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?)`,
      [
        licenseKey, product, clientName, contact, status, message, expiresAt,
        machineLocked, JSON.stringify(features), maxCondos, maxUsers, notes, nowIso, nowIso,
      ]
    );

    const created = store.get("SELECT * FROM licenses WHERE license_key = ?", [licenseKey]);
    res.json({ success: true, license: formatLicenseRow(created) });
  });

  app.put("/api/admin/licenses/:id", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) {
      return res.status(404).json({ error: "Licença não encontrada." });
    }
    const prev = formatLicenseRow(existing);
    const body = req.body || {};

    const clientName = body.clientName !== undefined
      ? String(body.clientName || "").trim().slice(0, 120)
      : prev.clientName;
    if (!clientName) {
      return res.status(400).json({ error: "Nome do cliente é obrigatório." });
    }
    const product = body.product !== undefined
      ? (String(body.product || "idpulse").trim().toLowerCase().slice(0, 40) || "idpulse")
      : prev.product;
    const contact = body.contact !== undefined ? String(body.contact || "").trim().slice(0, 120) : prev.contact;
    const status = body.status !== undefined && VALID_STATUSES.has(body.status) ? body.status : prev.status;
    const message = body.message !== undefined ? String(body.message || "").trim().slice(0, 300) : prev.message;
    const expiresAt = body.expiresAt !== undefined
      ? (/^\d{4}-\d{2}-\d{2}$/.test(String(body.expiresAt || "").trim()) ? String(body.expiresAt).trim() : "")
      : prev.expiresAt;
    const machineLocked = body.machineLocked !== undefined ? (body.machineLocked ? 1 : 0) : (prev.machineLocked ? 1 : 0);
    const features = body.features !== undefined ? normalizeFeatures(body.features) : prev.features;
    const maxCondos = body.limits?.maxCondos !== undefined || body.maxCondos !== undefined
      ? Math.max(0, parseInt(body.limits?.maxCondos ?? body.maxCondos, 10) || 0)
      : prev.limits.maxCondos;
    const maxUsers = body.limits?.maxUsers !== undefined || body.maxUsers !== undefined
      ? Math.max(0, parseInt(body.limits?.maxUsers ?? body.maxUsers, 10) || 0)
      : prev.limits.maxUsers;
    const notes = body.notes !== undefined ? String(body.notes || "").trim().slice(0, 500) : prev.notes;
    const nowIso = new Date().toISOString();

    store.run(
      `UPDATE licenses
       SET product = ?, client_name = ?, contact = ?, status = ?, message = ?, expires_at = ?,
           machine_locked = ?, features_json = ?, max_condos = ?, max_users = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      [
        product, clientName, contact, status, message, expiresAt,
        machineLocked, JSON.stringify(features), maxCondos, maxUsers, notes, nowIso, id,
      ]
    );

    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    res.json({ success: true, license: formatLicenseRow(updated) });
  });

  app.post("/api/admin/licenses/:id/reset-machine", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT id FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    store.run("UPDATE licenses SET machine_id = '', updated_at = ? WHERE id = ?", [new Date().toISOString(), id]);
    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    res.json({ success: true, license: formatLicenseRow(updated) });
  });

  app.delete("/api/admin/licenses/:id", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    store.run("DELETE FROM licenses WHERE id = ?", [id]);
    res.json({ success: true });
  });

  // Painel Web Admin estático
  app.use(express.static(path.join(__dirname, "public")));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  return { app, store, publicKeyPem, privateKeyPem };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 4000;
  const HOST = process.env.HOST || "0.0.0.0";
  createLicenseServer()
    .then(({ app, store }) => {
      const srv = app.listen(PORT, HOST, () => {
        console.log(`\n🔐 ID Pulse License Server rodando em http://${HOST}:${PORT}`);
        console.log(`   API Pública (Funnel): /api/license/validate`);
        console.log(`   Painel Admin: http://localhost:${PORT}\n`);
      });
      const shutdown = () => {
        srv.close(() => {
          store.close();
          process.exit(0);
        });
      };
      process.on("SIGINT", shutdown);
      process.on("SIGTERM", shutdown);
    })
    .catch((err) => {
      console.error("Erro ao iniciar License Server:", err);
      process.exit(1);
    });
}

module.exports = { createLicenseServer, DEFAULT_FEATURES, generateLicenseKey };
