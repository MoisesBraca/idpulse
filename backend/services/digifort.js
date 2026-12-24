const axios = require("axios");
const { upsertSetting } = require("./telegram");
const { encryptSecret, decryptSecret } = require("./secrets");
const { testDevicePing } = require("./monitor");

const DIGIFORT_KEYS = [
  "digifort_enabled",
  "digifort_host",
  "digifort_port",
  "digifort_user",
  "digifort_pass",
  "digifort_ping_dvrs",
  "digifort_daily_pdf",
  "digifort_daily_unified",
  "digifort_daily_time",
  "digifort_daily_partners",
  "digifort_last_daily_date",
];

const DEFAULTS = {
  enabled: false,
  host: "",
  port: 8601,
  user: "",
  pass: "",
  pingDvrs: true,
  dailyPdf: false,
  dailyUnified: false,
  dailyTime: "07:30",
  dailyPartners: [],
  lastDailyDate: "",
};

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const DOMAIN_WITH_DOT_REGEX = /^[a-zA-Z0-9-]+(\.[a-zA-Z0-9-]+)+$/;

function isPingableHost(addr) {
  const s = String(addr || "").trim();
  if (!s) return false;
  if (IPV4_REGEX.test(s)) return true;
  if (DOMAIN_WITH_DOT_REGEX.test(s)) return true;
  return false;
}

function getConnectionType(addr) {
  const s = String(addr || "").trim();
  if (!s) return "";
  if (IPV4_REGEX.test(s)) return "ip";
  if (DOMAIN_WITH_DOT_REGEX.test(s)) return "ddns";
  return "cloud";
}

function parseDailyPartners(raw) {
  if (!raw) return [];
  try {
    const arr = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    return Array.from(new Set(arr.map((s) => String(s || "").trim()).filter(Boolean)));
  } catch {
    return [];
  }
}

const UNASSIGNED_PARTNER_LABEL = "Próprios / Sem Parceiro";

let digifortRequestInFlight = false;

function sanitizeHost(raw) {
  return String(raw || "")
    .trim()
    .replace(/^https?:\/\//i, "")
    .replace(/\/.*$/, "")
    .slice(0, 100);
}

function extractCleanIp(raw) {
  const s = String(raw || "").trim();
  if (!s) return "";
  const noProto = s.replace(/^[a-z]+:\/\//i, "").replace(/\/.*$/, "");
  const noAuth = noProto.includes("@") ? noProto.split("@").pop() : noProto;
  const hostOnly = noAuth.split(":")[0].trim();
  if (!hostOnly || hostOnly === "0.0.0.0" || hostOnly === "127.0.0.1") return "";
  return hostOnly.slice(0, 50);
}

function normalizeText(raw) {
  return String(raw || "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

/**
 * Extrai prefixo (PR / PF), nome agrupado do DVR/NVR e rótulo curto da câmera.
 * Ex.: "PF - Castanheiras DVR CAM 01" -> { portariaType: "PF", dvrName: "PF - Castanheiras DVR", shortLabel: "CAM 01", dvrKey: "pf - castanheiras dvr" }
 */
function parseDvrInfoFromCameraName(name) {
  const clean = String(name || "").replace(/\s+/g, " ").trim();
  let portariaType = "";
  if (/^PR\s*[-–]/i.test(clean)) portariaType = "PR";
  else if (/^PF\s*[-–]/i.test(clean)) portariaType = "PF";

  const camMatch = clean.match(/\s+((?:CAM(?:ERA|ÊRA)?|CH|CANAL)[\s._-]*\d+.*)$/i);
  let dvrName = clean;
  let shortLabel = clean;
  if (camMatch && typeof camMatch.index === "number" && camMatch.index > 0) {
    dvrName = clean.slice(0, camMatch.index).replace(/[\s._-]+$/, "").trim();
    shortLabel = camMatch[1].trim();
  }
  if (!dvrName) dvrName = clean;

  return {
    portariaType,
    dvrName,
    dvrKey: normalizeText(dvrName),
    shortLabel,
  };
}

async function getDigifortConfig(db) {
  try {
    const placeholders = DIGIFORT_KEYS.map((_, i) => `$${i + 1}`).join(",");
    const res = await db.query(
      `SELECT key, value FROM settings WHERE key IN (${placeholders})`,
      DIGIFORT_KEYS
    );
    const map = {};
    for (const row of res.rows) map[row.key] = row.value;

    const rawPort = parseInt(map.digifort_port, 10);
    const port = Number.isInteger(rawPort) && rawPort >= 1 && rawPort <= 65535 ? rawPort : DEFAULTS.port;
    const rawTime = typeof map.digifort_daily_time === "string" ? map.digifort_daily_time.trim() : DEFAULTS.dailyTime;
    const dailyTime = /^([01]\d|2[0-3]):([0-5]\d)$/.test(rawTime) ? rawTime : DEFAULTS.dailyTime;

    return {
      enabled: map.digifort_enabled === "true",
      host: map.digifort_host || "",
      port,
      user: map.digifort_user || "",
      pass: decryptSecret(map.digifort_pass || ""),
      pingDvrs: map.digifort_ping_dvrs !== "false",
      dailyPdf: map.digifort_daily_pdf === "true",
      dailyUnified: map.digifort_daily_unified === "true",
      dailyTime,
      dailyPartners: parseDailyPartners(map.digifort_daily_partners),
      lastDailyDate: map.digifort_last_daily_date || "",
    };
  } catch {
    return { ...DEFAULTS };
  }
}

async function saveDigifortConfig(db, input = {}) {
  if (input.enabled != null) {
    await upsertSetting(db, "digifort_enabled", input.enabled ? "true" : "false");
  }
  if (typeof input.host === "string") {
    await upsertSetting(db, "digifort_host", sanitizeHost(input.host));
  }
  if (input.port != null) {
    const p = parseInt(input.port, 10);
    const validPort = Number.isInteger(p) && p >= 1 && p <= 65535 ? p : DEFAULTS.port;
    await upsertSetting(db, "digifort_port", String(validPort));
  }
  if (typeof input.user === "string") {
    await upsertSetting(db, "digifort_user", input.user.trim().slice(0, 100));
  }
  if (typeof input.pass === "string" && input.pass !== "") {
    await upsertSetting(db, "digifort_pass", encryptSecret(input.pass));
  }
  if (input.pingDvrs != null) {
    await upsertSetting(db, "digifort_ping_dvrs", input.pingDvrs ? "true" : "false");
  }
  if (input.dailyPdf != null) {
    await upsertSetting(db, "digifort_daily_pdf", input.dailyPdf ? "true" : "false");
  }
  if (input.dailyUnified != null) {
    await upsertSetting(db, "digifort_daily_unified", input.dailyUnified ? "true" : "false");
  }
  if (typeof input.dailyTime === "string") {
    const t = input.dailyTime.trim();
    await upsertSetting(db, "digifort_daily_time", /^([01]\d|2[0-3]):([0-5]\d)$/.test(t) ? t : DEFAULTS.dailyTime);
  }
  if (Array.isArray(input.dailyPartners)) {
    const clean = Array.from(new Set(input.dailyPartners.map((s) => String(s || "").trim()).filter(Boolean)));
    await upsertSetting(db, "digifort_daily_partners", JSON.stringify(clean));
  }
  return getDigifortConfig(db);
}

function isAuthErrorResponse(data) {
  const code = Number(data?.Response?.Code);
  const msg = String(data?.Response?.Message || "").toLowerCase();
  if (!Number.isFinite(code) || code === 0) return false;
  return msg.includes("auth") || msg.includes("login") || msg.includes("denied") || msg.includes("unauthorized") || msg.includes("password") || code === 1001 || code === 401;
}

async function fetchDigifortEndpoint(cfg, endpointPath) {
  const host = sanitizeHost(cfg?.host);
  const port = Number(cfg?.port) || DEFAULTS.port;
  if (!host) throw new Error("IP/Host do servidor Digifort não configurado.");

  const baseUrl = `http://${host}:${port}${endpointPath}`;
  const reqOpts = {
    params: { ResponseFormat: "JSON" },
    timeout: 12000,
    validateStatus: () => true,
  };
  if (cfg.user) {
    reqOpts.auth = { username: cfg.user, password: cfg.pass || "" };
  }

  let res = await axios.get(baseUrl, reqOpts);

  // Fallback para versões do Digifort que exigem AuthUser/AuthPass na query string
  if (cfg.user && (res.status === 401 || isAuthErrorResponse(res.data))) {
    res = await axios.get(baseUrl, {
      params: {
        ResponseFormat: "JSON",
        AuthUser: cfg.user,
        AuthPass: cfg.pass || "",
      },
      timeout: 12000,
      validateStatus: () => true,
    });
  }

  if (res.status === 401 || res.status === 403) {
    throw new Error(`Autenticação recusada pelo Digifort (HTTP ${res.status}). Verifique usuário e senha.`);
  }
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Digifort respondeu HTTP ${res.status} em ${endpointPath}.`);
  }

  let payload = res.data;
  if (typeof payload === "string") {
    try {
      payload = JSON.parse(payload);
    } catch {
      throw new Error("Resposta inválida do Digifort (não é JSON válido).");
    }
  }

  const resp = payload?.Response;
  if (!resp || Number(resp.Code) !== 0) {
    const code = resp?.Code ?? "?";
    const msg = resp?.Message || "Erro desconhecido na API do Digifort";
    throw new Error(`Digifort retornou erro (Code ${code}): ${msg}`);
  }

  return resp.Data || {};
}

async function fetchDigifortCamerasAndStatus(cfg) {
  if (digifortRequestInFlight) {
    throw new Error("Já existe uma consulta ao Digifort em andamento. Aguarde alguns segundos.");
  }
  digifortRequestInFlight = true;
  try {
    const statusData = await fetchDigifortEndpoint(cfg, "/Interface/Cameras/GetStatus");
    const statusCameras = Array.isArray(statusData?.Cameras) ? statusData.Cameras : [];

    // GetCameras é melhor esforço (para obter o IP do DVR/câmera); se falhar, segue só com GetStatus
    let metaCameras = [];
    try {
      const metaData = await fetchDigifortEndpoint(cfg, "/Interface/Cameras/GetCameras");
      metaCameras = Array.isArray(metaData?.Cameras) ? metaData.Cameras : [];
    } catch (metaErr) {
      console.warn("[Digifort] Aviso ao consultar GetCameras (seguindo apenas com GetStatus):", metaErr.message);
    }

    return { statusCameras, metaCameras };
  } finally {
    digifortRequestInFlight = false;
  }
}

async function getDigifortMappings(db) {
  try {
    const res = await db.query("SELECT * FROM digifort_dvr_partners ORDER BY dvr_name");
    return res.rows || [];
  } catch {
    return [];
  }
}

async function saveDigifortMappings(db, items = []) {
  const saved = [];
  for (const raw of Array.isArray(items) ? items : []) {
    const dvrName = typeof raw?.dvr_name === "string" ? raw.dvr_name.trim().slice(0, 150) : "";
    const dvrKey = typeof raw?.dvr_key === "string" && raw.dvr_key.trim()
      ? normalizeText(raw.dvr_key).slice(0, 150)
      : normalizeText(dvrName).slice(0, 150);
    if (!dvrKey) continue;

    const dvrIp = extractCleanIp(raw?.dvr_ip) || (typeof raw?.dvr_ip === "string" ? raw.dvr_ip.trim().slice(0, 50) : "");
    const portariaType = raw?.portaria_type === "PR" || raw?.portaria_type === "PF" ? raw.portaria_type : "";
    const partner = typeof raw?.partner === "string" ? raw.partner.trim().replace(/\s+/g, " ").slice(0, 100) : "";
    const parsedCondoId = raw?.condo_id != null && raw?.condo_id !== "" ? Number(raw.condo_id) : null;
    const condoId = Number.isInteger(parsedCondoId) && parsedCondoId > 0 ? parsedCondoId : null;
    const ignored = Boolean(raw?.ignored);

    const existing = await db.query("SELECT dvr_key FROM digifort_dvr_partners WHERE dvr_key = $1", [dvrKey]);
    if (existing.rows.length > 0) {
      await db.query(
        `UPDATE digifort_dvr_partners
         SET dvr_name = $1, dvr_ip = $2, portaria_type = $3, partner = $4, condo_id = $5, ignored = $6, updated_at = NOW()
         WHERE dvr_key = $7`,
        [dvrName || dvrKey, dvrIp, portariaType, partner, condoId, ignored, dvrKey]
      );
    } else {
      await db.query(
        `INSERT INTO digifort_dvr_partners (dvr_key, dvr_name, dvr_ip, portaria_type, partner, condo_id, ignored, updated_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, NOW())`,
        [dvrKey, dvrName || dvrKey, dvrIp, portariaType, partner, condoId, ignored]
      );
    }
    saved.push({ dvr_key: dvrKey, dvr_name: dvrName || dvrKey, dvr_ip: dvrIp, portaria_type: portariaType, partner, condo_id: condoId, ignored });
  }
  return saved;
}

function stripLocationPrefixes(raw) {
  return normalizeText(raw)
    .replace(/^(?:pr|pf)\s*[-–]\s*/i, "")
    .replace(/\b(?:condominio|cond|residencial|res|edificio|ed|dvr\d*|nvr\d*)\b/gi, " ")
    .replace(/[^a-z0-9\s]/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

function matchCondoIdByName(dvrName, condos = []) {
  const cleanDvr = stripLocationPrefixes(dvrName);
  if (cleanDvr.length < 4) return null;

  let bestId = null;
  let bestScore = 0;

  for (const c of condos) {
    const cleanCondo = stripLocationPrefixes(c?.name);
    if (cleanCondo.length < 4) continue;
    if (cleanDvr === cleanCondo) {
      return c.id;
    }
    if (cleanDvr.includes(cleanCondo) || cleanCondo.includes(cleanDvr)) {
      const score = Math.min(cleanDvr.length, cleanCondo.length);
      if (score > bestScore) {
        bestScore = score;
        bestId = c.id;
      }
    }
  }
  return bestId;
}

function suggestPartnerByCondoName(dvrName, condos = []) {
  const matchedId = matchCondoIdByName(dvrName, condos);
  if (matchedId == null) return "";
  const condo = condos.find((c) => c.id === matchedId);
  return condo?.partner ? String(condo.partner).trim() : "";
}

function extractCameraIp(meta) {
  if (!meta || typeof meta !== "object") return "";
  const candidate =
    meta.ConnectionAddress ||
    meta.Address ||
    meta.IP ||
    meta.IpAddress ||
    meta.Host ||
    "";
  return extractCleanIp(candidate);
}

/**
 * Agrupa câmeras do Digifort por DVR/NVR, cruza com mapeamentos de parceiros,
 * resultados de ping ICMP e separa o resultado em seções por parceiro.
 */
function buildDigifortReportData({
  statusCameras = [],
  metaCameras = [],
  mappings = [],
  condos = [],
  pingResultsByIp = {},
  partnerFilter = null,
  partnerFilters = null,
  dvrKeys = null,
  includeIgnored = false,
}) {
  const ipByCamName = new Map();
  for (const m of metaCameras) {
    const cname = String(m?.Name || "").trim();
    const ip = extractCameraIp(m);
    if (cname && ip) {
      ipByCamName.set(normalizeText(cname), ip);
    }
  }

  const mappingByKey = new Map();
  for (const mp of mappings) {
    if (mp?.dvr_key) mappingByKey.set(normalizeText(mp.dvr_key), mp);
  }

  const dvrMap = new Map();
  for (const cam of statusCameras) {
    const camName = String(cam?.Name || "").trim();
    if (!camName) continue;

    const info = parseDvrInfoFromCameraName(camName);
    if (!dvrMap.has(info.dvrKey)) {
      dvrMap.set(info.dvrKey, {
        dvrKey: info.dvrKey,
        dvrName: info.dvrName,
        portariaType: info.portariaType,
        ips: new Set(),
        totalCameras: 0,
        activeCameras: 0,
        workingCameras: 0,
        offlineCameras: 0,
        disabledCameras: 0,
        failingCameras: [],
      });
    }

    const dvr = dvrMap.get(info.dvrKey);
    const camIp = ipByCamName.get(normalizeText(camName));
    if (camIp) dvr.ips.add(camIp);

    dvr.totalCameras++;
    const isActive = cam?.Active !== false;
    const isWorking = Boolean(cam?.Working);
    const inactiveSeconds = Math.max(0, Number(cam?.InactiveTime) || 0);

    if (!isActive) {
      dvr.disabledCameras++;
    } else {
      dvr.activeCameras++;
      if (isWorking) {
        dvr.workingCameras++;
      } else {
        dvr.offlineCameras++;
        dvr.failingCameras.push({
          name: camName,
          shortLabel: info.shortLabel,
          inactiveSeconds,
        });
      }
    }
  }

  const normalizedFilter = partnerFilter != null ? String(partnerFilter).trim() : null;
  const filterIsUnassigned = normalizedFilter === "__none__" || normalizedFilter === UNASSIGNED_PARTNER_LABEL;

  const cleanPartnerFilters = Array.isArray(partnerFilters)
    ? partnerFilters.map((p) => String(p || "").trim()).filter(Boolean)
    : [];
  const hasPartnerFilters = cleanPartnerFilters.length > 0;
  const partnerFilterSet = new Set(cleanPartnerFilters.map((p) => p.toLowerCase()));
  const partnerFiltersIncludeNone = partnerFilterSet.has("__none__") || partnerFilterSet.has(UNASSIGNED_PARTNER_LABEL.toLowerCase());

  const cleanDvrKeys = Array.isArray(dvrKeys)
    ? dvrKeys.map((k) => normalizeText(k)).filter(Boolean)
    : [];
  const dvrKeySet = cleanDvrKeys.length > 0 ? new Set(cleanDvrKeys) : null;

  const dvrs = [];
  for (const raw of dvrMap.values()) {
    const mapping = mappingByKey.get(raw.dvrKey);
    const firstMetaIp = Array.from(raw.ips)[0] || "";
    const dvrIp = firstMetaIp || mapping?.dvr_ip || "";
    const connectionType = getConnectionType(dvrIp);
    const portariaType = raw.portariaType || mapping?.portaria_type || "";
    const mappedPartner = mapping ? String(mapping.partner || "").trim() : suggestPartnerByCondoName(raw.dvrName, condos);
    const mappedCondoId = mapping && mapping.condo_id != null
      ? Number(mapping.condo_id)
      : matchCondoIdByName(raw.dvrName, condos);
    const condoId = Number.isInteger(mappedCondoId) && mappedCondoId > 0 ? mappedCondoId : null;
    const ignored = Boolean(mapping?.ignored);

    if (ignored && !includeIgnored) continue;

    if (dvrKeySet && !dvrKeySet.has(raw.dvrKey)) continue;

    if (hasPartnerFilters) {
      if (!mappedPartner) {
        if (!partnerFiltersIncludeNone) continue;
      } else if (!partnerFilterSet.has(mappedPartner.toLowerCase())) {
        continue;
      }
    } else if (normalizedFilter && normalizedFilter !== "") {
      if (filterIsUnassigned) {
        if (mappedPartner) continue;
      } else if (mappedPartner.toLowerCase() !== normalizedFilter.toLowerCase()) {
        continue;
      }
    }

    const pingable = isPingableHost(dvrIp);
    const pingInfo = pingable && pingResultsByIp[dvrIp] ? pingResultsByIp[dvrIp] : null;
    const status = raw.activeCameras === 0
      ? "disabled"
      : raw.offlineCameras === 0
        ? "ok"
        : raw.workingCameras === 0
          ? "offline"
          : "partial";

    raw.failingCameras.sort((a, b) => a.shortLabel.localeCompare(b.shortLabel, "pt-BR", { numeric: true }));

    dvrs.push({
      dvrKey: raw.dvrKey,
      dvrName: raw.dvrName,
      dvrIp,
      connectionType,
      portariaType,
      partner: mappedPartner,
      condoId,
      mapped: Boolean(mapping),
      ignored,
      totalCameras: raw.totalCameras,
      activeCameras: raw.activeCameras,
      workingCameras: raw.workingCameras,
      offlineCameras: raw.offlineCameras,
      disabledCameras: raw.disabledCameras,
      failingCameras: raw.failingCameras,
      pingOnline: pingInfo ? Boolean(pingInfo.online) : null,
      pingLatency: pingInfo && pingInfo.latency != null ? pingInfo.latency : null,
      status,
    });
  }

  dvrs.sort((a, b) => a.dvrName.localeCompare(b.dvrName, "pt-BR"));

  // Agrupa em seções por parceiro (ordem alfabética; "Próprios / Sem Parceiro" sempre por último)
  const sectionsMap = new Map();
  for (const d of dvrs) {
    if (d.ignored) continue; // Ignorados ficam em `dvrs` para edição na UI, mas não poluem seções de relatório
    const secKey = d.partner ? d.partner.toLowerCase() : "__unassigned__";
    const secLabel = d.partner || UNASSIGNED_PARTNER_LABEL;
    if (!sectionsMap.has(secKey)) {
      sectionsMap.set(secKey, {
        partner: d.partner || "",
        label: secLabel,
        isUnassigned: !d.partner,
        dvrs: [],
        totalDvrs: 0,
        okDvrs: 0,
        partialDvrs: 0,
        offlineDvrs: 0,
        totalCameras: 0,
        activeCameras: 0,
        workingCameras: 0,
        offlineCameras: 0,
      });
    }
    const sec = sectionsMap.get(secKey);
    sec.dvrs.push(d);
    sec.totalDvrs++;
    if (d.status === "ok") sec.okDvrs++;
    else if (d.status === "partial") sec.partialDvrs++;
    else if (d.status === "offline") sec.offlineDvrs++;
    sec.totalCameras += d.totalCameras;
    sec.activeCameras += d.activeCameras;
    sec.workingCameras += d.workingCameras;
    sec.offlineCameras += d.offlineCameras;
  }

  const sections = Array.from(sectionsMap.values()).sort((a, b) => {
    if (a.isUnassigned && !b.isUnassigned) return 1;
    if (!a.isUnassigned && b.isUnassigned) return -1;
    return a.label.localeCompare(b.label, "pt-BR");
  });

  const nonIgnored = dvrs.filter((d) => !d.ignored);
  const summary = {
    totalDvrs: nonIgnored.length,
    okDvrs: nonIgnored.filter((d) => d.status === "ok").length,
    partialDvrs: nonIgnored.filter((d) => d.status === "partial").length,
    offlineDvrs: nonIgnored.filter((d) => d.status === "offline").length,
    ignoredDvrs: dvrs.filter((d) => d.ignored).length,
    prCount: nonIgnored.filter((d) => d.portariaType === "PR").length,
    pfCount: nonIgnored.filter((d) => d.portariaType === "PF").length,
    pingTestedCount: nonIgnored.filter((d) => d.pingOnline !== null).length,
    pingOnlineCount: nonIgnored.filter((d) => d.pingOnline === true).length,
    pingOfflineCount: nonIgnored.filter((d) => d.pingOnline === false).length,
    totalCameras: nonIgnored.reduce((acc, d) => acc + d.totalCameras, 0),
    activeCameras: nonIgnored.reduce((acc, d) => acc + d.activeCameras, 0),
    workingCameras: nonIgnored.reduce((acc, d) => acc + d.workingCameras, 0),
    offlineCameras: nonIgnored.reduce((acc, d) => acc + d.offlineCameras, 0),
    sectionsCount: sections.length,
  };

  return { dvrs, sections, summary };
}

async function runPingsWithLimit(ips, limit = 6) {
  const results = {};
  const uniqueIps = Array.from(new Set(ips.filter(Boolean)));
  let index = 0;

  async function worker() {
    while (index < uniqueIps.length) {
      const ip = uniqueIps[index++];
      try {
        results[ip] = await testDevicePing({ ip });
      } catch {
        results[ip] = { online: false, latency: null };
      }
    }
  }

  await Promise.all(
    Array.from({ length: Math.min(limit, uniqueIps.length) }, () => worker())
  );
  return results;
}

async function runDigifortCheck(db, options = {}) {
  const savedCfg = await getDigifortConfig(db);
  const cfg = options.overrideConfig
    ? {
        ...savedCfg,
        ...options.overrideConfig,
        pass: options.overrideConfig.pass ? options.overrideConfig.pass : savedCfg.pass,
      }
    : savedCfg;

  if (!cfg.host) {
    throw new Error("Configure o IP/Host do servidor Digifort em Configurações → Digifort (CFTV).");
  }

  const { statusCameras, metaCameras } = await fetchDigifortCamerasAndStatus(cfg);
  const mappings = await getDigifortMappings(db);
  let condos = [];
  try {
    condos = (await db.query("SELECT id, name, partner FROM condos")).rows || [];
  } catch { /* ignore */ }

  const shouldPing = options.doPing != null ? Boolean(options.doPing) : Boolean(cfg.pingDvrs);
  let pingResultsByIp = {};

  if (shouldPing) {
    const prelim = buildDigifortReportData({
      statusCameras,
      metaCameras,
      mappings,
      condos,
      pingResultsByIp: {},
      partnerFilter: options.partnerFilter || null,
      partnerFilters: options.partnerFilters || null,
      dvrKeys: options.dvrKeys || null,
      includeIgnored: false,
    });
    const uniqueIps = prelim.dvrs.map((d) => d.dvrIp).filter((ip) => isPingableHost(ip));
    if (uniqueIps.length > 0) {
      pingResultsByIp = await runPingsWithLimit(uniqueIps, 6);
    }
  }

  const built = buildDigifortReportData({
    statusCameras,
    metaCameras,
    mappings,
    condos,
    pingResultsByIp,
    partnerFilter: options.partnerFilter || null,
    partnerFilters: options.partnerFilters || null,
    dvrKeys: options.dvrKeys || null,
    includeIgnored: Boolean(options.includeIgnored),
  });

  return {
    generatedAt: new Date().toISOString(),
    host: cfg.host,
    port: cfg.port,
    pingExecuted: shouldPing && Object.keys(pingResultsByIp).length > 0,
    ...built,
  };
}

/**
 * Monta o Relatório Final Unificado por condomínio, mantendo em duas tabelas separadas:
 * 1) Controle de Acesso (VPN, Faciais/SIP, Controladoras)
 * 2) CFTV (DVRs/NVRs do Digifort + eventuais NVRs manuais cadastrados no condomínio)
 */
function assembleUnifiedFinalReport({
  condosData = [],
  digifortData = null,
  digifortError = null,
  onlyIssues = false,
}) {
  const digiDvrs = Array.isArray(digifortData?.dvrs)
    ? digifortData.dvrs.filter((d) => !d.ignored)
    : [];
  const consumedKeys = new Set();

  const condos = [];
  for (const c of condosData) {
    const allDevs = Array.isArray(c.devices) ? c.devices : [];
    const accessDevices = allDevs.filter((d) => d.type !== "nvr");
    const manualNvrs = allDevs.filter((d) => d.type === "nvr");

    const linkedDigi = digiDvrs.filter((d) => d.condoId != null && Number(d.condoId) === Number(c.id));
    linkedDigi.forEach((d) => consumedKeys.add(d.dvrKey));

    const manualAsDvrs = manualNvrs.map((n) => ({
      dvrKey: `manual_nvr_${n.id}`,
      dvrName: n.name || "NVR / DVR",
      dvrIp: n.ip || "",
      connectionType: n.port && n.port !== "0" ? "ip" : "ip",
      portariaType: "",
      partner: c.partner || "",
      condoId: c.id,
      totalCameras: 0,
      activeCameras: 0,
      workingCameras: 0,
      offlineCameras: 0,
      disabledCameras: 0,
      failingCameras: [],
      pingOnline: n.status === "online",
      pingLatency: n.latency != null ? n.latency : null,
      status: n.status === "online" ? "ok" : "offline",
      isManualNvr: true,
    }));

    const dvrs = [...linkedDigi, ...manualAsDvrs];
    const accessTotal = accessDevices.length;
    const accessOk = accessDevices.filter((d) => {
      const sipOff = d.type === "facial" && d.sip_enabled && d.sip_registered === false;
      return d.status === "online" && !sipOff;
    }).length;
    const accessIssues = accessTotal - accessOk;

    const camerasTotal = linkedDigi.reduce((acc, d) => acc + (Number(d.activeCameras) || 0), 0);
    const camerasOk = linkedDigi.reduce((acc, d) => acc + (Number(d.workingCameras) || 0), 0);
    const camerasOffline = linkedDigi.reduce((acc, d) => acc + (Number(d.offlineCameras) || 0), 0);
    const dvrIssues = dvrs.filter((d) => d.status === "offline" || d.status === "partial").length;

    const hasIssues = accessIssues > 0 || dvrIssues > 0 || camerasOffline > 0;
    if (onlyIssues && !hasIssues) continue;

    const firstPortaria = linkedDigi.find((d) => d.portariaType === "PR" || d.portariaType === "PF")?.portariaType || "";

    condos.push({
      id: c.id,
      name: c.name,
      city: c.city || "",
      partner: c.partner || "",
      portariaType: firstPortaria,
      accessDevices,
      dvrs,
      accessOk,
      accessTotal,
      accessIssues,
      camerasOk,
      camerasTotal,
      camerasOffline,
      dvrsCount: dvrs.length,
      dvrIssues,
      hasIssues,
    });
  }

  const remainingDigi = digiDvrs.filter((d) => !consumedKeys.has(d.dvrKey));
  const unmatchedDvrs = onlyIssues
    ? remainingDigi.filter((d) => d.offlineCameras > 0 || d.pingOnline === false || d.status === "offline" || d.status === "partial")
    : remainingDigi;

  const accessTotal = condos.reduce((acc, c) => acc + c.accessTotal, 0);
  const accessOk = condos.reduce((acc, c) => acc + c.accessOk, 0);
  const accessIssues = condos.reduce((acc, c) => acc + c.accessIssues, 0);

  const allIncludedDvrs = [
    ...condos.flatMap((c) => c.dvrs),
    ...unmatchedDvrs,
  ];
  const dvrsTotal = allIncludedDvrs.length;
  const camerasTotal = allIncludedDvrs.reduce((acc, d) => acc + (Number(d.activeCameras) || 0), 0);
  const camerasOk = allIncludedDvrs.reduce((acc, d) => acc + (Number(d.workingCameras) || 0), 0);
  const camerasOffline = allIncludedDvrs.reduce((acc, d) => acc + (Number(d.offlineCameras) || 0), 0);
  const dvrIssuesCount = allIncludedDvrs.filter((d) => d.status === "offline" || d.status === "partial").length;

  return {
    generatedAt: new Date().toISOString(),
    digifortError: digifortError || null,
    pingExecuted: Boolean(digifortData?.pingExecuted),
    condos,
    unmatchedDvrs,
    summary: {
      condosCount: condos.length,
      accessOk,
      accessTotal,
      accessIssues,
      dvrsTotal,
      camerasOk,
      camerasTotal,
      camerasOffline,
      dvrIssuesCount,
      pendingCount: accessIssues + dvrIssuesCount,
    },
  };
}

module.exports = {
  UNASSIGNED_PARTNER_LABEL,
  isPingableHost,
  parseDvrInfoFromCameraName,
  matchCondoIdByName,
  getDigifortConfig,
  saveDigifortConfig,
  fetchDigifortCamerasAndStatus,
  getDigifortMappings,
  saveDigifortMappings,
  buildDigifortReportData,
  assembleUnifiedFinalReport,
  runDigifortCheck,
};
