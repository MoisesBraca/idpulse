const { logAudit } = require("./audit");

const MAX_FAILURES = 10;
const WINDOW_MS = 15 * 60 * 1000;
const SECURITY_LOG_COOLDOWN_MS = 60 * 1000;

const DEV_LOCAL_ORIGINS = new Set([
  "http://localhost:5173",
  "http://localhost:3001",
  "http://127.0.0.1:3001",
  "http://127.0.0.1:5173",
]);

const MOBILE_ORIGINS = new Set([
  "capacitor://localhost",
  "ionic://localhost",
  "https://localhost",
  "http://localhost",
]);

const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const JPEG_MAGIC = Buffer.from([0xff, 0xd8, 0xff]);
const MAX_LOGO_BYTES = Math.floor(1.5 * 1024 * 1024);

const loginFailures = new Map();
const userSockets = new Map();
const securityLogLastAt = new Map();

function getConfiguredCorsOrigins() {
  return String(process.env.CORS_ORIGIN || "")
    .split(",")
    .map((s) => s.trim().toLowerCase().replace(/\/+$/, ""))
    .filter(Boolean);
}

/**
 * Valida se o header Origin é permitido para CORS / WebSocket.
 * - Sem Origin: permitido (apps nativos, Electron interno, curl).
 * - Same-origin (url.host === req.headers.host): cobre LAN, localhost e Tailscale (100.x.y.z / *.ts.net).
 * - Origens de dev/Electron e mobile (Capacitor/Ionic) quando ALLOW_MOBILE_ORIGINS !== "false".
 * - Origens extras definidas em CORS_ORIGIN.
 */
function isOriginAllowed(origin, req) {
  if (!origin) return true;
  if (typeof origin !== "string") return false;

  let parsed;
  try {
    parsed = new URL(origin);
  } catch {
    return false;
  }

  const normalized = `${parsed.protocol}//${parsed.host}`.toLowerCase();
  const reqHost = String(req?.headers?.host || "").trim().toLowerCase();

  if (reqHost && parsed.host.toLowerCase() === reqHost) {
    return true;
  }
  if (DEV_LOCAL_ORIGINS.has(normalized)) {
    return true;
  }
  if (process.env.ALLOW_MOBILE_ORIGINS !== "false" && MOBILE_ORIGINS.has(normalized)) {
    return true;
  }
  const extraOrigins = getConfiguredCorsOrigins();
  if (extraOrigins.includes(normalized)) {
    return true;
  }

  return false;
}

const INTERNAL_ERROR_PATTERNS = [
  /[a-zA-Z]:\\/,
  /\/(home|usr|var|etc|tmp|Users)\//,
  /SQLITE_/i,
  /\bENOENT\b/i,
  /\bECONNREFUSED\b/i,
  /\bEACCES\b/i,
  /\bsyntax error\b/i,
  /\bat\s+[^\s]+\s*\(/,
];

/**
 * Evita expor detalhes internos (caminhos de disco, stack traces, SQLite) ao cliente.
 */
function safeErrorMessage(err, fallback = "Erro interno do servidor", options = {}) {
  if (!err) return fallback;
  const raw = typeof err === "string" ? err : String(err.message || "");
  const clean = raw.replace(/[\r\n]+/g, " ").trim();
  if (!clean) return fallback;
  if (options.expose === true || err.expose === true) {
    return clean.slice(0, 180);
  }
  if (clean.length > 180) return fallback;
  for (const pattern of INTERNAL_ERROR_PATTERNS) {
    if (pattern.test(clean)) return fallback;
  }
  return clean;
}

/**
 * Valida logo enviada em base64 (formato, tamanho <= 1,5 MB e magic bytes PNG/JPEG/WEBP).
 */
function validateLogoBase64(value) {
  if (typeof value !== "string") {
    const err = new Error("Logo inválida. Envie uma imagem PNG, JPEG ou WEBP válida (máx. 1,5 MB).");
    err.statusCode = 400;
    throw err;
  }
  const trimmed = value.trim();
  if (!trimmed) return "";

  const match = trimmed.match(/^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i);
  if (!match) {
    const err = new Error("Logo inválida. Envie uma imagem PNG, JPEG ou WEBP válida (máx. 1,5 MB).");
    err.statusCode = 400;
    throw err;
  }

  const declared = match[1].toLowerCase();
  const base64Body = match[2].replace(/\s+/g, "");
  const buf = Buffer.from(base64Body, "base64");

  if (buf.length < 12 || buf.length > MAX_LOGO_BYTES) {
    const err = new Error("Logo inválida. Envie uma imagem PNG, JPEG ou WEBP válida (máx. 1,5 MB).");
    err.statusCode = 400;
    throw err;
  }

  const isPng = buf.subarray(0, 8).equals(PNG_MAGIC);
  const isJpeg = buf.subarray(0, 3).equals(JPEG_MAGIC);
  const isWebp = buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WEBP";

  const matchesDeclared =
    (declared === "png" && isPng) ||
    ((declared === "jpeg" || declared === "jpg") && isJpeg) ||
    (declared === "webp" && isWebp);

  if (!matchesDeclared) {
    const err = new Error("Logo inválida. Envie uma imagem PNG, JPEG ou WEBP válida (máx. 1,5 MB).");
    err.statusCode = 400;
    throw err;
  }

  return trimmed;
}

function normalizeAccountKey(username) {
  return String(username || "").trim().toLowerCase();
}

function pruneAccountFailures(key, now) {
  const list = loginFailures.get(key);
  if (!list) return [];
  const cutoff = now - WINDOW_MS;
  const fresh = list.filter((ts) => ts > cutoff);
  if (fresh.length === 0) {
    loginFailures.delete(key);
  } else {
    loginFailures.set(key, fresh);
  }
  return fresh;
}

function checkAccountLockout(username) {
  const key = normalizeAccountKey(username);
  if (!key) return { locked: false, retryAfterSec: 0 };
  const now = Date.now();
  const fresh = pruneAccountFailures(key, now);
  if (fresh.length < MAX_FAILURES) {
    return { locked: false, retryAfterSec: 0 };
  }
  const oldestRelevant = fresh[fresh.length - MAX_FAILURES];
  const retryAfterSec = Math.max(1, Math.ceil((oldestRelevant + WINDOW_MS - now) / 1000));
  return { locked: true, retryAfterSec };
}

function recordLoginFailure(username) {
  const key = normalizeAccountKey(username);
  if (!key) return { count: 0, justLocked: false, locked: false, retryAfterSec: 0 };
  const now = Date.now();
  const fresh = pruneAccountFailures(key, now);
  const wasLocked = fresh.length >= MAX_FAILURES;
  fresh.push(now);
  loginFailures.set(key, fresh);
  const locked = fresh.length >= MAX_FAILURES;
  const retryAfterSec = locked
    ? Math.max(1, Math.ceil((fresh[fresh.length - MAX_FAILURES] + WINDOW_MS - now) / 1000))
    : 0;
  return {
    count: fresh.length,
    justLocked: !wasLocked && locked,
    locked,
    retryAfterSec,
  };
}

function clearLoginFailures(username) {
  const key = normalizeAccountKey(username);
  if (key) loginFailures.delete(key);
}

function _resetLockoutsForTest() {
  loginFailures.clear();
  securityLogLastAt.clear();
}

function registerUserSocket(userId, closeFn) {
  const id = Number(userId);
  if (!Number.isFinite(id) || typeof closeFn !== "function") {
    return () => {};
  }
  let set = userSockets.get(id);
  if (!set) {
    set = new Set();
    userSockets.set(id, set);
  }
  set.add(closeFn);
  return () => {
    const cur = userSockets.get(id);
    if (!cur) return;
    cur.delete(closeFn);
    if (cur.size === 0) {
      userSockets.delete(id);
    }
  };
}

function closeUserWebSockets(userId) {
  const id = Number(userId);
  const set = userSockets.get(id);
  if (!set) return 0;
  const callbacks = Array.from(set);
  userSockets.delete(id);
  for (const fn of callbacks) {
    try {
      fn();
    } catch { /* ignora erro ao fechar socket */ }
  }
  return callbacks.length;
}

async function logSecurityEvent(db, req, action, target = "", details = "", options = {}) {
  try {
    const key = `${action}:${target || ""}`;
    const now = Date.now();
    const skipThrottle = action === "BRUTEFORCE_BLOQUEADO" || options.skipThrottle === true;
    if (!skipThrottle) {
      const last = securityLogLastAt.get(key) || 0;
      if (now - last < SECURITY_LOG_COOLDOWN_MS) {
        return;
      }
      securityLogLastAt.set(key, now);
    }

    await logAudit(req, action, target, details);

    if (options.notifyTelegram) {
      const { notifySecurityTelegram } = require("./telegram");
      if (typeof notifySecurityTelegram === "function") {
        Promise.resolve(notifySecurityTelegram(db, action, `${target ? `${target} — ` : ""}${details}`)).catch(() => {});
      }
    }
  } catch { /* nunca interrompe o fluxo principal */ }
}

module.exports = {
  isOriginAllowed,
  safeErrorMessage,
  validateLogoBase64,
  checkAccountLockout,
  recordLoginFailure,
  clearLoginFailures,
  _resetLockoutsForTest,
  registerUserSocket,
  closeUserWebSockets,
  logSecurityEvent,
};
