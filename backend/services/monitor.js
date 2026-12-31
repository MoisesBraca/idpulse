const axios = require("axios");
const net = require("net");
const dgram = require("dgram");
const os = require("os");
const crypto = require("crypto");
const { execFile } = require("child_process");
const { notifyTelegramEvent, notifyFlappingTelegram, formatDuration } = require("./telegram");
const { decryptSecret } = require("./secrets");

const sessionCache = new Map();
const secBoxCache = new Map();
const SEC_BOX_CACHE_TTL_MS = 10 * 60 * 1000;
const inFlightLogins = new Map();
const httpFailureCounts = new Map();
const sipFailureCounts = new Map();
const flappingNotifiedAt = new Map();
const FLAPPING_THRESHOLD = 4;
const FLAPPING_WINDOW_MS = 2 * 60 * 60 * 1000;

let voipUdpSocket = null;
let voipUdpBindPromise = null;
const pendingVoipProbes = new Map();

function getLocalIpv4() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (!iface.internal && (iface.family === "IPv4" || iface.family === 4)) {
        return iface.address;
      }
    }
  }
  return "127.0.0.1";
}

function cleanupVoipProbe(callId) {
  const entry = pendingVoipProbes.get(callId);
  if (!entry) return null;
  pendingVoipProbes.delete(callId);
  for (const t of entry.timers) clearTimeout(t);
  return entry;
}

function resetVoipUdpSocket() {
  voipUdpSocket = null;
  voipUdpBindPromise = null;
}

function closeVoipSocket() {
  for (const callId of Array.from(pendingVoipProbes.keys())) {
    const entry = cleanupVoipProbe(callId);
    if (entry && !entry.settled) {
      entry.settled = true;
      entry.resolve({ online: false, latency: null });
    }
  }
  const sock = voipUdpSocket;
  resetVoipUdpSocket();
  if (sock) {
    try { sock.close(); } catch { /* ignore */ }
  }
}

function getVoipUdpSocket() {
  if (voipUdpSocket && voipUdpBindPromise) return voipUdpBindPromise;

  const sock = dgram.createSocket("udp4");
  voipUdpSocket = sock;

  sock.on("message", (msg) => {
    const text = msg.toString("utf8");
    if (!/^SIP\/2\.0\s+\d{3}/i.test(text)) return;

    for (const [callId, entry] of pendingVoipProbes.entries()) {
      if (text.includes(callId) || (entry.branch && text.includes(entry.branch))) {
        cleanupVoipProbe(callId);
        if (!entry.settled) {
          entry.settled = true;
          entry.resolve({ online: true, latency: Math.max(1, Date.now() - entry.lastSentAt) });
        }
        break;
      }
    }
  });

  sock.on("error", () => {
    if (voipUdpSocket === sock) resetVoipUdpSocket();
  });

  sock.on("close", () => {
    if (voipUdpSocket === sock) resetVoipUdpSocket();
  });

  voipUdpBindPromise = new Promise((resolve, reject) => {
    const onBindError = (err) => {
      if (voipUdpSocket === sock) resetVoipUdpSocket();
      try { sock.close(); } catch { /* ignore */ }
      reject(err);
    };
    sock.once("error", onBindError);
    sock.bind(0, () => {
      sock.removeListener("error", onBindError);
      try { sock.unref(); } catch { /* ignore */ }
      resolve(sock);
    });
  });

  return voipUdpBindPromise;
}

function resetDeviceFailureCounters(deviceId) {
  if (deviceId == null) {
    httpFailureCounts.clear();
    sipFailureCounts.clear();
    return;
  }
  const key = String(deviceId);
  httpFailureCounts.delete(key);
  sipFailureCounts.delete(key);
}

function sanitizeHost(ip) {
  return String(ip || "").replace(/^https?:\/\//i, "").replace(/\/.*$/, "").trim();
}

function buildBaseUrl(d) {
  const cleanHost = sanitizeHost(d.ip);
  const cleanPort = String(d.port || "80").replace(/[^\d]/g, "") || "80";
  return `http://${cleanHost}:${cleanPort}`;
}

/** Executa ping ICMP (2 pacotes) sem abrir janela CMD no Windows */
function testDevicePing(d) {
  const host = sanitizeHost(d.ip);
  if (!host) return Promise.resolve({ online: false, latency: null });

  const isWin = process.platform === "win32";
  const args = isWin ? ["-n", "2", "-w", "2500", host] : ["-c", "2", "-W", "3", host];
  const t0 = Date.now();

  return new Promise((resolve) => {
    execFile("ping", args, { timeout: 8000, windowsHide: true }, (err, stdout = "") => {
      const out = String(stdout);
      const hasReply = /TTL=\d+/i.test(out) || /ttl=\d+/i.test(out);

      if (!hasReply && err) {
        return resolve({ online: false, latency: null });
      }
      if (!hasReply) {
        return resolve({ online: false, latency: null });
      }

      let latency = null;
      const avgWin = out.match(/(?:M[ée]dia|Average)\s*=\s*(\d+)\s*ms/i);
      const timeMatch = out.match(/(?:tempo|time)[=<]\s*(\d+(?:\.\d+)?)\s*ms/i);
      const unixAvg = out.match(/=\s*[\d.]+\/([\d.]+)\//);

      if (avgWin) latency = parseInt(avgWin[1], 10);
      else if (unixAvg) latency = Math.round(parseFloat(unixAvg[1]));
      else if (timeMatch) latency = Math.max(1, Math.round(parseFloat(timeMatch[1])));
      else latency = Math.max(1, Date.now() - t0);

      resolve({ online: true, latency });
    });
  });
}

/** Testa conectividade TCP rápida em uma porta (ideal para NVR/DVR sem puxar vídeo) */
function testDeviceTcp(d) {
  const host = sanitizeHost(d.ip);
  const port = Number(String(d.port || "").replace(/[^\d]/g, ""));
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return testDevicePing(d);
  }

  return new Promise((resolve) => {
    const t0 = Date.now();
    let settled = false;
    const sock = new net.Socket();

    const done = (online, latency = null) => {
      if (settled) return;
      settled = true;
      sock.destroy();
      resolve({ online, latency });
    };

    sock.setTimeout(4000);
    sock.once("connect", () => done(true, Math.max(1, Date.now() - t0)));
    sock.once("timeout", () => done(false, null));
    sock.once("error", () => done(false, null));
    sock.connect(port, host);
  });
}

/**
 * Testa um servidor VoIP/PABX enviando pacote SIP OPTIONS via UDP (padrão porta 5060).
 * Reutiliza um socket UDP persistente (evita flood de conntrack no MikroTik) e faz
 * retransmissões no mesmo Call-ID/branch (RFC 3261) antes de recorrer ao fallback TCP.
 * Qualquer resposta SIP/2.0 (200, 401, 403, 404, 405...) confirma que o serviço SIP está vivo.
 */
async function testDeviceVoip(d, options = {}) {
  const host = sanitizeHost(d.ip);
  const port = Number(String(d.port || "5060").replace(/[^\d]/g, "")) || 5060;
  if (!host || !Number.isInteger(port) || port < 1 || port > 65535) {
    return { online: false, latency: null };
  }

  const timeoutMs = Number.isFinite(options.timeoutMs) && options.timeoutMs > 0 ? options.timeoutMs : 4500;
  const retryDelaysMs = Array.isArray(options.retryDelaysMs) ? options.retryDelaysMs : [1000, 2200];
  const skipTcpFallback = Boolean(options.skipTcpFallback);

  const fallback = async () => {
    if (skipTcpFallback) return { online: false, latency: null };
    return testDeviceTcp({ ip: host, port: String(port) });
  };

  let sock;
  try {
    sock = await getVoipUdpSocket();
  } catch {
    return fallback();
  }

  const localPort = sock.address().port;
  const localIp = getLocalIpv4();
  const branch = `z9hG4bK${crypto.randomBytes(6).toString("hex")}`;
  const tag = crypto.randomBytes(4).toString("hex");
  const callId = `${crypto.randomBytes(6).toString("hex")}@idpulse`;

  const packet = Buffer.from(
    [
      `OPTIONS sip:${host}:${port} SIP/2.0`,
      `Via: SIP/2.0/UDP ${localIp}:${localPort};branch=${branch};rport`,
      `Max-Forwards: 70`,
      `To: <sip:${host}:${port}>`,
      `From: "IDPulse" <sip:monitor@idpulse.local>;tag=${tag}`,
      `Call-ID: ${callId}`,
      `CSeq: 1 OPTIONS`,
      `Contact: <sip:monitor@${localIp}:${localPort}>`,
      `Accept: application/sdp`,
      `Content-Length: 0`,
      "",
      "",
    ].join("\r\n"),
    "utf8"
  );

  return new Promise((resolve) => {
    const entry = {
      resolve,
      timers: [],
      lastSentAt: Date.now(),
      branch,
      settled: false,
    };
    pendingVoipProbes.set(callId, entry);

    const failAndFallback = () => {
      cleanupVoipProbe(callId);
      if (entry.settled) return;
      entry.settled = true;
      fallback().then(resolve);
    };

    const sendPacket = () => {
      if (entry.settled || !voipUdpSocket || voipUdpSocket !== sock) return;
      entry.lastSentAt = Date.now();
      try {
        sock.send(packet, port, host, (err) => {
          if (err) failAndFallback();
        });
      } catch {
        failAndFallback();
      }
    };

    for (const delay of retryDelaysMs) {
      if (delay > 0 && delay < timeoutMs) {
        const t = setTimeout(sendPacket, delay);
        entry.timers.push(t);
      }
    }

    const timeoutTimer = setTimeout(failAndFallback, timeoutMs);
    entry.timers.push(timeoutTimer);

    sendPacket();
  });
}

function clearDeviceSession(deviceId) {
  const key = String(deviceId);
  sessionCache.delete(key);
  secBoxCache.delete(key);
}

/** Faz login no dispositivo e retorna um session token (com deduplicação de chamadas concorrentes) */
async function loginDevice(d) {
  const key = d.id != null ? String(d.id) : null;
  if (key && inFlightLogins.has(key)) {
    return inFlightLogins.get(key);
  }

  const doLogin = (async () => {
    const baseUrl = buildBaseUrl(d);
    const url = `${baseUrl}/login.fcgi`;
    try {
      const res = await axios.post(url, { login: d.login, password: decryptSecret(d.senha) }, { timeout: 5000 });
      if (res.data?.session) {
        if (key) sessionCache.set(key, res.data.session);
        return { success: true, session: res.data.session };
      }
      return { success: false, error: "Nenhum session token retornado" };
    } catch (err) {
      return { success: false, error: err.message };
    } finally {
      if (key) inFlightLogins.delete(key);
    }
  })();

  if (key) inFlightLogins.set(key, doLogin);
  return doLogin;
}

async function testDeviceHttp(d) {
  const baseUrl = buildBaseUrl(d);
  const url = `${baseUrl}/get_ids`;
  const t0 = Date.now();
  try {
    await axios.get(url, {
      auth: { username: d.login, password: decryptSecret(d.senha) },
      timeout: 5000,
    });
    return { online: true, latency: Date.now() - t0 };
  } catch (err) {
    const latency = Date.now() - t0;
    if (err.response) {
      if (err.response.status >= 500) {
        return { online: false, latency: null, warning: `HTTP ${err.response.status}` };
      }
      return { online: true, latency, warning: `HTTP ${err.response.status}` };
    }
    return { online: false, latency: null };
  }
}

async function fetchSipStatusWithSession(baseUrl, session) {
  const url = `${baseUrl}/get_sip_status.fcgi?session=${encodeURIComponent(session)}`;
  const res = await axios.post(url, {}, { timeout: 5000 });
  const data = res.data || {};
  const status = data.status;
  const inCall = data.in_call;

  return {
    registered: status === 200,
    sipStatus: status ?? -1,
    inCall: inCall ?? false,
    queryFailed: false,
  };
}

/**
 * Consulta o status SIP do dispositivo.
 * Reutiliza session token em cache e refaz login automaticamente se expirar.
 */
async function testDeviceSip(d, existingSession = null) {
  const baseUrl = buildBaseUrl(d);
  let session = existingSession || (d.id != null ? sessionCache.get(String(d.id)) : null);

  if (!session) {
    const loginResult = await loginDevice(d);
    if (!loginResult.success) {
      console.warn(`[SIP] Falha ao logar no dispositivo ${d.id || d.ip}: ${loginResult.error}`);
      return { registered: false, sipStatus: -2, sipError: loginResult.error, queryFailed: true };
    }
    session = loginResult.session;
  }

  try {
    return await fetchSipStatusWithSession(baseUrl, session);
  } catch (err) {
    const httpStatus = err.response?.status;
    if (!existingSession && (httpStatus === 401 || httpStatus === 403)) {
      clearDeviceSession(d.id);
      const relogin = await loginDevice(d);
      if (!relogin.success) {
        return { registered: false, sipStatus: -2, sipError: relogin.error, queryFailed: true };
      }
      try {
        return await fetchSipStatusWithSession(baseUrl, relogin.session);
      } catch (retryErr) {
        console.warn(`[SIP] Erro após relogin no dispositivo ${d.id || d.ip}: ${retryErr.message}`);
        return { registered: false, sipStatus: -1, sipError: retryErr.message, queryFailed: true };
      }
    }
    console.warn(`[SIP] Erro ao consultar status do dispositivo ${d.id || d.ip}: ${err.message}`);
    return { registered: false, sipStatus: -1, sipError: err.message, queryFailed: true };
  }
}

async function logTransition(db, d, newStatus, newSipRegistered, sipResult, durationSeconds) {
  const httpChanged = d.status !== newStatus && !(d.status === "checking" && newStatus === "online");
  const sipChanged =
    d.sip_enabled &&
    d.sip_registered !== newSipRegistered &&
    !(d.sip_registered === null && newSipRegistered === true);

  if (!httpChanged && !sipChanged) return;

  let condoName = d.condo_name;
  if (!condoName) {
    const condoRes = await db.query("SELECT name FROM condos WHERE id = $1", [d.condo_id]);
    condoName = condoRes.rows[0]?.name || "Desconhecido";
  }

  const isVpn = d.type === "vpn";
  const isNvr = d.type === "nvr";
  const isVoip = d.type === "voip";
  let affectedCount = 0;
  if (isVpn && newStatus === "offline") {
    try {
      const countRes = await db.query(
        "SELECT id FROM devices WHERE condo_id = $1 AND type != 'vpn'",
        [d.condo_id]
      );
      affectedCount = countRes.rows.length;
    } catch { /* ignore */ }
  }

  const durLabel = durationSeconds ? ` (ficou fora por ${formatDuration(durationSeconds)})` : "";
  const events = [];
  if (httpChanged) {
    events.push({
      condo_id: d.condo_id,
      condo_name: condoName,
      device_id: d.id,
      device_name: d.name,
      ip: d.ip,
      port: isVpn ? "0" : d.port,
      event_type: isVpn ? "VPN" : isVoip ? "VOIP" : isNvr ? "NVR" : "HTTP",
      status: isVpn
        ? (newStatus === "online" ? "VPN OK" : "VPN OFF")
        : isVoip
          ? (newStatus === "online" ? "VOIP OK" : "VOIP OFF")
          : (newStatus === "online" ? "ONLINE" : "OFFLINE"),
      details: isVpn
        ? (newStatus === "online" ? `Túnel VPN restabelecido${durLabel}` : "Sem resposta ICMP (Ping)")
        : isVoip
          ? (newStatus === "online"
              ? `Servidor VoIP restabelecido${durLabel}`
              : `Sem resposta SIP OPTIONS (porta ${d.port || "5060"})`)
          : isNvr
            ? (newStatus === "online"
                ? `NVR/DVR restabelecido${durLabel}`
                : (d.port && d.port !== "0" ? `Porta TCP ${d.port} sem resposta` : "Sem resposta ICMP (Ping)"))
            : (newStatus === "online" ? `Conexão restabelecida${durLabel}` : "Sem resposta HTTP"),
      sip_ramal: d.sip_ramal,
      duration_seconds: newStatus === "online" ? durationSeconds : null,
    });
  }
  if (sipChanged && newSipRegistered !== null) {
    events.push({
      condo_id: d.condo_id,
      condo_name: condoName,
      device_id: d.id,
      device_name: d.name,
      ip: d.ip,
      port: d.port,
      event_type: "SIP",
      status: newSipRegistered ? "SIP OK" : "SIP OFF",
      details: newSipRegistered
        ? `Ramal registrado (200)${durLabel}`
        : `Falha SIP (código ${sipResult.sipStatus ?? "N/A"})`,
      sip_ramal: d.sip_ramal,
      duration_seconds: newSipRegistered ? durationSeconds : null,
    });
  }

  for (const ev of events) {
    await db.query(
      `INSERT INTO events (condo_id, condo_name, device_id, device_name, ip, port, event_type, status, details, sip_ramal, duration_seconds)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
      [
        ev.condo_id,
        ev.condo_name,
        ev.device_id,
        ev.device_name,
        ev.ip,
        ev.port,
        ev.event_type,
        ev.status,
        ev.details,
        ev.sip_ramal,
        ev.duration_seconds,
      ]
    );
    notifyTelegramEvent(db, ev, { affectedCount }).catch(() => {});

    // Detector de Instabilidade Crônica (Flapping): 4+ quedas nas últimas 2 horas
    const isDrop = ev.status === "OFFLINE" || ev.status === "VPN OFF" || ev.status === "SIP OFF";
    if (isDrop && ev.device_id) {
      try {
        const lastAlert = flappingNotifiedAt.get(ev.device_id) || 0;
        if (Date.now() - lastAlert >= FLAPPING_WINDOW_MS) {
          const since = new Date(Date.now() - FLAPPING_WINDOW_MS);
          const countRes = await db.query(
            `SELECT COUNT(*) AS cnt FROM events
             WHERE device_id = $1 AND created_at >= $2
               AND status IN ('OFFLINE', 'VPN OFF', 'SIP OFF')`,
            [ev.device_id, since]
          );
          const dropCount = Number(countRes.rows[0]?.cnt || 0);
          if (dropCount >= FLAPPING_THRESHOLD) {
            flappingNotifiedAt.set(ev.device_id, Date.now());
            notifyFlappingTelegram(db, ev, dropCount).catch(() => {});
          }
        }
      } catch { /* ignore */ }
    }
  }
}

async function checkDevice(db, d, options = {}) {
  const isVpn = d.type === "vpn";
  const isNvr = d.type === "nvr";
  const isVoip = d.type === "voip";
  const devKey = String(d.id);
  const manual = Boolean(options.manual);
  const deviceThreshold = manual ? 1 : Math.max(1, Number(options.deviceFailureThreshold) || 2);
  const voipThreshold = manual ? 1 : Math.max(1, Number(options.voipFailureThreshold) || 3);
  const retryDelayMs = options.retryDelayMs;

  const runProbe = () => {
    if (isVpn) return testDevicePing(d);
    if (isVoip) return testDeviceVoip(d);
    if (isNvr) return (d.port && d.port !== "0") ? testDeviceTcp(d) : testDevicePing(d);
    return testDeviceHttp(d);
  };

  let httpResult = await runProbe();

  // Rechecagem anti-falso-alarme intra-ciclo:
  // - VPN / VoIP: aguarda 3s e confirma
  // - Facial / Centralizadora / NVR: aguarda 2s e confirma
  if (!httpResult.online && d.status !== "offline") {
    const waitMs = Number.isFinite(retryDelayMs) ? retryDelayMs : (isVpn || isVoip ? 3000 : 2000);
    if (waitMs > 0) {
      await new Promise((resolve) => setTimeout(resolve, waitMs));
    }
    httpResult = await runProbe();
  }

  let newStatus;
  if (httpResult.online) {
    httpFailureCounts.delete(devKey);
    newStatus = "online";
  } else if (d.status === "online" && !manual) {
    const threshold = isVoip ? voipThreshold : deviceThreshold;
    const count = (httpFailureCounts.get(devKey) || 0) + 1;
    httpFailureCounts.set(devKey, count);
    if (count < threshold) {
      console.log(`[Monitor] ${d.name}: falha ${count}/${threshold} — aguardando confirmação`);
      const touchRes = await db.query(
        `UPDATE devices SET last_checked = NOW() WHERE id = $1 RETURNING *`,
        [d.id]
      );
      return touchRes.rows[0] || d;
    }
    newStatus = "offline";
  } else {
    newStatus = "offline";
  }

  let sipResult = { registered: null, sipStatus: null, queryFailed: false };
  let newSipRegistered = d.sip_enabled ? sipResult.registered : null;
  let newSipStatus = d.sip_enabled ? sipResult.sipStatus : null;

  if (!isVpn && !isNvr && !isVoip && d.sip_enabled && httpResult.online) {
    sipResult = await testDeviceSip(d);
    // Rechecagem anti-falso-alarme de SIP se estava registrado (ou indefinido) e falhou
    if (sipResult.registered === false && d.sip_registered !== false) {
      const sipWaitMs = Number.isFinite(retryDelayMs)
        ? retryDelayMs
        : (sipResult.queryFailed || sipResult.sipStatus === 100 || sipResult.sipStatus === 0 ? 3500 : 2000);
      if (sipWaitMs > 0) {
        await new Promise((resolve) => setTimeout(resolve, sipWaitMs));
      }
      sipResult = await testDeviceSip(d);
    }

    if (sipResult.registered === true) {
      sipFailureCounts.delete(devKey);
      newSipRegistered = true;
      newSipStatus = sipResult.sipStatus;
    } else if (sipResult.registered === false) {
      if (d.sip_registered === true && !manual) {
        const sipCount = (sipFailureCounts.get(devKey) || 0) + 1;
        sipFailureCounts.set(devKey, sipCount);
        if (sipCount < voipThreshold) {
          console.log(`[Monitor] ${d.name} [SIP]: falha ${sipCount}/${voipThreshold} (código ${sipResult.sipStatus}) — aguardando confirmação`);
          newSipRegistered = true;
          newSipStatus = d.sip_status ?? 200;
        } else {
          newSipRegistered = false;
          newSipStatus = sipResult.sipStatus;
        }
      } else if (d.sip_registered === null && sipResult.queryFailed && !manual) {
        newSipRegistered = null;
        newSipStatus = sipResult.sipStatus;
      } else {
        newSipRegistered = false;
        newSipStatus = sipResult.sipStatus;
      }
    }
  }

  const isNowFailing = newStatus === "offline" || (d.sip_enabled && newSipRegistered === false);
  let durationSeconds = null;
  if (!isNowFailing && d.offline_since) {
    const startMs = new Date(d.offline_since).getTime();
    if (!Number.isNaN(startMs)) {
      durationSeconds = Math.max(1, Math.round((Date.now() - startMs) / 1000));
    }
  }

  const newOfflineSince = isNowFailing
    ? (d.offline_since || new Date().toISOString())
    : null;

  await logTransition(db, d, newStatus, newSipRegistered, sipResult, durationSeconds);

  const updateRes = await db.query(
    `UPDATE devices
     SET status = $1, latency = $2, sip_registered = $3, sip_status = $4, offline_since = $5, last_checked = NOW()
     WHERE id = $6
     RETURNING *`,
    [newStatus, httpResult.latency, newSipRegistered, newSipStatus, newOfflineSince, d.id]
  );

  return updateRes.rows[0];
}

async function rebootDevice(d) {
  const baseUrl = buildBaseUrl(d);
  const loginResult = await loginDevice(d);
  if (!loginResult.success) {
    return { success: false, error: `Falha no login: ${loginResult.error}` };
  }
  try {
    const url = `${baseUrl}/reboot.fcgi?session=${encodeURIComponent(loginResult.session)}`;
    // Firmware Control iD exige objeto JSON "{}" no POST de /reboot.fcgi
    await axios.post(url, {}, {
      headers: { "Content-Type": "application/json" },
      timeout: 6000,
    });
    clearDeviceSession(d.id);
    return { success: true };
  } catch (err) {
    // Dispositivo reinicia imediatamente e pode encerrar a conexão antes de enviar resposta HTTP
    const msg = String(err.message || "").toLowerCase();
    if (
      err.code === "ECONNRESET" ||
      err.code === "ECONNABORTED" ||
      err.code === "ETIMEDOUT" ||
      msg.includes("socket hang up")
    ) {
      clearDeviceSession(d.id);
      return { success: true };
    }
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data || "")}`
      : err.message;
    return { success: false, error: detail };
  }
}

function normalizePositiveIdString(value) {
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value) || value <= 0) return null;
    return String(value);
  }
  if (typeof value === "string") {
    const trimmed = value.trim();
    if (/^[1-9]\d*$/.test(trimmed)) return trimmed;
  }
  return null;
}

function parseControlIdJsonSafe(raw) {
  if (raw && typeof raw === "object") return raw;
  if (typeof raw !== "string") return null;
  const trimmed = raw.trim();
  if (!trimmed) return null;
  try {
    // Preserva IDs de 64 bits da Control iD (ex.: 122641794705017745) sem arredondamento IEEE-754
    const safe = trimmed.replace(/"id"\s*:\s*(\d{15,})/g, '"id":"$1"');
    return JSON.parse(safe);
  } catch {
    return null;
  }
}

function toTargetId(idStr) {
  try {
    const bi = BigInt(idStr);
    if (bi <= BigInt(Number.MAX_SAFE_INTEGER)) return Number(idStr);
  } catch {
    // fallback para string
  }
  return idStr;
}

async function discoverSecBoxes(baseUrl, sess, deviceId) {
  const cacheKey = deviceId != null ? String(deviceId) : null;
  if (cacheKey && secBoxCache.has(cacheKey)) {
    const cached = secBoxCache.get(cacheKey);
    if (Date.now() - cached.fetchedAt < SEC_BOX_CACHE_TTL_MS) {
      return cached.secBoxes;
    }
  }

  // Tier 1: consulta em tempo real via doors_state.fcgi (somente leitura)
  try {
    const url = `${baseUrl}/doors_state.fcgi?session=${encodeURIComponent(sess)}`;
    const res = await axios.post(
      url,
      {},
      {
        headers: { "Content-Type": "application/json" },
        timeout: 4000,
        transformResponse: [(d) => d],
      }
    );
    const data = parseControlIdJsonSafe(res.data);
    if (Array.isArray(data?.sec_boxes)) {
      const secBoxes = data.sec_boxes
        .map((item) => {
          const id = normalizePositiveIdString(item?.id);
          if (!id) return null;
          return {
            id,
            name: typeof item?.name === "string" ? item.name.trim() : "",
          };
        })
        .filter(Boolean);
      if (secBoxes.length > 0) {
        if (cacheKey) {
          secBoxCache.set(cacheKey, { secBoxes, fetchedAt: Date.now() });
        }
        return secBoxes;
      }
    }
    if (Array.isArray(data?.doors) && data.doors.length > 0) {
      if (cacheKey) {
        secBoxCache.set(cacheKey, { secBoxes: [], fetchedAt: Date.now() });
      }
      return [];
    }
  } catch (err) {
    const status = err.response?.status;
    if (status === 401 || status === 403) {
      throw err;
    }
    // Segue para Tier 2 se firmware não suportar doors_state.fcgi
  }

  // Tier 2: fallback via tabela de objetos sec_boxs (grafia oficial Control iD, sem o "e")
  try {
    const url = `${baseUrl}/load_objects.fcgi?session=${encodeURIComponent(sess)}`;
    const res = await axios.post(
      url,
      { object: "sec_boxs" },
      {
        headers: { "Content-Type": "application/json" },
        timeout: 4000,
        transformResponse: [(d) => d],
      }
    );
    const data = parseControlIdJsonSafe(res.data);
    const rawList = Array.isArray(data?.sec_boxs)
      ? data.sec_boxs
      : Array.isArray(data?.sec_boxes)
        ? data.sec_boxes
        : [];
    const secBoxes = rawList
      .filter((item) => item?.enabled !== false)
      .map((item) => {
        const id = normalizePositiveIdString(item?.id);
        if (!id) return null;
        return {
          id,
          name: typeof item?.name === "string" ? item.name.trim() : "",
        };
      })
      .filter(Boolean);
    if (cacheKey) {
      secBoxCache.set(cacheKey, { secBoxes, fetchedAt: Date.now() });
    }
    return secBoxes;
  } catch (err) {
    const status = err.response?.status;
    if (status === 401 || status === 403) {
      throw err;
    }
    // Centralizadoras antigas ou firmwares sem suporte ao objeto sec_boxs caem para action="door"
    if (cacheKey) {
      secBoxCache.set(cacheKey, { secBoxes: [], fetchedAt: Date.now() });
    }
    return [];
  }
}

async function openDeviceDoor(d, door = 1, opts = {}) {
  const baseUrl = buildBaseUrl(d);
  const doorNum = Math.min(8, Math.max(1, Number(door) || 1));
  const explicitSecBoxId = normalizePositiveIdString(opts?.secBoxId);
  let session = d.id != null ? sessionCache.get(String(d.id)) : null;

  if (!session) {
    const loginResult = await loginDevice(d);
    if (!loginResult.success) {
      return { success: false, error: `Falha no login: ${loginResult.error}` };
    }
    session = loginResult.session;
  }

  const doOpen = async (sess) => {
    const url = `${baseUrl}/execute_actions.fcgi?session=${encodeURIComponent(sess)}`;
    if (explicitSecBoxId) {
      await axios.post(
        url,
        { actions: [{ action: "sec_box", parameters: `id=${explicitSecBoxId}, reason=3` }] },
        { headers: { "Content-Type": "application/json" }, timeout: 5000 }
      );
      return { method: "sec_box", targetId: toTargetId(explicitSecBoxId), targetName: `SecBox #${explicitSecBoxId}` };
    }

    const secBoxes = await discoverSecBoxes(baseUrl, sess, d.id);
    if (secBoxes.length > 0) {
      const box = secBoxes[doorNum - 1] || secBoxes[0];
      await axios.post(
        url,
        { actions: [{ action: "sec_box", parameters: `id=${box.id}, reason=3` }] },
        { headers: { "Content-Type": "application/json" }, timeout: 5000 }
      );
      return { method: "sec_box", targetId: toTargetId(box.id), targetName: box.name || `SecBox #${box.id}` };
    }

    await axios.post(
      url,
      { actions: [{ action: "door", parameters: `door=${doorNum}` }] },
      { headers: { "Content-Type": "application/json" }, timeout: 5000 }
    );
    return { method: "door", targetId: doorNum, targetName: `Relé ${doorNum}` };
  };

  try {
    const openInfo = await doOpen(session);
    return { success: true, ...openInfo };
  } catch (err) {
    const status = err.response?.status;
    if (status === 401 || status === 403) {
      clearDeviceSession(d.id);
      const relogin = await loginDevice(d);
      if (!relogin.success) {
        return { success: false, error: `Falha no login: ${relogin.error}` };
      }
      try {
        const openInfo = await doOpen(relogin.session);
        return { success: true, ...openInfo };
      } catch (retryErr) {
        return { success: false, error: retryErr.message || "Erro ao acionar porta" };
      }
    }
    const detail = err.response
      ? `HTTP ${err.response.status}: ${JSON.stringify(err.response.data || "")}`
      : err.message;
    return { success: false, error: detail };
  }
}

module.exports = {
  loginDevice,
  testDeviceHttp,
  testDevicePing,
  testDeviceTcp,
  testDeviceVoip,
  testDeviceSip,
  checkDevice,
  clearDeviceSession,
  resetDeviceFailureCounters,
  closeVoipSocket,
  rebootDevice,
  openDeviceDoor,
};
