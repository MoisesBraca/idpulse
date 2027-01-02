const axios = require("axios");
const crypto = require("crypto");
const os = require("os");
const { upsertSetting } = require("./telegram");
const { encryptSecret } = require("./secrets");
const { logAudit } = require("./audit");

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
  "license_executed_cmds_json",
];

const executedRemoteCmds = new Set();
let executedCmdsLoaded = false;

function loadExecutedCmds(settingsMap) {
  if (executedCmdsLoaded) return;
  executedCmdsLoaded = true;
  try {
    const arr = JSON.parse(settingsMap.license_executed_cmds_json || "[]");
    if (Array.isArray(arr)) {
      for (const uid of arr) {
        if (uid) executedRemoteCmds.add(String(uid));
      }
    }
  } catch { /* ignore */ }
}

async function markCmdExecuted(db, commandUid) {
  executedRemoteCmds.add(String(commandUid));
  const recent = Array.from(executedRemoteCmds).slice(-100);
  executedRemoteCmds.clear();
  for (const uid of recent) executedRemoteCmds.add(uid);
  try {
    await upsertSetting(db, "license_executed_cmds_json", JSON.stringify(recent));
  } catch { /* ignore */ }
}

async function collectLocalInventory(db) {
  try {
    const condosRes = await db.query(
      "SELECT id, name, city, partner FROM condos ORDER BY name ASC"
    );
    const devsRes = await db.query(
      "SELECT id, condo_id, name, type, ip, port, login, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, status, latency FROM devices ORDER BY id ASC"
    );
    return {
      condos: condosRes?.rows || [],
      devices: devsRes?.rows || [],
    };
  } catch {
    // Em mocks de teste ou bancos sem tabelas operacionais, apenas ignora
    return null;
  }
}

async function executeRemoteCommand(db, parsed) {
  const action = String(parsed?.action || "").toUpperCase();
  const p = parsed?.payload && typeof parsed.payload === "object" ? parsed.payload : {};
  const auditActor = { user: { id: null, username: "central-remota" } };

  if (action === "ADD_CONDO") {
    const name = String(p.name || "").trim().slice(0, 100);
    if (!name) throw new Error("Nome do condomínio vazio.");
    const { maxCondos } = getLimits();
    if (maxCondos > 0) {
      const cntRes = await db.query("SELECT COUNT(*) AS cnt FROM condos");
      const current = Number(cntRes.rows[0]?.cnt || 0);
      if (current >= maxCondos) {
        throw new Error(`Limite de ${maxCondos} condomínio(s) atingido na licença.`);
      }
    }
    const existing = await db.query("SELECT id FROM condos WHERE LOWER(name) = LOWER($1)", [name]);
    if (existing.rows.length > 0) {
      return `Condomínio "${name}" já existia (#${existing.rows[0].id}).`;
    }
    await db.query(
      "INSERT INTO condos (name, city, partner) VALUES ($1, $2, $3)",
      [name, String(p.city || "").trim().slice(0, 100), String(p.partner || "").trim().slice(0, 100)]
    );
    await logAudit(auditActor, "PROVISIONAMENTO_REMOTO", name, `Condomínio adicionado (${parsed.commandUid})`);
    return `Condomínio "${name}" criado com sucesso.`;
  }

  if (action === "ADD_DEVICE") {
    const name = String(p.name || "").trim().slice(0, 100);
    const ip = String(p.ip || "").trim().slice(0, 80);
    if (!name || !ip) throw new Error("Nome e IP do dispositivo são obrigatórios.");

    let condoId = Number(p.condoId) || 0;
    if (condoId > 0) {
      const checkCondo = await db.query("SELECT id FROM condos WHERE id = $1", [condoId]);
      if (!checkCondo.rows?.length) condoId = 0;
    }
    if (!condoId && p.condoName) {
      const cName = String(p.condoName).trim().slice(0, 100);
      const found = await db.query("SELECT id FROM condos WHERE LOWER(name) = LOWER($1)", [cName]);
      if (found.rows?.length) {
        condoId = Number(found.rows[0].id);
      } else {
        await db.query("INSERT INTO condos (name, city, partner) VALUES ($1, '', '')", [cName]);
        const created = await db.query("SELECT id FROM condos WHERE LOWER(name) = LOWER($1)", [cName]);
        condoId = Number(created.rows[0]?.id || 0);
      }
    }
    if (!condoId) {
      throw new Error("Condomínio destino não encontrado no ID Pulse.");
    }

    const type = ["facial", "controladora", "vpn"].includes(String(p.type || "").toLowerCase())
      ? String(p.type).toLowerCase()
      : "facial";
    const port = String(p.port ?? (type === "vpn" ? "0" : "80")).trim().slice(0, 10);
    const login = String(p.login || "admin").trim().slice(0, 50);
    const encPass = encryptSecret(p.senha ? String(p.senha) : "admin");
    const sipRamal = String(p.sip_ramal || "").trim().slice(0, 20);
    const sipEnabled = Boolean(p.sip_enabled || sipRamal);
    const rtspUrl = String(p.rtsp_url || "").trim().slice(0, 255);
    const rtspPopup = Boolean(p.rtsp_popup_enabled || rtspUrl);

    await db.query(
      `INSERT INTO devices (condo_id, name, type, ip, port, login, senha, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, status)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, 'checking')`,
      [condoId, name, type, ip, port, login, encPass, sipEnabled, sipRamal, rtspUrl, rtspPopup]
    );
    await logAudit(auditActor, "PROVISIONAMENTO_REMOTO", name, `${type} ${ip}:${port} (${parsed.commandUid})`);
    return `Dispositivo "${name}" (${ip}) adicionado.`;
  }

  if (action === "UPDATE_DEVICE") {
    const deviceId = Number(p.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) throw new Error("ID de dispositivo inválido.");
    const curRes = await db.query("SELECT * FROM devices WHERE id = $1", [deviceId]);
    if (!curRes.rows?.length) throw new Error(`Dispositivo #${deviceId} não encontrado.`);
    const cur = curRes.rows[0];
    const name = p.name !== undefined ? String(p.name).trim().slice(0, 100) : cur.name;
    const type = p.type && ["facial", "controladora", "vpn"].includes(String(p.type).toLowerCase())
      ? String(p.type).toLowerCase()
      : cur.type;
    const ip = p.ip !== undefined ? String(p.ip).trim().slice(0, 80) : cur.ip;
    const port = p.port !== undefined ? String(p.port).trim().slice(0, 10) : cur.port;
    const login = p.login !== undefined ? String(p.login).trim().slice(0, 50) : cur.login;
    const senha = p.senha ? encryptSecret(String(p.senha)) : cur.senha;
    const sipEnabled = p.sip_enabled !== undefined ? Boolean(p.sip_enabled) : Boolean(cur.sip_enabled);
    const sipRamal = p.sip_ramal !== undefined ? String(p.sip_ramal).trim().slice(0, 20) : (cur.sip_ramal || "");
    const rtspUrl = p.rtsp_url !== undefined ? String(p.rtsp_url).trim().slice(0, 255) : (cur.rtsp_url || "");
    const rtspPopup = p.rtsp_popup_enabled !== undefined ? Boolean(p.rtsp_popup_enabled) : Boolean(cur.rtsp_popup_enabled);

    await db.query(
      `UPDATE devices
       SET name=$1, type=$2, ip=$3, port=$4, login=$5, senha=$6, sip_enabled=$7, sip_ramal=$8, rtsp_url=$9, rtsp_popup_enabled=$10
       WHERE id=$11`,
      [name, type, ip, port, login, senha, sipEnabled, sipRamal, rtspUrl, rtspPopup, deviceId]
    );
    await logAudit(auditActor, "PROVISIONAMENTO_REMOTO", name, `Dispositivo #${deviceId} atualizado (${parsed.commandUid})`);
    return `Dispositivo "${name}" atualizado.`;
  }

  if (action === "REMOVE_DEVICE") {
    const deviceId = Number(p.deviceId);
    if (!Number.isInteger(deviceId) || deviceId <= 0) throw new Error("ID de dispositivo inválido.");
    const curRes = await db.query("SELECT name FROM devices WHERE id = $1", [deviceId]);
    const label = curRes.rows[0]?.name || `#${deviceId}`;
    await db.query("DELETE FROM devices WHERE id = $1", [deviceId]);
    await logAudit(auditActor, "PROVISIONAMENTO_REMOTO", label, `Dispositivo removido (${parsed.commandUid})`);
    return `Dispositivo "${label}" removido.`;
  }

  throw new Error(`Ação remota desconhecida: ${action}`);
}

async function syncRemoteProvisioning(db, { serverUrl, licenseKey, machineId, pubKey, settingsMap = {} }) {
  if (!licenseState.active || !pubKey || !licenseKey) return;
  loadExecutedCmds(settingsMap);

  const inventory = await collectLocalInventory(db);
  if (!inventory) return;

  const syncRes = await axios.post(
    `${serverUrl}/remote/sync`,
    { licenseKey, product: "idpulse", machineId, inventory, acks: [] },
    { timeout: 10000, validateStatus: () => true }
  );
  if (syncRes.status < 200 || syncRes.status >= 300 || !Array.isArray(syncRes.data?.commands)) {
    return;
  }

  const acks = [];
  for (const cmd of syncRes.data.commands) {
    const uid = String(cmd?.commandUid || "").trim();
    if (!uid) continue;

    if (!verifySignedPayload(cmd.payloadStr, cmd.signature, pubKey)) {
      acks.push({ commandUid: uid, ok: false, message: "Assinatura Ed25519 inválida" });
      continue;
    }

    let parsed;
    try {
      parsed = JSON.parse(cmd.payloadStr);
    } catch {
      acks.push({ commandUid: uid, ok: false, message: "Payload JSON inválido" });
      continue;
    }

    if (parsed.licenseKey !== licenseKey || parsed.commandUid !== uid) {
      acks.push({ commandUid: uid, ok: false, message: "Identificador/chave divergente" });
      continue;
    }

    if (executedRemoteCmds.has(uid)) {
      acks.push({ commandUid: uid, ok: true, message: "Comando já aplicado anteriormente (anti-replay)." });
      continue;
    }

    try {
      const msg = await executeRemoteCommand(db, parsed);
      await markCmdExecuted(db, uid);
      acks.push({ commandUid: uid, ok: true, message: msg });
    } catch (err) {
      acks.push({ commandUid: uid, ok: false, message: String(err.message || "Falha ao executar comando").slice(0, 200) });
    }
  }

  if (acks.length > 0) {
    const updatedInventory = await collectLocalInventory(db);
    await axios.post(
      `${serverUrl}/remote/sync`,
      { licenseKey, product: "idpulse", machineId, inventory: updatedInventory || inventory, acks },
      { timeout: 10000, validateStatus: () => true }
    );
  }
}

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

const licenseListeners = new Set();

function snapshotForCompare(st) {
  return {
    active: Boolean(st?.active),
    enforced: Boolean(st?.enforced),
    features: { ...(st?.features || {}) },
  };
}

function didAccessChange(prev, next) {
  if (!prev || !next) return false;
  if (prev.active !== next.active || prev.enforced !== next.enforced) return true;
  for (const k of Object.keys(ALL_FEATURES)) {
    if ((prev.features?.[k] !== false) !== (next.features?.[k] !== false)) return true;
  }
  return false;
}

function notifyLicenseListeners(prevState) {
  if (licenseListeners.size === 0) return;
  if (!didAccessChange(prevState, licenseState)) return;
  const nextSnap = getLicenseState();
  for (const fn of licenseListeners) {
    try { fn({ prev: prevState, next: nextSnap }); } catch { /* ignora listener */ }
  }
}

function onLicenseChange(fn) {
  if (typeof fn !== "function") return () => {};
  licenseListeners.add(fn);
  return () => { licenseListeners.delete(fn); };
}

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
  const prevSnap = snapshotForCompare(licenseState);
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
  notifyLicenseListeners(prevSnap);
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
    const prevSnap = snapshotForCompare(licenseState);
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
    notifyLicenseListeners(prevSnap);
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

    if ((res.status === 404 || res.status === 400 || res.status === 403) && res.data && res.data.valid === false) {
      const prevSnap = snapshotForCompare(licenseState);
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
      notifyLicenseListeners(prevSnap);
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

    const nextState = applyPayloadToState(payload, { serverUrl, offlineMode: false, enforced });
    if (nextState.active && !opts.skipRemoteSync) {
      await syncRemoteProvisioning(db, { serverUrl, licenseKey, machineId, pubKey, settingsMap }).catch((e) => {
        console.warn("[RemoteProvisioning] Aviso:", e.message);
      });
    }
    return nextState;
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

    const prevSnap = snapshotForCompare(licenseState);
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
    notifyLicenseListeners(prevSnap);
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
  executedRemoteCmds.clear();
  executedCmdsLoaded = false;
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

async function getLicenseConnectionInfo(db) {
  const settingsMap = await readLicenseSettings(db);
  const licenseKey = String(settingsMap.license_key || process.env.LICENSE_KEY || "").trim();
  const serverUrl = String(settingsMap.license_server_url || DEFAULT_LICENSE_SERVER_URL)
    .trim()
    .replace(/\/+$/, "");
  const machineId = await getOrCreateMachineId(db, settingsMap);
  return { licenseKey, serverUrl, machineId };
}

module.exports = {
  ALL_FEATURES,
  DEFAULT_LICENSE_SERVER_URL,
  verifySignedPayload,
  syncLicenseWithServer,
  syncRemoteProvisioning,
  getLicenseConnectionInfo,
  activateLicenseKey,
  getLicenseState,
  isLicenseActive,
  hasFeature,
  getLimits,
  licenseGuardMiddleware,
  featureRequired,
  onLicenseChange,
  resetLicenseStateForTests,
};
