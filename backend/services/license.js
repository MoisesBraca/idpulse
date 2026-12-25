const axios = require("axios");
const crypto = require("crypto");
const os = require("os");
const { upsertSetting } = require("./telegram");

const DEFAULT_LICENSE_SERVER_URL =
  process.env.LICENSE_SERVER_URL || "https://painel.taild919a9.ts.net/api/license";

const ALL_FEATURES = {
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

const LICENSE_SETTINGS_KEYS = [
  "license_key",
  "license_server_url",
  "license_public_key",
  "license_machine_id",
  "license_cached_payload",
  "license_cached_signature",
  "license_last_verified_at",
];

let licenseState = {
  enforced: process.env.LICENSE_ENFORCE === "true",
  configured: false,
  active: process.env.LICENSE_ENFORCE !== "true",
  status: process.env.LICENSE_ENFORCE === "true" ? "unlicensed" : "unmanaged",
  clientName: "",
  licenseKeyMasked: "",
  message: "",
  expiresAt: null,
  validUntil: null,
  lastSyncAt: null,
  offlineMode: false,
  serverUrl: DEFAULT_LICENSE_SERVER_URL,
  features: { ...ALL_FEATURES },
  limits: { maxCondos: 0, maxUsers: 0 },
};

function maskKey(key) {
  const s = String(key || "").trim();
  if (s.length <= 8) return s ? "••••" : "";
  return `${s.slice(0, 4)}-••••-••••-${s.slice(-4)}`;
}

function normalizeFeatures(raw) {
  const src = raw && typeof raw === "object" ? raw : {};
  const out = {};
  for (const k of Object.keys(ALL_FEATURES)) {
    out[k] = src[k] !== undefined ? Boolean(src[k]) : true;
  }
  return out;
}

function normalizeLimits(raw) {
  return {
    maxCondos: Math.max(0, Number(raw?.maxCondos) || 0),
    maxUsers: Math.max(0, Number(raw?.maxUsers) || 0),
  };
}

function computeHardwareFingerprint() {
  const ifaces = os.networkInterfaces();
  const macs = [];
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (!iface.internal && iface.mac && iface.mac !== "00:00:00:00:00:00") {
        macs.push(iface.mac.toLowerCase());
      }
    }
  }
  macs.sort();
  const seed = `${os.hostname()}|${os.platform()}|${os.arch()}|${macs[0] || "nomac"}`;
  return crypto.createHash("sha256").update(seed).digest("hex").slice(0, 32);
}

async function readLicenseSettings(db) {
  try {
    const placeholders = LICENSE_SETTINGS_KEYS.map((_, i) => `$${i + 1}`).join(",");
    const res = await db.query(
      `SELECT key, value FROM settings WHERE key IN (${placeholders})`,
      LICENSE_SETTINGS_KEYS
    );
    const map = {};
    for (const r of res.rows) map[r.key] = r.value;
    return map;
  } catch {
    return {};
  }
}

async function getOrCreateMachineId(db, settingsMap) {
  if (settingsMap.license_machine_id) return settingsMap.license_machine_id;
  const fp = computeHardwareFingerprint();
  try {
    await upsertSetting(db, "license_machine_id", fp);
  } catch { /* ignore */ }
  return fp;
}

function verifySignedPayload(payloadStr, signatureB64, publicKeyPem) {
  if (!payloadStr || !signatureB64 || !publicKeyPem) return false;
  try {
    return crypto.verify(
      null,
      Buffer.from(payloadStr, "utf8"),
      publicKeyPem,
      Buffer.from(signatureB64, "base64")
    );
  } catch {
    return false;
  }
}

function getAppVersionSafe() {
  if (process.env.APP_VERSION) return process.env.APP_VERSION;
  try {
    return require("../../package.json").version || "";
  } catch {
    return "";
  }
}

function applyPayloadToState(payload, { serverUrl, offlineMode = false, enforced = true }) {
  const st = String(payload?.status || "disabled");
  const isUsable = st === "active" || st === "warning";
  licenseState = {
    enforced,
    configured: true,
    active: isUsable,
    status: st,
    clientName: payload?.clientName || "",
    licenseKeyMasked: maskKey(payload?.licenseKey),
    message: payload?.message || "",
    expiresAt: payload?.expiresAt || null,
    validUntil: payload?.validUntil || null,
    lastSyncAt: offlineMode ? licenseState.lastSyncAt : new Date().toISOString(),
    offlineMode,
    serverUrl,
    features: normalizeFeatures(payload?.features),
    limits: normalizeLimits(payload?.limits),
  };
  return getLicenseState();
}

function evaluateCachedLicense(settingsMap, machineId, serverUrl) {
  const payloadStr = settingsMap.license_cached_payload;
  const sig = settingsMap.license_cached_signature;
  const pubKey = process.env.LICENSE_PUBLIC_KEY || settingsMap.license_public_key || "";
  const lastVerifiedMs = Number(settingsMap.license_last_verified_at) || 0;

  if (!payloadStr || !sig || !pubKey) {
    return null;
  }
  if (!verifySignedPayload(payloadStr, sig, pubKey)) {
    return {
      ok: false,
      status: "tampered",
      message: "Assinatura da licença local inválida. Conecte-se à internet para revalidar.",
    };
  }

  let payload;
  try {
    payload = JSON.parse(payloadStr);
  } catch {
    return null;
  }

  // Proteção contra retrocesso do relógio do sistema (> 10 min para trás)
  if (lastVerifiedMs > 0 && Date.now() < lastVerifiedMs - 10 * 60 * 1000) {
    return {
      ok: false,
      status: "clock_tampered",
      message: "Data/hora do computador foi alterada para o passado. Ajuste o relógio e revalide a licença.",
    };
  }

  if (payload.machineId && payload.machineId !== machineId) {
    return {
      ok: false,
      status: "machine_mismatch",
      message: "Esta licença pertence a outro computador.",
    };
  }

  const validUntilMs = payload.validUntil ? new Date(payload.validUntil).getTime() : 0;
  if (!validUntilMs || Date.now() > validUntilMs) {
    return {
      ok: false,
      status: "offline_expired",
      message: "Período de tolerância offline (3 dias) expirou. Conecte-se à internet para revalidar a licença.",
    };
  }

  return { ok: true, payload, serverUrl };
}

async function syncLicenseWithServer(db, opts = {}) {
  const settingsMap = await readLicenseSettings(db);
  const envEnforced = process.env.LICENSE_ENFORCE === "true";
  const licenseKey = (opts.licenseKey !== undefined ? String(opts.licenseKey) : (settingsMap.license_key || "")).trim().toUpperCase();
  const serverUrl = (opts.serverUrl || settingsMap.license_server_url || DEFAULT_LICENSE_SERVER_URL).replace(/\/+$/, "");
  const enforced = envEnforced || Boolean(licenseKey);

  if (!licenseKey) {
    licenseState = {
      enforced: envEnforced,
      configured: false,
      active: !envEnforced,
      status: envEnforced ? "unlicensed" : "unmanaged",
      clientName: "",
      licenseKeyMasked: "",
      message: envEnforced ? "Ative sua chave de licença para utilizar o ID Pulse." : "",
      expiresAt: null,
      validUntil: null,
      lastSyncAt: null,
      offlineMode: false,
      serverUrl,
      features: { ...ALL_FEATURES },
      limits: { maxCondos: 0, maxUsers: 0 },
    };
    return getLicenseState();
  }

  const machineId = await getOrCreateMachineId(db, settingsMap);
  let pubKey = process.env.LICENSE_PUBLIC_KEY || settingsMap.license_public_key || "";

  try {
    if (!pubKey) {
      const pkRes = await axios.get(`${serverUrl}/public-key`, { timeout: 8000 });
      if (pkRes.data?.publicKey) {
        pubKey = pkRes.data.publicKey;
        await upsertSetting(db, "license_public_key", pubKey);
      }
    }

    const res = await axios.post(
      `${serverUrl}/validate`,
      {
        licenseKey,
        product: "idpulse",
        machineId,
        hostname: os.hostname(),
        appVersion: getAppVersionSafe(),
      },
      { timeout: 8000, validateStatus: () => true }
    );

    if (res.status === 404 || res.status === 400 || res.status === 403) {
      licenseState = {
        ...licenseState,
        enforced: true,
        configured: Boolean(settingsMap.license_key),
        active: false,
        status: res.data?.status || "invalid",
        licenseKeyMasked: maskKey(licenseKey),
        message: res.data?.message || "Chave de licença inválida.",
        offlineMode: false,
        serverUrl,
      };
      return getLicenseState();
    }

    if (res.status < 200 || res.status >= 300 || !res.data?.payloadStr || !res.data?.signature) {
      throw new Error(`Servidor de licenças retornou HTTP ${res.status}`);
    }

    if (!pubKey || !verifySignedPayload(res.data.payloadStr, res.data.signature, pubKey)) {
      throw new Error("Assinatura Ed25519 do servidor de licenças inválida.");
    }

    const payload = JSON.parse(res.data.payloadStr);
    let prevCached = null;
    try {
      prevCached = settingsMap.license_cached_payload ? JSON.parse(settingsMap.license_cached_payload) : null;
    } catch {
      prevCached = null;
    }
    const lastSavedMs = Number(settingsMap.license_last_verified_at || 0);
    const sameContent =
      settingsMap.license_key === licenseKey &&
      settingsMap.license_server_url === serverUrl &&
      prevCached &&
      prevCached.status === payload.status &&
      prevCached.clientName === payload.clientName &&
      prevCached.message === payload.message &&
      prevCached.expiresAt === payload.expiresAt &&
      JSON.stringify(prevCached.features || {}) === JSON.stringify(payload.features || {}) &&
      JSON.stringify(prevCached.limits || {}) === JSON.stringify(payload.limits || {});

    const shouldPersist = !sameContent || !lastSavedMs || Date.now() - lastSavedMs > 10 * 60 * 1000;
    if (shouldPersist) {
      await upsertSetting(db, "license_key", licenseKey);
      await upsertSetting(db, "license_server_url", serverUrl);
      await upsertSetting(db, "license_cached_payload", res.data.payloadStr);
      await upsertSetting(db, "license_cached_signature", res.data.signature);
      await upsertSetting(db, "license_last_verified_at", String(Date.now()));
    }

    return applyPayloadToState(payload, { serverUrl, offlineMode: false, enforced });
  } catch (err) {
    // Se falhou na ativação explícita de uma nova chave, propaga o erro para a UI
    if (opts.throwOnNetworkError) {
      throw new Error(`Não foi possível conectar ao servidor de licenças (${err.message}).`);
    }

    // Fallback offline (tolerância de 3 dias assinada com Ed25519)
    const cached = evaluateCachedLicense(settingsMap, machineId, serverUrl);
    if (cached && cached.ok) {
      return applyPayloadToState(cached.payload, { serverUrl, offlineMode: true, enforced });
    }

    licenseState = {
      ...licenseState,
      enforced: true,
      configured: true,
      active: false,
      status: cached?.status || "offline_expired",
      licenseKeyMasked: maskKey(licenseKey),
      message: cached?.message || "Não foi possível validar a licença online e não há passe offline válido.",
      offlineMode: true,
      serverUrl,
    };
    return getLicenseState();
  }
}

async function activateLicenseKey(db, licenseKey, serverUrl) {
  const cleanKey = String(licenseKey || "").trim().toUpperCase();
  if (!cleanKey) throw new Error("Informe a chave de licença.");
  return syncLicenseWithServer(db, {
    licenseKey: cleanKey,
    serverUrl: serverUrl ? String(serverUrl).trim() : undefined,
    throwOnNetworkError: true,
  });
}

function getLicenseState() {
  return {
    ...licenseState,
    features: { ...licenseState.features },
    limits: { ...licenseState.limits },
  };
}

function isLicenseActive() {
  return !licenseState.enforced || Boolean(licenseState.active);
}

function hasFeature(featureKey) {
  if (!licenseState.enforced) return true;
  if (!licenseState.active) return false;
  return licenseState.features[featureKey] !== false;
}

function getLimits() {
  if (!licenseState.enforced) return { maxCondos: 0, maxUsers: 0 };
  return { ...licenseState.limits };
}

function licenseGuardMiddleware(req, res, next) {
  if (isLicenseActive()) return next();
  return res.status(402).json({
    error: licenseState.message || "Licença inativa ou não ativada.",
    code: "LICENSE_INACTIVE",
    license: getLicenseState(),
  });
}

function featureRequired(featureKey) {
  return (_req, res, next) => {
    if (!isLicenseActive()) {
      return res.status(402).json({
        error: licenseState.message || "Licença inativa.",
        code: "LICENSE_INACTIVE",
      });
    }
    if (!hasFeature(featureKey)) {
      return res.status(403).json({
        error: "Este módulo não está habilitado na sua licença atual.",
        code: "FEATURE_DISABLED",
        feature: featureKey,
      });
    }
    next();
  };
}

function resetLicenseStateForTests(override = null) {
  licenseState = {
    enforced: false,
    configured: false,
    active: true,
    status: "unmanaged",
    clientName: "",
    licenseKeyMasked: "",
    message: "",
    expiresAt: null,
    validUntil: null,
    lastSyncAt: null,
    offlineMode: false,
    serverUrl: DEFAULT_LICENSE_SERVER_URL,
    features: { ...ALL_FEATURES },
    limits: { maxCondos: 0, maxUsers: 0 },
    ...(override || {}),
  };
}

module.exports = {
  ALL_FEATURES,
  DEFAULT_LICENSE_SERVER_URL,
  verifySignedPayload,
  syncLicenseWithServer,
  activateLicenseKey,
  getLicenseState,
  isLicenseActive,
  hasFeature,
  getLimits,
  licenseGuardMiddleware,
  featureRequired,
  resetLicenseStateForTests,
};
