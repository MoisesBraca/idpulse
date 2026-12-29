const express = require("express");
const helmet = require("helmet");
const crypto = require("crypto");
const fs = require("fs");
const path = require("path");
const initSqlJs = require("sql.js");
const { createRelayManager } = require("./relay");

const SERVER_VERSION = "4.0.0";
const DEFAULT_BACKUP_INTERVAL_HOURS = 24;
const DEFAULT_BACKUP_RETENTION_DAYS = 14;
const MIN_BACKUP_KEEP = 5;
const MAX_AUDIT_ROWS = 2000;
const LOGIN_MAX_FAILURES = 10;
const LOGIN_LOCK_WINDOW_MS = 15 * 60 * 1000;
const VALID_REMOTE_ACTIONS = new Set(["ADD_CONDO", "ADD_DEVICE", "UPDATE_DEVICE", "REMOVE_DEVICE"]);
const VALID_DEVICE_TYPES = new Set(["facial", "controladora", "vpn"]);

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

function getClientIp(req) {
  const forwarded = String(req.headers["x-forwarded-for"] || "").split(",")[0].trim();
  const remote = String(req.socket?.remoteAddress || req.ip || "").trim();
  return (forwarded || remote || "desconhecido").slice(0, 60);
}

function formatBackupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}_${pad(date.getHours())}-${pad(date.getMinutes())}-${pad(date.getSeconds())}`;
}

function csvCell(value) {
  const str = String(value == null ? "" : value);
  const safe = /^[=+\-@\t\r]/.test(str) ? `'${str}` : str;
  return `"${safe.replace(/"/g, '""')}"`;
}

function createRateLimiter({ windowMs, max, message }) {
  const hits = new Map();
  return (req, res, next) => {
    const ip = getClientIp(req);
    const now = Date.now();
    const cutoff = now - windowMs;
    const arr = (hits.get(ip) || []).filter((ts) => ts > cutoff);
    if (arr.length >= max) {
      const retrySec = Math.max(1, Math.ceil((arr[0] + windowMs - now) / 1000));
      res.setHeader("Retry-After", String(retrySec));
      return res.status(429).json({ error: message || "Muitas requisições. Tente novamente em instantes." });
    }
    arr.push(now);
    hits.set(ip, arr);
    if (hits.size > 1000) {
      for (const [k, v] of hits.entries()) {
        if (!v.length || v[v.length - 1] <= cutoff) hits.delete(k);
      }
    }
    next();
  };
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

  db.run(`
    CREATE TABLE IF NOT EXISTS license_audit_logs (
      id         INTEGER PRIMARY KEY AUTOINCREMENT,
      actor      TEXT NOT NULL,
      action     TEXT NOT NULL,
      target     TEXT DEFAULT '',
      details    TEXT DEFAULT '',
      ip         TEXT DEFAULT '',
      created_at TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS remote_commands (
      id             INTEGER PRIMARY KEY AUTOINCREMENT,
      command_uid    TEXT UNIQUE NOT NULL,
      license_id     INTEGER NOT NULL,
      action         TEXT NOT NULL,
      payload_json   TEXT NOT NULL,
      signature      TEXT NOT NULL,
      issued_at      TEXT NOT NULL,
      status         TEXT NOT NULL DEFAULT 'pending',
      result_message TEXT DEFAULT '',
      acked_at       TEXT DEFAULT '',
      created_by     TEXT DEFAULT 'admin',
      created_at     TEXT NOT NULL
    );
  `);

  db.run(`
    CREATE TABLE IF NOT EXISTS daily_telemetry (
      day          TEXT PRIMARY KEY,
      validations  INTEGER NOT NULL DEFAULT 0,
      mrr_snapshot REAL NOT NULL DEFAULT 0
    );
  `);

  // Migrações não-destrutivas em bancos existentes
  function ensureColumn(table, column, definition) {
    const stmt = db.prepare(`PRAGMA table_info(${table})`);
    let found = false;
    while (stmt.step()) {
      const row = stmt.getAsObject();
      if (row.name === column) {
        found = true;
        break;
      }
    }
    stmt.free();
    if (!found) {
      db.run(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    }
  }

  ensureColumn("licenses", "monthly_price", "REAL NOT NULL DEFAULT 0");
  ensureColumn("licenses", "plan_name", "TEXT NOT NULL DEFAULT ''");
  ensureColumn("licenses", "inventory_json", "TEXT NOT NULL DEFAULT '{}'");
  ensureColumn("licenses", "inventory_updated_at", "TEXT DEFAULT ''");
  ensureColumn("licenses", "mobile_relay_enabled", "INTEGER NOT NULL DEFAULT 1");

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
    dbPath,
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

function sanitizeInventory(raw) {
  const condosIn = Array.isArray(raw?.condos) ? raw.condos.slice(0, 500) : [];
  const devicesIn = Array.isArray(raw?.devices) ? raw.devices.slice(0, 2000) : [];

  const condos = condosIn
    .filter((c) => c && typeof c === "object")
    .map((c) => ({
      id: Number(c.id) || 0,
      name: String(c.name || "").trim().slice(0, 120),
      city: String(c.city || "").trim().slice(0, 100),
      partner: String(c.partner || "").trim().slice(0, 100),
    }))
    .filter((c) => c.name);

  const devices = devicesIn
    .filter((d) => d && typeof d === "object")
    .map((d) => ({
      id: Number(d.id) || 0,
      condo_id: Number(d.condo_id ?? d.condoId) || 0,
      name: String(d.name || "").trim().slice(0, 120),
      type: String(d.type || "facial").trim().toLowerCase().slice(0, 30),
      ip: String(d.ip || "").trim().slice(0, 80),
      port: String(d.port ?? "").trim().slice(0, 10),
      login: String(d.login || "").trim().slice(0, 60),
      sip_enabled: Boolean(d.sip_enabled ?? d.sipEnabled),
      sip_ramal: String(d.sip_ramal ?? d.sipRamal ?? "").trim().slice(0, 30),
      rtsp_url: String(d.rtsp_url ?? d.rtspUrl ?? "").trim().slice(0, 255),
      rtsp_popup_enabled: Boolean(d.rtsp_popup_enabled ?? d.rtspPopupEnabled),
      status: String(d.status || "checking").trim().slice(0, 25),
      latency: d.latency == null ? null : Number(d.latency),
    }))
    .filter((d) => d.name);

  return { condos, devices };
}

function redactCommandPayload(payload) {
  if (!payload || typeof payload !== "object") return {};
  const copy = { ...payload };
  if ("senha" in copy && copy.senha) copy.senha = "[redacted]";
  if ("password" in copy && copy.password) copy.password = "[redacted]";
  return copy;
}

function parseInventoryJson(raw) {
  try {
    const parsed = JSON.parse(raw || "{}");
    return sanitizeInventory(parsed);
  } catch {
    return { condos: [], devices: [] };
  }
}

function formatRemoteCommandRow(row) {
  if (!row) return null;
  let parsedPayload = {};
  try {
    parsedPayload = JSON.parse(row.payload_json || "{}");
  } catch { /* ignore */ }
  return {
    id: row.id,
    commandUid: row.command_uid,
    licenseId: row.license_id,
    clientName: row.client_name || undefined,
    action: row.action,
    payload: redactCommandPayload(parsedPayload),
    signature: row.signature ? `${row.signature.slice(0, 10)}…${row.signature.slice(-6)}` : "",
    issuedAt: row.issued_at || "",
    status: row.status || "pending",
    resultMessage: row.result_message || "",
    ackedAt: row.acked_at || "",
    createdBy: row.created_by || "admin",
    createdAt: row.created_at || "",
  };
}

function validateRemoteCommandPayload(action, raw) {
  const b = raw && typeof raw === "object" ? raw : {};
  if (action === "ADD_CONDO") {
    const name = String(b.name || "").trim().slice(0, 100);
    if (!name) return { error: "Nome do condomínio é obrigatório." };
    return {
      payload: {
        name,
        city: String(b.city || "").trim().slice(0, 100),
        partner: String(b.partner || "").trim().slice(0, 100),
      },
    };
  }
  if (action === "ADD_DEVICE") {
    const name = String(b.name || "").trim().slice(0, 100);
    const ip = String(b.ip || "").trim().slice(0, 80);
    if (!name || !ip) return { error: "Nome e IP/Host do dispositivo são obrigatórios." };
    const rawType = String(b.type || "facial").trim().toLowerCase();
    const type = VALID_DEVICE_TYPES.has(rawType) ? rawType : "facial";
    return {
      payload: {
        condoId: Number(b.condoId || b.condo_id) || 0,
        condoName: String(b.condoName || b.condo_name || "").trim().slice(0, 100),
        name,
        type,
        ip,
        port: String(b.port ?? (type === "vpn" ? "0" : "80")).trim().slice(0, 10),
        login: String(b.login || "admin").trim().slice(0, 50),
        senha: String(b.senha ?? b.password ?? "").slice(0, 200),
        sip_enabled: Boolean(b.sip_enabled ?? b.sipEnabled ?? b.sip_ramal ?? b.sipRamal),
        sip_ramal: String(b.sip_ramal ?? b.sipRamal ?? "").trim().slice(0, 20),
        rtsp_url: String(b.rtsp_url ?? b.rtspUrl ?? "").trim().slice(0, 255),
        rtsp_popup_enabled: Boolean(b.rtsp_popup_enabled ?? b.rtspPopupEnabled ?? b.rtsp_url ?? b.rtspUrl),
      },
    };
  }
  if (action === "UPDATE_DEVICE") {
    const deviceId = Number(b.deviceId || b.device_id || b.id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      return { error: "ID do dispositivo inválido para atualização." };
    }
    const payload = { deviceId };
    if (b.name !== undefined) payload.name = String(b.name).trim().slice(0, 100);
    if (b.type !== undefined) {
      const t = String(b.type).trim().toLowerCase();
      if (VALID_DEVICE_TYPES.has(t)) payload.type = t;
    }
    if (b.ip !== undefined) payload.ip = String(b.ip).trim().slice(0, 80);
    if (b.port !== undefined) payload.port = String(b.port).trim().slice(0, 10);
    if (b.login !== undefined) payload.login = String(b.login).trim().slice(0, 50);
    if (b.senha !== undefined && String(b.senha) !== "") payload.senha = String(b.senha).slice(0, 200);
    if (b.sip_enabled !== undefined || b.sipEnabled !== undefined) {
      payload.sip_enabled = Boolean(b.sip_enabled ?? b.sipEnabled);
    }
    if (b.sip_ramal !== undefined || b.sipRamal !== undefined) {
      payload.sip_ramal = String(b.sip_ramal ?? b.sipRamal).trim().slice(0, 20);
    }
    if (b.rtsp_url !== undefined || b.rtspUrl !== undefined) {
      payload.rtsp_url = String(b.rtsp_url ?? b.rtspUrl).trim().slice(0, 255);
    }
    if (b.rtsp_popup_enabled !== undefined || b.rtspPopupEnabled !== undefined) {
      payload.rtsp_popup_enabled = Boolean(b.rtsp_popup_enabled ?? b.rtspPopupEnabled);
    }
    return { payload };
  }
  if (action === "REMOVE_DEVICE") {
    const deviceId = Number(b.deviceId || b.device_id || b.id);
    if (!Number.isInteger(deviceId) || deviceId <= 0) {
      return { error: "ID do dispositivo inválido para remoção." };
    }
    return {
      payload: {
        deviceId,
        deviceName: String(b.deviceName || b.name || "").trim().slice(0, 100),
      },
    };
  }
  return { error: "Ação remota não suportada." };
}

function formatLicenseRow(row) {
  if (!row) return null;
  let features = { ...DEFAULT_FEATURES };
  try {
    features = normalizeFeatures(JSON.parse(row.features_json || "{}"));
  } catch { /* ignore */ }
  const inv = parseInventoryJson(row.inventory_json);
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
    mobileRelayEnabled: row.mobile_relay_enabled === undefined ? true : Boolean(row.mobile_relay_enabled),
    features,
    limits: {
      maxCondos: Math.max(0, Number(row.max_condos) || 0),
      maxUsers: Math.max(0, Number(row.max_users) || 0),
    },
    monthlyPrice: Math.max(0, Number(row.monthly_price) || 0),
    planName: row.plan_name || "",
    inventoryUpdatedAt: row.inventory_updated_at || "",
    inventorySummary: {
      condos: inv.condos.length,
      devices: inv.devices.length,
      onlineDevices: inv.devices.filter((d) => d.status === "online").length,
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

function computeStats(licenses) {
  const now = Date.now();
  const todayStart = new Date();
  todayStart.setUTCHours(0, 0, 0, 0);
  const soonLimit = todayStart.getTime() + 7 * 86400 * 1000;

  let active = 0;
  let warning = 0;
  let disabled = 0;
  let expired = 0;
  let expiringSoon = 0;
  let online24h = 0;
  let onlineNow = 0;

  for (const l of licenses) {
    if (l.status === "active") active++;
    else if (l.status === "warning") warning++;
    else disabled++;

    if (l.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(l.expiresAt)) {
      const expEnd = new Date(`${l.expiresAt}T23:59:59.999Z`).getTime();
      if (expEnd < now) {
        expired++;
      } else if (expEnd <= soonLimit && l.status !== "disabled") {
        expiringSoon++;
      }
    }

    if (l.lastSeenAt) {
      const seenMs = new Date(l.lastSeenAt).getTime();
      if (!Number.isNaN(seenMs)) {
        const diff = now - seenMs;
        if (diff < 5 * 60 * 1000) onlineNow++;
        if (diff < 24 * 60 * 60 * 1000) online24h++;
      }
    }
  }

  return {
    total: licenses.length,
    active,
    warning,
    disabled,
    expired,
    expiringSoon,
    online24h,
    onlineNow,
  };
}

function addDaysIsoDate(baseDateStr, days) {
  const nowUtc = new Date();
  const todayUtc = new Date(Date.UTC(nowUtc.getUTCFullYear(), nowUtc.getUTCMonth(), nowUtc.getUTCDate()));
  let base = todayUtc;
  if (baseDateStr && /^\d{4}-\d{2}-\d{2}$/.test(baseDateStr)) {
    const parsed = new Date(`${baseDateStr}T00:00:00.000Z`);
    if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > todayUtc.getTime()) {
      base = parsed;
    }
  }
  base.setUTCDate(base.getUTCDate() + days);
  return base.toISOString().slice(0, 10);
}

async function createLicenseServer(options = {}) {
  const dataDir = options.dataDir || process.env.DATA_DIR || path.join(__dirname, "data");
  const adminUser = options.adminUser || process.env.ADMIN_USER || "admin";
  const adminPass = options.adminPass || process.env.ADMIN_PASS || "admin123";
  const graceDays = Math.max(1, Math.min(30, Number(options.graceDays || process.env.GRACE_DAYS) || 3));
  const tokenTtlHours = Math.max(1, Math.min(168, Number(options.tokenTtlHours || process.env.ADMIN_TOKEN_TTL_HOURS) || 24));
  const startedAt = Date.now();

  const { privateKeyPem, publicKeyPem } = loadOrCreateKeyPair(dataDir);
  const store = await openLicenseDb(dataDir);
  const backupDir = path.join(dataDir, "backups");

  // Segredo de sessão admin derivado da chave privada
  const sessionSecret = crypto.createHash("sha256").update(privateKeyPem).digest("hex");
  const revokedJtis = new Map();
  const loginFailures = new Map();
  const auditCooldown = new Map();

  function pruneRevokedJtis() {
    const now = Date.now();
    for (const [jti, exp] of revokedJtis.entries()) {
      if (now > exp) revokedJtis.delete(jti);
    }
  }

  function signAdminToken(username) {
    const exp = Date.now() + tokenTtlHours * 60 * 60 * 1000;
    const jti = crypto.randomUUID();
    const body = Buffer.from(JSON.stringify({ u: username, exp, jti })).toString("base64url");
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
      if (parsed.jti && revokedJtis.has(parsed.jti)) return null;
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

  function recordAudit(actor, action, target = "", details = "", ip = "", { throttleMs = 0 } = {}) {
    try {
      if (throttleMs > 0) {
        const key = `${action}:${target}:${ip}`;
        const now = Date.now();
        const prev = auditCooldown.get(key) || 0;
        if (now - prev < throttleMs) return;
        auditCooldown.set(key, now);
      }
      store.run(
        `INSERT INTO license_audit_logs (actor, action, target, details, ip, created_at)
         VALUES (?, ?, ?, ?, ?, ?)`,
        [
          String(actor || "sistema").slice(0, 60),
          String(action || "").slice(0, 50),
          String(target || "").slice(0, 120),
          String(details || "").slice(0, 260),
          String(ip || "").slice(0, 60),
          new Date().toISOString(),
        ]
      );
      store.run(
        `DELETE FROM license_audit_logs
         WHERE id NOT IN (SELECT id FROM license_audit_logs ORDER BY id DESC LIMIT ${MAX_AUDIT_ROWS})`
      );
    } catch (err) {
      console.warn("[Audit] Falha ao gravar auditoria:", err.message);
    }
  }

  function checkLoginLock(username) {
    const key = String(username || "").trim().toLowerCase();
    if (!key) return { locked: false, retryAfterSec: 0 };
    const now = Date.now();
    const list = (loginFailures.get(key) || []).filter((ts) => ts > now - LOGIN_LOCK_WINDOW_MS);
    if (list.length === 0) loginFailures.delete(key);
    else loginFailures.set(key, list);
    if (list.length < LOGIN_MAX_FAILURES) return { locked: false, retryAfterSec: 0 };
    const oldest = list[list.length - LOGIN_MAX_FAILURES];
    return { locked: true, retryAfterSec: Math.max(1, Math.ceil((oldest + LOGIN_LOCK_WINDOW_MS - now) / 1000)) };
  }

  function recordLoginFail(username) {
    const key = String(username || "").trim().toLowerCase() || "anon";
    const now = Date.now();
    const list = (loginFailures.get(key) || []).filter((ts) => ts > now - LOGIN_LOCK_WINDOW_MS);
    const wasLocked = list.length >= LOGIN_MAX_FAILURES;
    list.push(now);
    loginFailures.set(key, list);
    const locked = list.length >= LOGIN_MAX_FAILURES;
    const retryAfterSec = locked
      ? Math.max(1, Math.ceil((list[list.length - LOGIN_MAX_FAILURES] + LOGIN_LOCK_WINDOW_MS - now) / 1000))
      : 0;
    return { count: list.length, justLocked: !wasLocked && locked, locked, retryAfterSec };
  }

  function listDbBackups() {
    if (!fs.existsSync(backupDir)) return [];
    const items = [];
    for (const entry of fs.readdirSync(backupDir, { withFileTypes: true })) {
      if (!entry.isFile() || !/^licenses_.*\.db$/i.test(entry.name)) continue;
      const fullPath = path.join(backupDir, entry.name);
      try {
        const stat = fs.statSync(fullPath);
        items.push({
          filename: entry.name,
          sizeKb: Math.max(1, Math.round(stat.size / 1024)),
          createdAt: stat.mtime.toISOString(),
          mtimeMs: stat.mtimeMs,
        });
      } catch { /* ignore */ }
    }
    items.sort((a, b) => b.mtimeMs - a.mtimeMs);
    return items.map(({ mtimeMs: _m, ...rest }) => rest);
  }

  function runDbBackup(force = false) {
    fs.mkdirSync(backupDir, { recursive: true });
    if (!force) {
      const existing = listDbBackups();
      if (existing.length > 0) {
        const lastMs = new Date(existing[0].createdAt).getTime();
        if (!Number.isNaN(lastMs) && Date.now() - lastMs < DEFAULT_BACKUP_INTERVAL_HOURS * 3600 * 1000) {
          return { skipped: true, reason: "recent", lastBackup: existing[0].filename };
        }
      }
    }
    store.persist();
    const filename = `licenses_${formatBackupTimestamp(new Date())}.db`;
    const targetPath = path.join(backupDir, filename);
    const tmpPath = `${targetPath}.tmp`;
    fs.copyFileSync(store.dbPath, tmpPath);
    fs.renameSync(tmpPath, targetPath);

    // Retenção de 14 dias mantendo no mínimo os 5 mais recentes
    const cutoff = Date.now() - DEFAULT_BACKUP_RETENTION_DAYS * 86400 * 1000;
    const files = fs
      .readdirSync(backupDir, { withFileTypes: true })
      .filter((e) => e.isFile() && /^licenses_.*\.db$/i.test(e.name))
      .map((e) => {
        const fp = path.join(backupDir, e.name);
        return { fp, mtimeMs: fs.statSync(fp).mtimeMs };
      })
      .sort((a, b) => b.mtimeMs - a.mtimeMs);
    let pruned = 0;
    for (let i = MIN_BACKUP_KEEP; i < files.length; i++) {
      if (files[i].mtimeMs < cutoff) {
        try {
          fs.unlinkSync(files[i].fp);
          pruned++;
        } catch { /* ignore */ }
      }
    }

    const stat = fs.statSync(targetPath);
    return {
      created: true,
      filename,
      sizeKb: Math.max(1, Math.round(stat.size / 1024)),
      createdAt: stat.mtime.toISOString(),
      pruned,
    };
  }

  function bumpDailyTelemetry({ addValidation = false } = {}) {
    try {
      const day = new Date().toISOString().slice(0, 10);
      const mrrRow = store.get(
        "SELECT COALESCE(SUM(monthly_price), 0) AS total FROM licenses WHERE status != 'disabled'"
      );
      const mrrSnapshot = Math.max(0, Number(mrrRow?.total) || 0);
      const cur = store.get("SELECT day, validations FROM daily_telemetry WHERE day = ?", [day]);
      if (cur) {
        const nextVal = (Number(cur.validations) || 0) + (addValidation ? 1 : 0);
        store.run(
          "UPDATE daily_telemetry SET validations = ?, mrr_snapshot = ? WHERE day = ?",
          [nextVal, mrrSnapshot, day]
        );
      } else {
        store.run(
          "INSERT INTO daily_telemetry (day, validations, mrr_snapshot) VALUES (?, ?, ?)",
          [day, addValidation ? 1 : 0, mrrSnapshot]
        );
      }
      const cutoff = new Date(Date.now() - 90 * 86400 * 1000).toISOString().slice(0, 10);
      store.run("DELETE FROM daily_telemetry WHERE day < ?", [cutoff]);
    } catch { /* ignore telemetry errors */ }
  }

  function signLicensePayload(payload) {
    const payloadStr = JSON.stringify(payload);
    const signature = crypto
      .sign(null, Buffer.from(payloadStr, "utf8"), privateKeyPem)
      .toString("base64");
    return { payload, payloadStr, signature };
  }

  const app = express();
  const relay = createRelayManager({ store, formatLicenseRow, recordAudit, getClientIp });
  const enrichLicense = (row) => {
    const lic = formatLicenseRow(row);
    if (!lic) return null;
    return {
      ...lic,
      relayOnline: relay.isLicenseOnline(lic.id),
      relaySlug: relay.getSlugForLicense(lic),
      relayInfo: relay.getLicenseRelayInfo(lic.id),
    };
  };

  app.use((req, res, next) => {
    res.setHeader("Permissions-Policy", "geolocation=(), camera=(self), microphone=(), payment=(), usb=()");
    const forwardedProto = String(req.headers["x-forwarded-proto"] || "").split(",")[0].trim().toLowerCase();
    if (req.secure || forwardedProto === "https") {
      res.setHeader("Strict-Transport-Security", "max-age=15552000; includeSubDomains");
    }
    next();
  });

  app.use(helmet({
    contentSecurityPolicy: {
      directives: {
        defaultSrc: ["'self'"],
        scriptSrc: ["'self'"],
        styleSrc: ["'self'", "'unsafe-inline'", "https://fonts.googleapis.com"],
        fontSrc: ["'self'", "data:", "https://fonts.gstatic.com"],
        imgSrc: ["'self'", "data:", "blob:"],
        connectSrc: ["'self'", "ws:", "wss:"],
        objectSrc: ["'none'"],
        frameAncestors: ["'none'"],
        baseUri: ["'self'"],
        formAction: ["'self'"],
        upgradeInsecureRequests: null,
      },
    },
    crossOriginEmbedderPolicy: false,
  }));

  const relayLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 300,
    message: "Limite de requisições do Mobile Relay excedido.",
  });
  const relayLoginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 25,
    message: "Muitas tentativas de login. Aguarde 15 minutos.",
  });

  const RELAY_ALLOWED_ORIGINS = new Set([
    "http://localhost",
    "https://localhost",
    "capacitor://localhost",
    "ionic://localhost",
    "http://localhost:5174",
  ]);
  app.use("/api/license/relay", (req, res, next) => {
    const origin = String(req.headers.origin || "").trim();
    if (origin) {
      let allowed = false;
      try {
        const parsed = new URL(origin);
        const normalized = `${parsed.protocol}//${parsed.host}`.toLowerCase();
        const reqHost = String(req.headers.host || "").trim().toLowerCase();
        allowed = (reqHost && parsed.host.toLowerCase() === reqHost) || RELAY_ALLOWED_ORIGINS.has(normalized);
      } catch {
        allowed = false;
      }
      if (allowed) {
        res.setHeader("Access-Control-Allow-Origin", origin);
        res.setHeader("Vary", "Origin");
        res.setHeader("Access-Control-Allow-Methods", "GET, POST, PUT, PATCH, DELETE, OPTIONS");
        res.setHeader("Access-Control-Allow-Headers", "Authorization, Content-Type, Accept");
      }
    }
    if (req.method === "OPTIONS") {
      return res.status(204).end();
    }
    next();
  });

  // Rotas do Cloud Relay montadas ANTES do express.json() para preservar corpo bruto/binário
  app.get("/api/license/relay/bases", relayLimiter, (_req, res) => {
    res.json({ bases: relay.listPublicBases() });
  });
  app.post(
    "/api/license/relay/:slug/api/login",
    relayLoginLimiter,
    express.raw({ type: "*/*", limit: "64kb" }),
    (req, res) => relay.proxyHttpRequest(req.params.slug, req, res)
  );
  app.all(
    "/api/license/relay/:slug/api/*",
    relayLimiter,
    express.raw({ type: "*/*", limit: "600kb" }),
    (req, res) => relay.proxyHttpRequest(req.params.slug, req, res)
  );

  // Mobile App PWA embarcado em /api/license/app (já exposto pelo Funnel sem mexer na VM)
  const mobileAppDir = path.join(__dirname, "public", "app");
  app.use("/api/license/app", express.static(mobileAppDir));
  app.get(["/api/license/app", "/api/license/app/*"], (_req, res, next) => {
    res.sendFile(path.join(mobileAppDir, "index.html"), (err) => {
      if (err) next();
    });
  });

  app.use(express.json({ limit: "512kb" }));

  const loginLimiter = createRateLimiter({
    windowMs: 15 * 60 * 1000,
    max: 15,
    message: "Muitas tentativas de login a partir deste IP. Aguarde 15 minutos.",
  });

  const validateLimiter = createRateLimiter({
    windowMs: 60 * 1000,
    max: 120,
    message: "Limite de validações por minuto excedido.",
  });

  // =========================================================================
  // ROTAS PÚBLICAS (expostas via Tailscale Funnel em /api/license)
  // =========================================================================
  app.get("/api/license/health", (_req, res) => {
    res.json({ ok: true, service: "idpulse-license-server", version: SERVER_VERSION, ts: new Date().toISOString() });
  });

  app.get("/api/license/public-key", (_req, res) => {
    res.json({ publicKey: publicKeyPem });
  });

  app.post("/api/license/validate", validateLimiter, (req, res) => {
    const rawKey = typeof req.body?.licenseKey === "string" ? req.body.licenseKey.trim().toUpperCase() : "";
    const product = typeof req.body?.product === "string" && req.body.product.trim()
      ? req.body.product.trim().toLowerCase()
      : "idpulse";
    const machineId = typeof req.body?.machineId === "string" ? req.body.machineId.trim().slice(0, 128) : "";
    const hostname = typeof req.body?.hostname === "string" ? req.body.hostname.trim().slice(0, 120) : "";
    const appVersion = typeof req.body?.appVersion === "string" ? req.body.appVersion.trim().slice(0, 40) : "";
    const clientIp = getClientIp(req);

    if (!rawKey) {
      return res.status(400).json({ valid: false, status: "invalid", message: "Informe a chave de licença." });
    }

    const row = store.get("SELECT * FROM licenses WHERE UPPER(license_key) = ?", [rawKey]);
    if (!row) {
      recordAudit("cliente", "CHAVE_INVALIDA", rawKey.slice(0, 40), `Produto: ${product}`, clientIp, { throttleMs: 60000 });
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
        recordAudit(
          "cliente",
          "MACHINE_MISMATCH",
          lic.clientName,
          `Chave ${lic.licenseKey} • Host ${hostname || "--"}`,
          clientIp,
          { throttleMs: 60000 }
        );
      }
    }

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
    bumpDailyTelemetry({ addValidation: true });
    res.json({ valid: isUsable, ...signed });
  });

  // Sincronização de inventário + fila de comandos remotos assinados (Ed25519)
  app.post("/api/license/remote/sync", validateLimiter, (req, res) => {
    const rawKey = typeof req.body?.licenseKey === "string" ? req.body.licenseKey.trim().toUpperCase() : "";
    const product = typeof req.body?.product === "string" && req.body.product.trim()
      ? req.body.product.trim().toLowerCase()
      : "idpulse";
    const machineId = typeof req.body?.machineId === "string" ? req.body.machineId.trim().slice(0, 128) : "";
    const clientIp = getClientIp(req);

    if (!rawKey) {
      return res.status(400).json({ ok: false, error: "Informe a chave de licença." });
    }

    const row = store.get("SELECT * FROM licenses WHERE UPPER(license_key) = ?", [rawKey]);
    if (!row) {
      return res.status(404).json({ ok: false, error: "Licença não encontrada." });
    }
    const lic = formatLicenseRow(row);
    if (lic.product.toLowerCase() !== product) {
      return res.status(403).json({ ok: false, error: "Produto incompatível." });
    }
    if (lic.status === "disabled") {
      return res.status(403).json({ ok: false, error: "Licença desativada." });
    }
    if (lic.expiresAt && /^\d{4}-\d{2}-\d{2}$/.test(lic.expiresAt)) {
      if (Date.now() > new Date(`${lic.expiresAt}T23:59:59.999Z`).getTime()) {
        return res.status(403).json({ ok: false, error: "Licença vencida." });
      }
    }
    if (lic.machineLocked && lic.machineId && machineId && lic.machineId !== machineId) {
      recordAudit("cliente", "MACHINE_MISMATCH", lic.clientName, "Tentativa de sync remoto de outro PC", clientIp, { throttleMs: 60000 });
      return res.status(403).json({ ok: false, error: "Machine ID divergente." });
    }

    const nowIso = new Date().toISOString();

    // 1. Processa ACKs enviados pelo cliente e remove senhas em trânsito do registro
    const acks = Array.isArray(req.body?.acks) ? req.body.acks.slice(0, 50) : [];
    for (const ack of acks) {
      const uid = String(ack?.commandUid || "").trim();
      if (!uid) continue;
      const cmdRow = store.get(
        "SELECT * FROM remote_commands WHERE command_uid = ? AND license_id = ?",
        [uid, lic.id]
      );
      if (!cmdRow) continue;
      const ok = Boolean(ack.ok);
      const nextStatus = ok ? "acked" : "failed";
      const resultMsg = String(ack.message || "").trim().slice(0, 260);
      let redactedJson = cmdRow.payload_json;
      try {
        redactedJson = JSON.stringify(redactCommandPayload(JSON.parse(cmdRow.payload_json || "{}")));
      } catch { /* ignore */ }
      store.run(
        `UPDATE remote_commands
         SET status = ?, result_message = ?, acked_at = ?, payload_json = ?
         WHERE id = ?`,
        [nextStatus, resultMsg, nowIso, redactedJson, cmdRow.id]
      );
      recordAudit(
        "cliente",
        ok ? "REMOTE_CMD_ACK" : "REMOTE_CMD_FAILED",
        lic.clientName,
        `${uid} (${cmdRow.action})${resultMsg ? ` • ${resultMsg}` : ""}`,
        clientIp
      );
    }

    // 2. Atualiza snapshot de inventário (sem nunca persistir senhas)
    if (req.body?.inventory && typeof req.body.inventory === "object") {
      const sanitized = sanitizeInventory(req.body.inventory);
      store.run(
        "UPDATE licenses SET inventory_json = ?, inventory_updated_at = ?, last_seen_at = ?, last_ip = ? WHERE id = ?",
        [JSON.stringify(sanitized), nowIso, nowIso, clientIp, lic.id]
      );
    }

    // 3. Retorna até 20 comandos pendentes assinados com Ed25519
    const pendingRows = store.all(
      "SELECT * FROM remote_commands WHERE license_id = ? AND status = 'pending' ORDER BY id ASC LIMIT 20",
      [lic.id]
    );
    const commands = pendingRows.map((r) => {
      let payload = {};
      try { payload = JSON.parse(r.payload_json || "{}"); } catch { /* ignore */ }
      const payloadStr = JSON.stringify({
        commandUid: r.command_uid,
        licenseKey: lic.licenseKey,
        action: r.action,
        payload,
        issuedAt: r.issued_at,
      });
      return {
        commandUid: r.command_uid,
        action: r.action,
        payload,
        payloadStr,
        signature: r.signature,
        issuedAt: r.issued_at,
      };
    });

    res.json({ ok: true, commands });
  });

  // =========================================================================
  // ROTAS ADMIN (acessadas só pela rede privada / Tailscale)
  // =========================================================================
  app.post("/api/admin/login", loginLimiter, (req, res) => {
    const u = String(req.body?.username || "").trim();
    const p = String(req.body?.password || "");
    const ip = getClientIp(req);

    const lock = checkLoginLock(u);
    if (lock.locked) {
      res.setHeader("Retry-After", String(lock.retryAfterSec));
      return res.status(429).json({
        error: "Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.",
      });
    }

    if (!safeEqual(u, adminUser) || !safeEqual(p, adminPass)) {
      const fail = recordLoginFail(u);
      if (fail.justLocked) {
        recordAudit(u || "anon", "BRUTEFORCE_BLOQUEADO", u || "admin", `Bloqueado após ${fail.count} falhas`, ip);
        res.setHeader("Retry-After", String(fail.retryAfterSec));
        return res.status(429).json({
          error: "Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.",
        });
      }
      recordAudit(u || "anon", "LOGIN_FALHO", "painel", `Tentativa #${fail.count}`, ip);
      return res.status(401).json({ error: "Usuário ou senha incorretos" });
    }

    loginFailures.delete(u.toLowerCase());
    recordAudit(u, "LOGIN_OK", "painel", "Acesso concedido", ip);
    res.json({ token: signAdminToken(u), username: u });
  });

  app.post("/api/admin/logout", adminRequired, (req, res) => {
    pruneRevokedJtis();
    if (req.admin?.jti) {
      revokedJtis.set(req.admin.jti, req.admin.exp);
    }
    recordAudit(req.admin.u, "LOGOUT", "painel", "Sessão encerrada", getClientIp(req));
    res.json({ success: true });
  });

  app.post("/api/admin/refresh", adminRequired, (req, res) => {
    res.json({ token: signAdminToken(req.admin.u), username: req.admin.u });
  });

  app.get("/api/admin/meta", adminRequired, (_req, res) => {
    const allLicenses = store.all("SELECT * FROM licenses ORDER BY created_at DESC").map(formatLicenseRow);
    const products = Array.from(new Set(allLicenses.map((l) => l.product).filter(Boolean))).sort();
    const telemetry = store.all("SELECT day, validations, mrr_snapshot FROM daily_telemetry ORDER BY day DESC LIMIT 30").reverse();
    const pendingCommandsCount = Number(store.get("SELECT COUNT(*) AS cnt FROM remote_commands WHERE status = 'pending'")?.cnt) || 0;
    const ackedCommandsCount = Number(store.get("SELECT COUNT(*) AS cnt FROM remote_commands WHERE status = 'acked'")?.cnt) || 0;
    const failedCommandsCount = Number(store.get("SELECT COUNT(*) AS cnt FROM remote_commands WHERE status = 'failed'")?.cnt) || 0;
    const totalManagedDevices = allLicenses.reduce((sum, l) => sum + (l.inventorySummary?.devices || 0), 0);
    const mrrTotal = allLicenses.filter((l) => l.status !== "disabled").reduce((sum, l) => sum + (l.monthlyPrice || 0), 0);
    const legacyRelayNoiseCount = Number(
      store.get("SELECT COUNT(*) AS cnt FROM license_audit_logs WHERE UPPER(action) = 'RELAY_CONECTADO'")?.cnt
    ) || 0;
    const relaySummary = relay.getRelaySummary();
    res.json({
      publicKey: publicKeyPem,
      graceDays,
      defaultFeatures: DEFAULT_FEATURES,
      serverVersion: SERVER_VERSION,
      uptimeSec: Math.floor((Date.now() - startedAt) / 1000),
      products,
      legacyRelayNoiseCount,
      relaySummary,
      stats: {
        ...computeStats(allLicenses),
        mrrTotal,
        pendingCommandsCount,
        ackedCommandsCount,
        failedCommandsCount,
        totalManagedDevices,
      },
      telemetry,
    });
  });

  app.get("/api/admin/licenses", adminRequired, (_req, res) => {
    const rows = store.all("SELECT * FROM licenses ORDER BY created_at DESC");
    res.json({ licenses: rows.map(enrichLicense) });
  });

  app.get("/api/admin/licenses/export.csv", adminRequired, (_req, res) => {
    const rows = store.all("SELECT * FROM licenses ORDER BY created_at DESC").map(formatLicenseRow);
    const featureKeys = Object.keys(DEFAULT_FEATURES);
    const headers = [
      "ID",
      "Cliente",
      "Chave",
      "Produto",
      "Status",
      "Contato",
      "Validade",
      "Trava PC",
      "Machine ID",
      "Max Condominios",
      "Max Usuarios",
      "Ultimo Acesso",
      "Hostname",
      "Versao",
      "IP",
      "Modulos Ativos",
      "Mensagem",
      "Observacoes",
    ];
    const lines = [headers.map(csvCell).join(";")];
    for (const l of rows) {
      const activeMods = featureKeys.filter((k) => l.features[k]).join(", ");
      lines.push([
        l.id,
        l.clientName,
        l.licenseKey,
        l.product,
        l.status,
        l.contact,
        l.expiresAt || "Vitalicia",
        l.machineLocked ? "Sim" : "Nao",
        l.machineId,
        l.limits.maxCondos,
        l.limits.maxUsers,
        l.lastSeenAt,
        l.lastHostname,
        l.lastVersion,
        l.lastIp,
        activeMods,
        l.message,
        l.notes,
      ].map(csvCell).join(";"));
    }
    const csv = "\uFEFF" + lines.join("\r\n");
    const filename = `licencas_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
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
    const monthlyPrice = Math.max(0, Number(body.monthlyPrice) || 0);
    const planName = String(body.planName || "").trim().slice(0, 60);
    const notes = String(body.notes || "").trim().slice(0, 500);
    const nowIso = new Date().toISOString();

    const exists = store.get("SELECT id FROM licenses WHERE UPPER(license_key) = ?", [licenseKey]);
    if (exists) {
      return res.status(409).json({ error: "Já existe uma licença com esta chave." });
    }

    store.run(
      `INSERT INTO licenses (
        license_key, product, client_name, contact, status, message, expires_at,
        machine_id, machine_locked, features_json, max_condos, max_users, monthly_price, plan_name, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, '', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        licenseKey, product, clientName, contact, status, message, expiresAt,
        machineLocked, JSON.stringify(features), maxCondos, maxUsers, monthlyPrice, planName, notes, nowIso, nowIso,
      ]
    );

    const created = store.get("SELECT * FROM licenses WHERE license_key = ?", [licenseKey]);
    bumpDailyTelemetry({ addValidation: false });
    recordAudit(req.admin.u, "CRIAR_LICENCA", clientName, `Chave ${licenseKey} • Produto ${product} • Status ${status}`, getClientIp(req));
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
    const monthlyPrice = body.monthlyPrice !== undefined
      ? Math.max(0, Number(body.monthlyPrice) || 0)
      : prev.monthlyPrice;
    const planName = body.planName !== undefined
      ? String(body.planName || "").trim().slice(0, 60)
      : prev.planName;
    const notes = body.notes !== undefined ? String(body.notes || "").trim().slice(0, 500) : prev.notes;
    const nowIso = new Date().toISOString();

    store.run(
      `UPDATE licenses
       SET product = ?, client_name = ?, contact = ?, status = ?, message = ?, expires_at = ?,
           machine_locked = ?, features_json = ?, max_condos = ?, max_users = ?, monthly_price = ?, plan_name = ?, notes = ?, updated_at = ?
       WHERE id = ?`,
      [
        product, clientName, contact, status, message, expiresAt,
        machineLocked, JSON.stringify(features), maxCondos, maxUsers, monthlyPrice, planName, notes, nowIso, id,
      ]
    );

    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (status === "disabled") {
      relay.disconnectLicense(id, "Licença desativada");
    }
    bumpDailyTelemetry({ addValidation: false });
    const isQuickStatus = body.status !== undefined && body.status !== prev.status && Object.keys(body).length <= 2;
    const action = isQuickStatus ? "STATUS_ALTERADO" : "EDITAR_LICENCA";
    const details = status !== prev.status
      ? `Status: ${prev.status} -> ${status}`
      : `Privilégios/dados atualizados (${Object.values(features).filter(Boolean).length}/${Object.keys(DEFAULT_FEATURES).length} módulos)`;
    recordAudit(req.admin.u, action, clientName, details, getClientIp(req));
    res.json({ success: true, license: enrichLicense(updated) });
  });

  app.patch("/api/admin/licenses/:id/relay", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    const enabled = Boolean(req.body?.enabled);
    store.run(
      "UPDATE licenses SET mobile_relay_enabled = ?, updated_at = ? WHERE id = ?",
      [enabled ? 1 : 0, new Date().toISOString(), id]
    );
    if (!enabled) {
      relay.disconnectLicense(id, "Relay Mobile bloqueado pelo administrador");
    }
    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    recordAudit(
      req.admin.u,
      enabled ? "RELAY_MOBILE_LIBERADO" : "RELAY_MOBILE_BLOQUEADO",
      existing.client_name,
      `Chave ${existing.license_key}`,
      getClientIp(req)
    );
    res.json({ success: true, license: enrichLicense(updated) });
  });

  app.post("/api/admin/licenses/:id/reset-machine", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    store.run("UPDATE licenses SET machine_id = '', updated_at = ? WHERE id = ?", [new Date().toISOString(), id]);
    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    recordAudit(req.admin.u, "RESET_MAQUINA", existing.client_name, `Chave ${existing.license_key}`, getClientIp(req));
    res.json({ success: true, license: formatLicenseRow(updated) });
  });

  app.post("/api/admin/licenses/:id/regenerate-key", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    const prev = formatLicenseRow(existing);
    const prefix = prev.product === "idpulse" ? "IDP" : prev.product.slice(0, 3);
    let newKey = generateLicenseKey(prefix);
    for (let i = 0; i < 5 && store.get("SELECT id FROM licenses WHERE UPPER(license_key) = ?", [newKey]); i++) {
      newKey = generateLicenseKey(prefix);
    }
    const resetMachine = req.body?.resetMachine !== false;
    store.run(
      "UPDATE licenses SET license_key = ?, machine_id = ?, updated_at = ? WHERE id = ?",
      [newKey, resetMachine ? "" : prev.machineId, new Date().toISOString(), id]
    );
    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    recordAudit(
      req.admin.u,
      "REGENERAR_CHAVE",
      prev.clientName,
      `${prev.licenseKey} -> ${newKey}${resetMachine ? " (PC liberado)" : ""}`,
      getClientIp(req)
    );
    res.json({ success: true, license: formatLicenseRow(updated) });
  });

  app.post("/api/admin/licenses/:id/extend", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    const prev = formatLicenseRow(existing);
    const days = parseInt(req.body?.days, 10);
    if (Number.isNaN(days) || days < 0 || days > 3650) {
      return res.status(400).json({ error: "Informe entre 0 (vitalícia) e 3650 dias." });
    }
    const nextExpires = days === 0 ? "" : addDaysIsoDate(prev.expiresAt, days);
    store.run(
      "UPDATE licenses SET expires_at = ?, updated_at = ? WHERE id = ?",
      [nextExpires, new Date().toISOString(), id]
    );
    const updated = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    recordAudit(
      req.admin.u,
      "RENOVAR_VALIDADE",
      prev.clientName,
      days === 0 ? "Definida como vitalícia" : `+${days}d (até ${nextExpires})`,
      getClientIp(req)
    );
    res.json({ success: true, license: formatLicenseRow(updated) });
  });

  app.delete("/api/admin/licenses/:id", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT client_name, license_key FROM licenses WHERE id = ?", [id]);
    relay.disconnectLicense(id, "Licença excluída");
    store.run("DELETE FROM remote_commands WHERE license_id = ?", [id]);
    store.run("DELETE FROM licenses WHERE id = ?", [id]);
    if (existing) {
      recordAudit(req.admin.u, "EXCLUIR_LICENCA", existing.client_name, `Chave ${existing.license_key}`, getClientIp(req));
    }
    bumpDailyTelemetry({ addValidation: false });
    res.json({ success: true });
  });

  // Rotas de Provisionamento Remoto (Admin)
  app.get("/api/admin/commands", adminRequired, (_req, res) => {
    const rows = store.all(
      `SELECT rc.*, l.client_name
       FROM remote_commands rc
       LEFT JOIN licenses l ON l.id = rc.license_id
       ORDER BY rc.id DESC LIMIT 40`
    );
    res.json({ commands: rows.map(formatRemoteCommandRow) });
  });

  app.get("/api/admin/licenses/:id/remote", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    const license = formatLicenseRow(existing);
    const inventory = parseInventoryJson(existing.inventory_json);
    const cmdRows = store.all(
      `SELECT rc.*, l.client_name
       FROM remote_commands rc
       LEFT JOIN licenses l ON l.id = rc.license_id
       WHERE rc.license_id = ?
       ORDER BY rc.id DESC LIMIT 50`,
      [id]
    );
    res.json({
      license,
      inventory,
      inventoryUpdatedAt: license.inventoryUpdatedAt || "",
      commands: cmdRows.map(formatRemoteCommandRow),
    });
  });

  app.post("/api/admin/licenses/:id/commands", adminRequired, (req, res) => {
    const id = Number(req.params.id);
    const existing = store.get("SELECT * FROM licenses WHERE id = ?", [id]);
    if (!existing) return res.status(404).json({ error: "Licença não encontrada." });
    const lic = formatLicenseRow(existing);

    const action = String(req.body?.action || "").trim().toUpperCase();
    if (!VALID_REMOTE_ACTIONS.has(action)) {
      return res.status(400).json({ error: "Ação remota inválida." });
    }
    const validated = validateRemoteCommandPayload(action, req.body?.payload || {});
    if (validated.error) {
      return res.status(400).json({ error: validated.error });
    }

    const commandUid = `CMD-${crypto.randomBytes(3).toString("hex").toUpperCase()}`;
    const issuedAt = new Date().toISOString();
    const payloadStr = JSON.stringify({
      commandUid,
      licenseKey: lic.licenseKey,
      action,
      payload: validated.payload,
      issuedAt,
    });
    const signature = crypto
      .sign(null, Buffer.from(payloadStr, "utf8"), privateKeyPem)
      .toString("base64");

    store.run(
      `INSERT INTO remote_commands (command_uid, license_id, action, payload_json, signature, issued_at, status, created_by, created_at)
       VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)`,
      [commandUid, lic.id, action, JSON.stringify(validated.payload), signature, issuedAt, req.admin.u, issuedAt]
    );

    const targetLabel = validated.payload.name || validated.payload.deviceName || `#${validated.payload.deviceId || ""}`;
    recordAudit(req.admin.u, "REMOTE_CMD_QUEUED", lic.clientName, `${commandUid} • ${action} • ${targetLabel}`, getClientIp(req));
    const createdRow = store.get(
      `SELECT rc.*, l.client_name FROM remote_commands rc LEFT JOIN licenses l ON l.id = rc.license_id WHERE rc.command_uid = ?`,
      [commandUid]
    );
    res.json({ success: true, command: formatRemoteCommandRow(createdRow) });
  });

  app.delete("/api/admin/commands/:commandUid", adminRequired, (req, res) => {
    const uid = String(req.params.commandUid || "").trim();
    const row = store.get(
      `SELECT rc.*, l.client_name FROM remote_commands rc LEFT JOIN licenses l ON l.id = rc.license_id WHERE rc.command_uid = ?`,
      [uid]
    );
    if (!row) return res.status(404).json({ error: "Comando não encontrado." });
    if (row.status !== "pending") {
      return res.status(400).json({ error: "Apenas comandos pendentes podem ser cancelados." });
    }
    store.run("DELETE FROM remote_commands WHERE id = ?", [row.id]);
    recordAudit(req.admin.u, "REMOTE_CMD_CANCELADO", row.client_name || "", `${uid} (${row.action})`, getClientIp(req));
    res.json({ success: true });
  });

  app.get("/api/admin/audit", adminRequired, (req, res) => {
    const limit = Math.min(300, Math.max(10, parseInt(req.query.limit, 10) || 120));
    const action = String(req.query.action || "").trim().toUpperCase();
    const q = String(req.query.q || "").trim().toLowerCase();
    const includeNoise = req.query.includeNoise === "1" || req.query.includeNoise === "true";

    const where = [];
    const params = [];
    if (!includeNoise) {
      where.push("UPPER(action) <> 'RELAY_CONECTADO'");
    }
    if (action) {
      where.push("UPPER(action) = ?");
      params.push(action);
    }
    if (q) {
      const like = `%${q}%`;
      where.push("(LOWER(actor) LIKE ? OR LOWER(target) LIKE ? OR LOWER(details) LIKE ? OR LOWER(ip) LIKE ?)");
      params.push(like, like, like, like);
    }
    params.push(limit);
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const logs = store.all(
      `SELECT id, actor, action, target, details, ip, created_at FROM license_audit_logs ${whereSql} ORDER BY id DESC LIMIT ?`,
      params
    );
    const legacyNoiseCount = Number(
      store.get("SELECT COUNT(*) AS cnt FROM license_audit_logs WHERE UPPER(action) = 'RELAY_CONECTADO'")?.cnt
    ) || 0;
    res.json({ logs, legacyNoiseCount });
  });

  app.delete("/api/admin/audit/relay-noise", adminRequired, (req, res) => {
    const countRow = store.get("SELECT COUNT(*) AS cnt FROM license_audit_logs WHERE UPPER(action) = 'RELAY_CONECTADO'");
    const deleted = Number(countRow?.cnt) || 0;
    if (deleted > 0) {
      store.run("DELETE FROM license_audit_logs WHERE UPPER(action) = 'RELAY_CONECTADO'");
      recordAudit(
        req.admin.u,
        "LIMPEZA_RUIDO_RELAY",
        "license_audit_logs",
        `${deleted} registro(s) legado(s) de RELAY_CONECTADO removido(s)`,
        getClientIp(req)
      );
    }
    res.json({ success: true, deleted });
  });

  app.get("/api/admin/audit/export.csv", adminRequired, (req, res) => {
    const q = String(req.query.q || "").trim().toLowerCase();
    const where = ["UPPER(action) <> 'RELAY_CONECTADO'"];
    const params = [];
    if (q) {
      const like = `%${q}%`;
      where.push("(LOWER(action) LIKE ? OR LOWER(actor) LIKE ? OR LOWER(target) LIKE ? OR LOWER(details) LIKE ? OR LOWER(ip) LIKE ?)");
      params.push(like, like, like, like, like);
    }
    const rows = store.all(
      `SELECT created_at, action, actor, target, details, ip FROM license_audit_logs WHERE ${where.join(" AND ")} ORDER BY id DESC LIMIT 1000`,
      params
    );
    const sevOf = (act) => {
      if (["BRUTEFORCE_BLOQUEADO", "MACHINE_MISMATCH", "REMOTE_CMD_FAILED", "EXCLUIR_LICENCA"].includes(act)) return "Crítico";
      if (["LOGIN_FALHO", "CHAVE_INVALIDA", "STATUS_ALTERADO", "REGENERAR_CHAVE", "REMOTE_CMD_CANCELADO", "RELAY_CONFLITO_2PC", "RELAY_MACHINE_MISMATCH", "RELAY_AUTH_FALHA"].includes(act)) return "Aviso";
      return "Info";
    };
    const lines = [["Data/Hora", "Severidade", "Evento", "Ator", "Alvo", "Detalhes", "IP"].map(csvCell).join(";")];
    for (const r of rows) {
      lines.push([r.created_at, sevOf(r.action), r.action, r.actor, r.target, r.details, r.ip].map(csvCell).join(";"));
    }
    const csv = "\uFEFF" + lines.join("\r\n");
    const filename = `auditoria_idpulse_${new Date().toISOString().slice(0, 10)}.csv`;
    res.setHeader("Content-Type", "text/csv; charset=utf-8");
    res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
    res.send(csv);
  });

  app.get("/api/admin/backups", adminRequired, (_req, res) => {
    res.json({ backups: listDbBackups() });
  });

  app.post("/api/admin/backups/run", adminRequired, (req, res) => {
    try {
      const backup = runDbBackup(true);
      recordAudit(req.admin.u, "BACKUP_MANUAL", backup.filename, `${backup.sizeKb} KB`, getClientIp(req));
      res.json({ success: true, backup, backups: listDbBackups() });
    } catch (err) {
      console.error("[Backup] Erro:", err.message);
      res.status(500).json({ error: "Falha ao gerar backup do banco de licenças." });
    }
  });

  app.get("/api/admin/backups/download", adminRequired, (_req, res) => {
    try {
      store.persist();
      if (!fs.existsSync(store.dbPath)) {
        return res.status(404).json({ error: "Arquivo de banco não encontrado." });
      }
      const filename = `licenses_${new Date().toISOString().slice(0, 10)}.db`;
      res.setHeader("Content-Type", "application/octet-stream");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      res.sendFile(store.dbPath);
    } catch (err) {
      console.error("[Backup] Download erro:", err.message);
      res.status(500).json({ error: "Falha ao baixar backup." });
    }
  });

  // Nenhuma rota /api/license/* desconhecida deve cair no HTML do Painel Admin
  app.use("/api/license", (_req, res) => {
    res.status(404).json({ error: "Rota de licença/relay não encontrada." });
  });

  // Painel Web Admin estático
  app.use(express.static(path.join(__dirname, "public")));
  app.get("*", (_req, res) => {
    res.sendFile(path.join(__dirname, "public", "index.html"));
  });

  return {
    app,
    store,
    publicKeyPem,
    privateKeyPem,
    runDbBackup,
    listDbBackups,
    relay,
    attachRelay: (httpServer) => relay.attachWebSocketServer(httpServer),
  };
}

if (require.main === module) {
  const PORT = Number(process.env.PORT) || 4000;
  const HOST = process.env.HOST || "0.0.0.0";
  createLicenseServer()
    .then(({ app, store, runDbBackup, attachRelay, relay }) => {
      try { runDbBackup(false); } catch (err) { console.warn("[Backup] Aviso inicial:", err.message); }
      const backupTimer = setInterval(() => {
        try { runDbBackup(false); } catch (err) { console.warn("[Backup] Aviso:", err.message); }
      }, 6 * 60 * 60 * 1000);

      const srv = app.listen(PORT, HOST, () => {
        console.log(`\n🔐 ID Pulse License Server v${SERVER_VERSION} rodando em http://${HOST}:${PORT}`);
        console.log(`   API Pública (Funnel): /api/license/validate`);
        console.log(`   App Mobile (Relay):   /api/license/app/`);
        console.log(`   Painel Admin: http://localhost:${PORT}\n`);
      });
      attachRelay(srv);
      const shutdown = () => {
        clearInterval(backupTimer);
        relay.closeAll();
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
