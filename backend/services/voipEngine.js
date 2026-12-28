const dgram = require("dgram");
const net = require("net");
const dns = require("dns");
const os = require("os");
const crypto = require("crypto");
const { EventEmitter } = require("events");
const { decryptSecret } = require("./secrets");
const { isLicenseActive, hasFeature } = require("./license");
const {
  parseWavToPcm8k,
  pcm8kToWavBuffer,
  generateComfortChimePcm8k,
  synthesizePtBrTtsToPcm8k,
  buildAiLoopFrames,
} = require("./voipAiAudio");

const DEFAULT_AI_GREETING =
  "Olá! Todos os nossos operadores estão em atendimento no momento. Aguarde só um minutinho que você já será atendido.";

const DEFAULT_QUICK_DIRECTORY = [
  { name: "Posto 2", ext: "1002" },
  { name: "Posto 3", ext: "1003" },
  { name: "Supervisão", ext: "1099" },
  { name: "Ronda", ext: "1088" },
];

const ALLOWED_DISPOSITIONS = new Set([
  "",
  "entrega",
  "visitante",
  "prestador",
  "morador",
  "emergencia",
  "outro",
]);

function parseContactsJsonSafe(raw) {
  if (Array.isArray(raw)) return raw;
  if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed
          .filter((c) => c && typeof c === "object")
          .map((c) => ({
            role: String(c.role || "").trim().slice(0, 40),
            name: String(c.name || "").trim().slice(0, 60),
            ext: String(c.ext || "").trim().slice(0, 30),
          }))
          .filter((c) => c.role || c.name || c.ext)
          .slice(0, 12);
      }
    } catch { /* ignora */ }
  }
  return [];
}

// ============================================================================
// G.711 Codecs (PCMU / u-law PT=0 & PCMA / A-law PT=8) — 8kHz, 160B / 20ms
// ============================================================================
const ULAW_BIAS = 0x84;
const ULAW_CLIP = 32635;

function linearToUlawSample(sample) {
  let sign = (sample >> 8) & 0x80;
  if (sign !== 0) sample = -sample;
  if (sample > ULAW_CLIP) sample = ULAW_CLIP;
  sample += ULAW_BIAS;
  let exponent = 7;
  for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
    // find highest bit
  }
  const mantissa = (sample >> (exponent + 3)) & 0x0f;
  return (~(sign | (exponent << 4) | mantissa)) & 0xff;
}

function ulawToLinearSample(uVal) {
  uVal = (~uVal) & 0xff;
  const sign = uVal & 0x80;
  const exponent = (uVal >> 4) & 0x07;
  const mantissa = uVal & 0x0f;
  let sample = ((mantissa << 3) + ULAW_BIAS) << exponent;
  sample -= ULAW_BIAS;
  return sign !== 0 ? -sample : sample;
}

function linearToAlawSample(sample) {
  let sign = (~sample >> 8) & 0x80;
  if (sign === 0) sample = -sample;
  if (sample > 32635) sample = 32635;
  let comp;
  if (sample >= 256) {
    let exponent = 7;
    for (let expMask = 0x4000; (sample & expMask) === 0 && exponent > 0; exponent--, expMask >>= 1) {
      // find exponent
    }
    const mantissa = (sample >> (exponent + 3)) & 0x0f;
    comp = (exponent << 4) | mantissa;
  } else {
    comp = sample >> 4;
  }
  return (comp ^ (sign ^ 0x55)) & 0xff;
}

function alawToLinearSample(aVal) {
  aVal ^= 0x55;
  let t = (aVal & 0x0f) << 4;
  const seg = (aVal & 0x70) >> 4;
  if (seg === 0) t += 8;
  else if (seg === 1) t += 0x108;
  else t = (t + 0x108) << (seg - 1);
  return (aVal & 0x80) !== 0 ? t : -t;
}

const ULAW_DECODE_TABLE = new Int16Array(256);
const ALAW_DECODE_TABLE = new Int16Array(256);
for (let i = 0; i < 256; i++) {
  ULAW_DECODE_TABLE[i] = ulawToLinearSample(i);
  ALAW_DECODE_TABLE[i] = alawToLinearSample(i);
}

function pcm16ToG711(pcmBuf, payloadType = 0) {
  const samples = Math.floor(pcmBuf.length / 2);
  const out = Buffer.allocUnsafe(samples);
  const enc = payloadType === 8 ? linearToAlawSample : linearToUlawSample;
  for (let i = 0; i < samples; i++) {
    out[i] = enc(pcmBuf.readInt16LE(i * 2));
  }
  return out;
}

function g711ToPcm16(g711Buf, payloadType = 0) {
  const table = payloadType === 8 ? ALAW_DECODE_TABLE : ULAW_DECODE_TABLE;
  const out = Buffer.allocUnsafe(g711Buf.length * 2);
  for (let i = 0; i < g711Buf.length; i++) {
    out.writeInt16LE(table[g711Buf[i]], i * 2);
  }
  return out;
}

// ============================================================================
// Utilitários SIP (RFC 3261 + MD5 Digest Auth + SDP)
// ============================================================================
function getLocalIpv4() {
  const ifaces = os.networkInterfaces();
  for (const name of Object.keys(ifaces)) {
    for (const iface of ifaces[name] || []) {
      if (iface.family === "IPv4" && !iface.internal) {
        return iface.address;
      }
    }
  }
  return "127.0.0.1";
}

function randomHex(bytes = 6) {
  return crypto.randomBytes(bytes).toString("hex");
}

function md5(str) {
  return crypto.createHash("md5").update(str).digest("hex");
}

const COMPACT_HEADERS = {
  v: "via",
  f: "from",
  t: "to",
  i: "call-id",
  c: "content-type",
  l: "content-length",
  m: "contact",
  e: "content-encoding",
  k: "supported",
};

function parseSipMessage(raw) {
  const text = Buffer.isBuffer(raw) ? raw.toString("utf8") : String(raw || "");
  const sepIdx = text.indexOf("\r\n\r\n");
  const headPart = sepIdx >= 0 ? text.slice(0, sepIdx) : text;
  const body = sepIdx >= 0 ? text.slice(sepIdx + 4) : "";
  const lines = headPart.split(/\r?\n/);
  if (!lines.length || !lines[0].trim()) return null;

  const firstLine = lines[0].trim();
  const isResponse = firstLine.startsWith("SIP/2.0");
  let statusCode = 0;
  let reason = "";
  let method = "";
  let requestUri = "";

  if (isResponse) {
    const m = firstLine.match(/^SIP\/2\.0\s+(\d{3})\s*(.*)$/);
    if (!m) return null;
    statusCode = parseInt(m[1], 10);
    reason = m[2] || "";
  } else {
    const m = firstLine.match(/^([A-Z]+)\s+(\S+)\s+SIP\/2\.0$/);
    if (!m) return null;
    method = m[1];
    requestUri = m[2];
  }

  const headers = {};
  const viaList = [];
  for (let i = 1; i < lines.length; i++) {
    const idx = lines[i].indexOf(":");
    if (idx <= 0) continue;
    let key = lines[i].slice(0, idx).trim().toLowerCase();
    if (COMPACT_HEADERS[key]) key = COMPACT_HEADERS[key];
    const val = lines[i].slice(idx + 1).trim();
    if (key === "via") viaList.push(val);
    if (headers[key] === undefined) headers[key] = val;
    else headers[key] += `, ${val}`;
  }

  const cseqMatch = (headers.cseq || "").match(/^(\d+)\s+([A-Z]+)/);
  const cseqNum = cseqMatch ? parseInt(cseqMatch[1], 10) : 0;
  const cseqMethod = cseqMatch ? cseqMatch[2] : "";

  return {
    isResponse,
    statusCode,
    reason,
    method,
    requestUri,
    headers,
    viaList,
    callId: headers["call-id"] || "",
    cseqNum,
    cseqMethod,
    body,
  };
}

function parseNameAddr(headerVal) {
  const s = String(headerVal || "").trim();
  const displayMatch = s.match(/^"?([^"<]*)"?\s*<([^>]+)>/);
  const uri = displayMatch ? displayMatch[2] : (s.match(/<([^>]+)>/)?.[1] || s.split(";")[0].trim());
  const displayName = displayMatch ? displayMatch[1].trim() : "";
  const userMatch = uri.match(/^sips?:([^@;>]+)/i);
  const user = userMatch ? userMatch[1] : uri;
  const tagMatch = s.match(/;tag=([^;\s>]+)/i);
  const tag = tagMatch ? tagMatch[1] : "";
  return { displayName, uri, user, tag };
}

function parseAuthChallenge(headerVal) {
  const s = String(headerVal || "").trim();
  const params = {};
  const regex = /(\w+)=(?:"([^"]*)"|([^,\s]+))/g;
  let m;
  while ((m = regex.exec(s)) !== null) {
    params[m[1].toLowerCase()] = m[2] !== undefined ? m[2] : m[3];
  }
  return params;
}

function buildDigestHeader({ challenge, username, password, method, uri, headerName = "Authorization" }) {
  const realm = challenge.realm || "";
  const nonce = challenge.nonce || "";
  const opaque = challenge.opaque || "";
  const qopRaw = challenge.qop || "";
  const hasAuthQop = qopRaw.split(",").map((x) => x.trim()).includes("auth");

  const ha1 = md5(`${username}:${realm}:${password}`);
  const ha2 = md5(`${method}:${uri}`);

  if (hasAuthQop) {
    const nc = "00000001";
    const cnonce = randomHex(8);
    const response = md5(`${ha1}:${nonce}:${nc}:${cnonce}:auth:${ha2}`);
    let val = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5, qop=auth, nc=${nc}, cnonce="${cnonce}"`;
    if (opaque) val += `, opaque="${opaque}"`;
    return `${headerName}: ${val}`;
  }

  const response = md5(`${ha1}:${nonce}:${ha2}`);
  let val = `Digest username="${username}", realm="${realm}", nonce="${nonce}", uri="${uri}", response="${response}", algorithm=MD5`;
  if (opaque) val += `, opaque="${opaque}"`;
  return `${headerName}: ${val}`;
}

function parseSdp(sdpText) {
  const lines = String(sdpText || "").split(/\r?\n/);
  let ip = "";
  let port = 0;
  let payloadType = 0; // default PCMU
  let dtmfPt = 101;
  let direction = "sendrecv";

  for (const line of lines) {
    if (line.startsWith("c=IN IP4 ")) {
      ip = line.slice(9).trim().split("/")[0];
    } else if (line.startsWith("m=audio ")) {
      const parts = line.slice(8).trim().split(/\s+/);
      port = parseInt(parts[0], 10) || 0;
      const codecs = parts.slice(2).map((x) => parseInt(x, 10));
      if (codecs.includes(0)) payloadType = 0;
      else if (codecs.includes(8)) payloadType = 8;
    } else if (line.startsWith("a=rtpmap:")) {
      const m = line.match(/^a=rtpmap:(\d+)\s+telephone-event\/8000/i);
      if (m) dtmfPt = parseInt(m[1], 10);
    } else if (line === "a=sendonly" || line === "a=recvonly" || line === "a=inactive" || line === "a=sendrecv") {
      direction = line.slice(2);
    }
  }
  return { ip, port, payloadType, dtmfPt, direction };
}

function buildSdp({ localIp, rtpPort, direction = "sendrecv", payloadType = 0 }) {
  const codecs = payloadType === 8 ? "8 0 101" : "0 8 101";
  const sid = Math.floor(Date.now() / 1000);
  return [
    "v=0",
    `o=idpulse ${sid} ${sid} IN IP4 ${localIp}`,
    "s=ID Pulse VoIP",
    `c=IN IP4 ${localIp}`,
    "t=0 0",
    `m=audio ${rtpPort} RTP/AVP ${codecs}`,
    "a=rtpmap:0 PCMU/8000",
    "a=rtpmap:8 PCMA/8000",
    "a=rtpmap:101 telephone-event/8000",
    "a=fmtp:101 0-16",
    "a=ptime:20",
    `a=${direction}`,
    "",
  ].join("\r\n");
}

const STUN_MAGIC_COOKIE = 0x2112a442;
const STUN_HOST = process.env.VOIP_STUN_HOST || "stun.3cx.com";
const STUN_PORT = Number(process.env.VOIP_STUN_PORT) || 3478;

const DEFAULT_REGISTER_EXPIRES = 60;
const DEFAULT_REGISTER_REFRESH_MS = 35 * 1000;
const NAT_KEEPALIVE_MS = 15 * 1000;
const REG_WATCHDOG_MS = 4000;
const REG_WATCHDOG_MAX_MISSES = 2;
const RECOVERY_BACKOFF_MS = [3000, 5000, 8000, 12000];
const DEFAULT_RING_TIMEOUT_MS = 50 * 1000;
const DEFAULT_RTP_INACTIVITY_MS = 35 * 1000;
const DEFAULT_DIAL_TIMEOUT_MS = 45 * 1000;
const DEFAULT_OK_RETRANSMIT_MS = [500, 1000, 2000, 4000];
const WS_AUDIO_BACKPRESSURE_BYTES = 65536;

function normalizeCallerKey(val) {
  return String(val || "").replace(/[^0-9a-zA-Z]/g, "").toLowerCase();
}

function isSameCaller(aCaller, bCaller, aDeviceId = null, bDeviceId = null) {
  if (aDeviceId && bDeviceId && Number(aDeviceId) === Number(bDeviceId)) {
    return true;
  }
  const ka = normalizeCallerKey(aCaller);
  const kb = normalizeCallerKey(bCaller);
  if (!ka || !kb) return false;
  if (ka === kb) return true;
  if (ka.length >= 4 && kb.length >= 4 && (ka.endsWith(kb) || kb.endsWith(ka))) {
    return true;
  }
  return false;
}

function buildStunBindingRequest() {
  const buf = Buffer.alloc(20);
  buf.writeUInt16BE(0x0001, 0); // Binding Request
  buf.writeUInt16BE(0x0000, 2); // Length 0
  buf.writeUInt32BE(STUN_MAGIC_COOKIE, 4);
  crypto.randomBytes(12).copy(buf, 8);
  return buf;
}

function parseStunBindingResponse(buf) {
  if (!Buffer.isBuffer(buf) || buf.length < 20) return null;
  if (buf.readUInt16BE(0) !== 0x0101 || buf.readUInt32BE(4) !== STUN_MAGIC_COOKIE) return null;
  let offset = 20;
  while (offset + 4 <= buf.length) {
    const attrType = buf.readUInt16BE(offset);
    const attrLen = buf.readUInt16BE(offset + 2);
    const valStart = offset + 4;
    if (valStart + attrLen > buf.length) break;
    if (attrType === 0x0020 && attrLen >= 8 && buf[valStart + 1] === 0x01) {
      // XOR-MAPPED-ADDRESS (IPv4)
      const port = buf.readUInt16BE(valStart + 2) ^ (STUN_MAGIC_COOKIE >>> 16);
      const ipInt = (buf.readUInt32BE(valStart + 4) ^ STUN_MAGIC_COOKIE) >>> 0;
      const ip = `${(ipInt >>> 24) & 255}.${(ipInt >>> 16) & 255}.${(ipInt >>> 8) & 255}.${ipInt & 255}`;
      return { ip, port };
    }
    if (attrType === 0x0001 && attrLen >= 8 && buf[valStart + 1] === 0x01) {
      // MAPPED-ADDRESS (IPv4)
      const port = buf.readUInt16BE(valStart + 2);
      const ip = `${buf[valStart + 4]}.${buf[valStart + 5]}.${buf[valStart + 6]}.${buf[valStart + 7]}`;
      return { ip, port };
    }
    offset = valStart + attrLen + ((4 - (attrLen % 4)) % 4);
  }
  return null;
}

const DTMF_MAP = {
  "0": 0, "1": 1, "2": 2, "3": 3, "4": 4, "5": 5, "6": 6, "7": 7,
  "8": 8, "9": 9, "*": 10, "#": 11, A: 12, B: 13, C: 14, D: 15,
};

// ============================================================================
// Motor VoIP Multi-Conta e Multi-Chamada
// ============================================================================
class VoipEngine extends EventEmitter {
  constructor() {
    super();
    this.db = null;
    this.operatorStatus = "available"; // available | break | dnd
    this.operatorName = "Operador";
    this.accounts = new Map(); // accountId -> AccountRuntime
    this.calls = new Map(); // callId -> CallRuntime
    this.activeCallId = null;
    this.audioClients = new Set(); // WebSockets recebendo/enviando áudio PCM16
    this.deviceLookupCache = { ts: 0, list: [] };
    this.pendingInvites = new Set(); // evita duplicação durante lookup assíncrono
    this.cancelledPendingInvites = new Set(); // CANCEL que chegou durante lookup assíncrono
    this.ringTimeoutMs = DEFAULT_RING_TIMEOUT_MS;
    this.rtpInactivityMs = DEFAULT_RTP_INACTIVITY_MS;
    this.dialTimeoutMs = DEFAULT_DIAL_TIMEOUT_MS;
    this.okRetransmitDelaysMs = DEFAULT_OK_RETRANSMIT_MS;

    // Automação: Pré-atendimento IA, Auto-Atender & Diretório Rápido
    this.aiConfig = {
      enabled: false,
      mode: "busy_delay", // busy_delay | always_delay | busy_instant
      delaySec: 5,
      repeatSec: 25,
      greetingText: DEFAULT_AI_GREETING,
      audioSource: "neural", // neural | custom_wav
    };
    this.autoAnswerEnabled = false;
    this.quickDirectory = DEFAULT_QUICK_DIRECTORY.map((d) => ({ ...d }));
    this.aiVoiceName = "";
    this.aiVoiceFallback = false;
    this.aiGreetingPcm = null;
    this.aiLoopCache = new Map();
    this.aiHeldTodayCount = 0;
    this.aiHeldDay = new Date().toDateString();
    this._accountNotifiedOffline = new Map();
  }

  async init(db) {
    this.db = db;
    await this._loadRuntimeSettings();
    if (!isLicenseActive() || !hasFeature("voip_center")) {
      return;
    }
    await this.reloadAccountsFromDb();
  }

  invalidateDeviceCache() {
    this.deviceLookupCache = { ts: 0, list: [] };
  }

  /** Zera o contador "retidas pela IA hoje" na virada do dia */
  _rolloverAiCounter() {
    const today = new Date().toDateString();
    if (this.aiHeldDay !== today) {
      this.aiHeldDay = today;
      this.aiHeldTodayCount = 0;
    }
  }

  async _upsertSetting(key, value) {
    if (!this.db) return;
    try {
      const existing = await this.db.query("SELECT key FROM settings WHERE key = $1", [key]);
      if (existing.rows && existing.rows.length > 0) {
        await this.db.query("UPDATE settings SET value = $1 WHERE key = $2", [String(value), key]);
      } else {
        await this.db.query("INSERT INTO settings (key, value) VALUES ($1, $2)", [key, String(value)]);
      }
    } catch (err) {
      console.warn(`[VoIP] Aviso ao persistir setting ${key}:`, err.message);
    }
  }

  async _loadRuntimeSettings() {
    if (!this.db) return;
    try {
      const res = await this.db.query(
        "SELECT key, value FROM settings WHERE key IN ('voip_ai_config', 'voip_ai_custom_wav_b64', 'voip_auto_answer', 'voip_quick_directory')"
      );
      const map = new Map((res.rows || []).map((r) => [r.key, r.value]));

      if (map.has("voip_auto_answer")) {
        this.autoAnswerEnabled = map.get("voip_auto_answer") === "true";
      }

      if (map.has("voip_quick_directory")) {
        try {
          const parsed = JSON.parse(map.get("voip_quick_directory"));
          if (Array.isArray(parsed)) {
            this.quickDirectory = parsed
              .filter((d) => d && typeof d === "object")
              .map((d) => ({
                name: String(d.name || "").trim().slice(0, 40),
                ext: String(d.ext || "").trim().slice(0, 30),
              }))
              .filter((d) => d.name && d.ext)
              .slice(0, 12);
          }
        } catch { /* mantém default */ }
      }

      if (map.has("voip_ai_config")) {
        try {
          const parsed = JSON.parse(map.get("voip_ai_config"));
          if (parsed && typeof parsed === "object") {
            this.aiConfig = {
              enabled: Boolean(parsed.enabled),
              mode: ["busy_delay", "always_delay", "busy_instant"].includes(parsed.mode) ? parsed.mode : "busy_delay",
              delaySec: Math.min(20, Math.max(2, Number(parsed.delaySec) || 5)),
              repeatSec: Math.min(60, Math.max(10, Number(parsed.repeatSec) || 25)),
              greetingText: String(parsed.greetingText || DEFAULT_AI_GREETING).trim().slice(0, 600) || DEFAULT_AI_GREETING,
              audioSource: parsed.audioSource === "custom_wav" ? "custom_wav" : "neural",
            };
          }
        } catch { /* mantém default */ }
      }

      if (this.aiConfig.audioSource === "custom_wav" && map.get("voip_ai_custom_wav_b64")) {
        try {
          const buf = Buffer.from(map.get("voip_ai_custom_wav_b64"), "base64");
          this.aiGreetingPcm = parseWavToPcm8k(buf);
          this.aiVoiceName = "Áudio .WAV personalizado";
          this.aiVoiceFallback = false;
          this.aiLoopCache.clear();
        } catch {
          this.aiGreetingPcm = null;
        }
      } else if (this.aiConfig.enabled && this.aiConfig.audioSource === "neural") {
        // Pré-gera áudio neural em segundo plano sem bloquear startup
        synthesizePtBrTtsToPcm8k(this.aiConfig.greetingText)
          .then((resTts) => {
            this.aiGreetingPcm = resTts.pcm;
            this.aiVoiceName = resTts.voiceName;
            this.aiVoiceFallback = Boolean(resTts.fallback);
            this.aiLoopCache.clear();
            this._emitState();
          })
          .catch(() => {});
      }
    } catch {
      // Bancos de teste/mock sem tabela settings continuam funcionando normalmente
    }
  }

  _getAiLoopFrames(payloadType = 0) {
    const pt = payloadType === 8 ? 8 : 0;
    if (!this.aiLoopCache.has(pt)) {
      const pcm = this.aiGreetingPcm || generateComfortChimePcm8k();
      const built = buildAiLoopFrames(pcm, this.aiConfig.repeatSec, pt, pcm16ToG711);
      this.aiLoopCache.set(pt, built);
    }
    return this.aiLoopCache.get(pt);
  }

  _clearCallTimers(call) {
    if (!call) return;
    if (call.aiTriggerTimer) {
      clearTimeout(call.aiTriggerTimer);
      call.aiTriggerTimer = null;
    }
    if (call.autoAnswerTimer) {
      clearTimeout(call.autoAnswerTimer);
      call.autoAnswerTimer = null;
    }
    if (call.aiPacerTimer) {
      clearInterval(call.aiPacerTimer);
      call.aiPacerTimer = null;
    }
    if (call.ringTimeoutTimer) {
      clearTimeout(call.ringTimeoutTimer);
      call.ringTimeoutTimer = null;
    }
    if (call.rtpWatchdogTimer) {
      clearInterval(call.rtpWatchdogTimer);
      call.rtpWatchdogTimer = null;
    }
    if (call.okRetransmitTimer) {
      clearTimeout(call.okRetransmitTimer);
      call.okRetransmitTimer = null;
    }
    if (call.dialTimeoutTimer) {
      clearTimeout(call.dialTimeoutTimer);
      call.dialTimeoutTimer = null;
    }
    call.aiScheduledAtMs = null;
  }

  _prunePendingAuth(rt) {
    if (!rt?.pendingAuth) return;
    const now = Date.now();
    for (const [k, v] of rt.pendingAuth.entries()) {
      if (now - (v?.ts || 0) > 60000) {
        rt.pendingAuth.delete(k);
      }
    }
  }

  _start200OkRetransmit(rt, call, sdp) {
    if (!rt || rt.cfg.transport === "TCP" || !call || !call.inviteMsg) return;
    if (call.okRetransmitTimer) {
      clearTimeout(call.okRetransmitTimer);
      call.okRetransmitTimer = null;
    }
    call.ackReceived = false;
    const delays = Array.isArray(this.okRetransmitDelaysMs) ? this.okRetransmitDelaysMs : DEFAULT_OK_RETRANSMIT_MS;
    let idx = 0;
    const scheduleNext = () => {
      if (idx >= delays.length) return;
      const waitMs = delays[idx++];
      call.okRetransmitTimer = setTimeout(() => {
        call.okRetransmitTimer = null;
        if (
          !this.calls.has(call.callId) ||
          call.ackReceived ||
          (call.state !== "active" && call.state !== "ai_held") ||
          rt.stopping ||
          !this._hasTransport(rt)
        ) {
          return;
        }
        this._sendSimpleResponse(rt, call.inviteMsg, 200, "OK", sdp, call.localTag);
        scheduleNext();
      }, waitMs);
      if (call.okRetransmitTimer.unref) call.okRetransmitTimer.unref();
    };
    scheduleNext();
  }

  _dismissCallSilently(call, { sendStatusCode = 0, sendReason = "" } = {}) {
    if (!call || !this.calls.has(call.callId)) return;
    this._clearCallTimers(call);
    if (sendStatusCode && call.inviteMsg) {
      const rt = this.accounts.get(call.accountId);
      if (this._hasTransport(rt)) {
        this._sendSimpleResponse(rt, call.inviteMsg, sendStatusCode, sendReason, "", call.localTag);
      }
    }
    this.calls.delete(call.callId);
    if (this.activeCallId === call.callId) {
      this.activeCallId = null;
    }
    if (call.rtpSocket) {
      try {
        call.rtpSocket.close();
      } catch { /* ignora */ }
      call.rtpSocket = null;
    }
    this._emitState();
  }

  _hasActiveSiblingCall(accountId, callerId, deviceId = null) {
    const nowCheck = Date.now();
    return Array.from(this.calls.values()).some(
      (c) =>
        c.direction === "inbound" &&
        (c.state === "active" || c.state === "ai_held") &&
        c.accountId !== accountId &&
        isSameCaller(c.callerId, callerId, c.deviceId, deviceId) &&
        nowCheck - (c.waitStartMs || 0) <= 30000
    );
  }

  _dismissSiblingRingingCalls(answeredCall) {
    for (const other of Array.from(this.calls.values())) {
      if (
        other.callId !== answeredCall.callId &&
        other.state === "ringing" &&
        other.accountId !== answeredCall.accountId &&
        isSameCaller(other.callerId, answeredCall.callerId, other.deviceId, answeredCall.deviceId) &&
        Math.abs((other.waitStartMs || 0) - (answeredCall.waitStartMs || 0)) <= 60000
      ) {
        this._dismissCallSilently(other, { sendStatusCode: 486, sendReason: "Busy Here" });
      }
    }
  }

  _startRtpWatchdog(call) {
    if (!call) return;
    if (call.rtpWatchdogTimer) {
      clearInterval(call.rtpWatchdogTimer);
      call.rtpWatchdogTimer = null;
    }
    call.rtpWatchdogTimer = setInterval(() => {
      if (!this.calls.has(call.callId) || call.state !== "active") return;
      if (
        (call.rtpRxPackets || 0) >= 25 &&
        (call.rtpLastArrivalMs || 0) > 0 &&
        Date.now() - call.rtpLastArrivalMs >= this.rtpInactivityMs
      ) {
        clearInterval(call.rtpWatchdogTimer);
        call.rtpWatchdogTimer = null;
        const rt = this.accounts.get(call.accountId);
        if (this._hasTransport(rt)) {
          this._sendInDialogRequest(rt, call, "BYE");
        }
        this._finalizeCall(call, "answered", "Encerrada automaticamente (sem áudio RTP)").catch(() => {});
      }
    }, 5000);
    if (call.rtpWatchdogTimer.unref) call.rtpWatchdogTimer.unref();
  }

  _scheduleInboundAutomation(call) {
    if (!call || call.state !== "ringing" || this.operatorStatus !== "available") return;
    const isBusy = Boolean(this.activeCallId);

    // 1. Auto-Atender direto no headset quando posto está livre
    if (this.autoAnswerEnabled && !isBusy) {
      call.autoAnswerTimer = setTimeout(() => {
        call.autoAnswerTimer = null;
        if (!this.calls.has(call.callId)) return;
        const cur = this.calls.get(call.callId);
        if (cur && cur.state === "ringing" && !this.activeCallId && this.operatorStatus === "available") {
          this.answerCall(call.callId).catch(() => {});
        }
      }, 1000);
      if (call.autoAnswerTimer.unref) call.autoAnswerTimer.unref();
    }

    // 2. Pré-Atendimento Automático com IA
    if (this.aiConfig.enabled) {
      const mode = this.aiConfig.mode || "busy_delay";
      const delayMs = Math.min(20, Math.max(2, Number(this.aiConfig.delaySec) || 5)) * 1000;

      if (mode === "busy_instant" && isBusy) {
        call.aiScheduledAtMs = Date.now() + 300;
        call.aiTriggerTimer = setTimeout(() => {
          call.aiTriggerTimer = null;
          const cur = this.calls.get(call.callId);
          if (cur && cur.state === "ringing") {
            this.answerCallByAi(call.callId).catch(() => {});
          }
        }, 300);
        if (call.aiTriggerTimer.unref) call.aiTriggerTimer.unref();
      } else if (mode === "busy_delay" && isBusy) {
        call.aiScheduledAtMs = Date.now() + delayMs;
        call.aiTriggerTimer = setTimeout(() => {
          call.aiTriggerTimer = null;
          const cur = this.calls.get(call.callId);
          if (cur && cur.state === "ringing" && this.activeCallId) {
            this.answerCallByAi(call.callId).catch(() => {});
          }
        }, delayMs);
        if (call.aiTriggerTimer.unref) call.aiTriggerTimer.unref();
      } else if (mode === "always_delay") {
        call.aiScheduledAtMs = Date.now() + delayMs;
        call.aiTriggerTimer = setTimeout(() => {
          call.aiTriggerTimer = null;
          const cur = this.calls.get(call.callId);
          if (cur && cur.state === "ringing") {
            this.answerCallByAi(call.callId).catch(() => {});
          }
        }, delayMs);
        if (call.aiTriggerTimer.unref) call.aiTriggerTimer.unref();
      }
    }
  }

  async reloadAccountsFromDb() {
    if (!this.db) return;
    if (!isLicenseActive() || !hasFeature("voip_center")) {
      await this.stopAll();
      return;
    }
    try {
      const res = await this.db.query("SELECT * FROM voip_accounts ORDER BY id ASC");
      const rows = res.rows || [];
      const keepIds = new Set();

      for (const row of rows) {
        keepIds.add(row.id);
        const existing = this.accounts.get(row.id);
        const plainPass = decryptSecret(row.password || "");
        const cfg = {
          id: row.id,
          label: row.label,
          partner: row.partner || "",
          server: String(row.server || "").trim(),
          port: Number(row.port) || 5060,
          transport: (row.transport || "UDP").toUpperCase(),
          username: String(row.username || "").trim(),
          authUser: String(row.auth_user || row.username || "").trim(),
          password: plainPass,
          displayName: row.display_name || row.label || row.username,
          color: row.color || "#10b981",
          enabled: Boolean(row.enabled),
        };

        if (existing) {
          const changed =
            existing.cfg.server !== cfg.server ||
            existing.cfg.port !== cfg.port ||
            existing.cfg.transport !== cfg.transport ||
            existing.cfg.username !== cfg.username ||
            existing.cfg.authUser !== cfg.authUser ||
            existing.cfg.password !== cfg.password ||
            existing.cfg.enabled !== cfg.enabled;
          existing.cfg = cfg;
          if (changed) {
            await this._stopAccount(row.id);
            if (cfg.enabled) await this._startAccount(cfg);
          }
        } else if (cfg.enabled) {
          await this._startAccount(cfg);
        } else {
          this.accounts.set(row.id, {
            cfg,
            socket: null,
            regState: "disabled",
            lastError: "",
            registeredAt: null,
          });
        }
      }

      for (const id of Array.from(this.accounts.keys())) {
        if (!keepIds.has(id)) {
          await this._stopAccount(id);
          this.accounts.delete(id);
        }
      }
      this._emitState();
    } catch (err) {
      console.error("[VoIP] Erro ao carregar contas:", err.message);
    }
  }

  async _startAccount(cfg) {
    const rt = {
      cfg,
      socket: null,
      tcpSocket: null,
      tcpBuffer: Buffer.alloc(0),
      resolvedIp: cfg.server,
      localIp: getLocalIpv4(),
      localPort: 0,
      publicIp: null,
      publicPort: null,
      rinstance: randomHex(6),
      regState: "registering",
      lastError: "",
      registeredAt: null,
      lastResponseAt: Date.now(),
      missedRegCount: 0,
      recoveryAttempt: cfg._recoveryAttempt || 0,
      regCallId: `${randomHex(8)}@idpulse`,
      regTag: randomHex(6),
      cseq: 1,
      regExpires: DEFAULT_REGISTER_EXPIRES,
      regTimer: null,
      regWatchdog: null,
      keepaliveTimer: null,
      recoveryTimer: null,
      stopping: false,
      pendingAuth: new Map(),
    };
    this.accounts.set(cfg.id, rt);

    try {
      const looked = await dns.promises.lookup(cfg.server, { family: 4 });
      rt.resolvedIp = looked.address;
    } catch {
      rt.resolvedIp = cfg.server;
    }

    if (cfg.transport === "TCP") {
      await this._openTcpTransport(rt);
    } else {
      await this._openUdpTransport(rt);
      // Descobre IP/porta pública via STUN (stun.3cx.com:3478) antes do 1º REGISTER, igual ao 3CXPhone!
      if (rt.resolvedIp !== "127.0.0.1" && !rt.resolvedIp.startsWith("127.")) {
        await this._queryStun(rt, 1200);
      }
    }

    this._sendRegister(rt, rt.regExpires);
    this._startRegTimer(rt);

    // Keepalive NAT leve a cada 15s (mantém porta aberta no Mikrotik/CGNAT sem flood)
    rt.keepaliveTimer = setInterval(() => {
      if (rt.stopping) return;
      if (rt.cfg.transport === "TCP") {
        if (rt.tcpSocket && !rt.tcpSocket.destroyed) {
          try { rt.tcpSocket.write("\r\n\r\n"); } catch { /* ignora */ }
        }
      } else if (rt.socket && rt.resolvedIp) {
        try { rt.socket.send(Buffer.from("\r\n\r\n"), rt.cfg.port, rt.resolvedIp); } catch { /* ignora */ }
      }
    }, NAT_KEEPALIVE_MS);
    if (rt.keepaliveTimer.unref) rt.keepaliveTimer.unref();
  }

  _startRegTimer(rt) {
    if (rt.regTimer) clearInterval(rt.regTimer);
    const expires = Math.max(60, Number(rt.regExpires) || DEFAULT_REGISTER_EXPIRES);
    const refreshMs = expires === DEFAULT_REGISTER_EXPIRES
      ? DEFAULT_REGISTER_REFRESH_MS
      : Math.max(25000, Math.round(expires * 0.6 * 1000));
    rt.regTimer = setInterval(async () => {
      if (rt.stopping) return;
      if (rt.cfg.transport !== "TCP" && rt.resolvedIp !== "127.0.0.1") {
        await this._queryStun(rt, 1000);
      }
      if (!rt.stopping) this._sendRegister(rt, rt.regExpires);
    }, refreshMs);
    if (rt.regTimer.unref) rt.regTimer.unref();
  }

  nudgeOfflineAccounts(reason = "network_recovered") {
    let nudged = 0;
    for (const rt of this.accounts.values()) {
      if (rt.stopping || !rt.cfg.enabled || rt.regState === "registered") continue;
      if (rt.recoveryTimer) {
        clearTimeout(rt.recoveryTimer);
        rt.recoveryTimer = null;
      }
      rt.recoveryAttempt = 0;
      const cfg = { ...rt.cfg, _recoveryAttempt: 0 };
      nudged++;
      rt.recoveryTimer = setTimeout(async () => {
        rt.recoveryTimer = null;
        if (rt.stopping || !this.accounts.has(cfg.id)) return;
        console.log(`[VoIP] Recovery imediato conta ${cfg.username} (${reason})...`);
        await this._stopAccount(cfg.id, true);
        if (cfg.enabled) {
          await this._startAccount(cfg).catch((err) => {
            console.warn(`[VoIP] Falha no recovery imediato ${cfg.username}:`, err.message);
          });
        }
      }, 500);
      if (rt.recoveryTimer.unref) rt.recoveryTimer.unref();
    }
    return nudged;
  }

  async _openUdpTransport(rt) {
    const sock = dgram.createSocket("udp4");
    rt.socket = sock;

    sock.on("error", (err) => {
      if (rt.stopping) return;
      rt.regState = "error";
      rt.lastError = err.message;
      this._emitState();
      this._scheduleRecovery(rt, err.message);
    });

    sock.on("message", (msg, rinfo) => {
      // Resposta STUN RFC 5389 no mesmo socket UDP (Magic Cookie 0x2112A442)
      if (msg.length >= 20 && msg.readUInt32BE(4) === STUN_MAGIC_COOKIE) {
        const mapped = parseStunBindingResponse(msg);
        if (mapped) {
          rt.publicIp = mapped.ip;
          rt.publicPort = mapped.port;
          if (typeof rt._resolveStun === "function") {
            const fn = rt._resolveStun;
            rt._resolveStun = null;
            fn(mapped);
          }
        }
        return;
      }
      rt.lastResponseAt = Date.now();
      this._handleSipPacket(rt, msg, rinfo);
    });

    await new Promise((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(0, () => {
        sock.removeListener("error", reject);
        rt.localPort = sock.address().port;
        resolve();
      });
    });
  }

  async _queryStun(rt, timeoutMs = 1200) {
    if (!rt.socket || rt.stopping) return null;
    try {
      const stunIp = (await dns.promises.lookup(STUN_HOST, { family: 4 })).address;
      return await new Promise((resolve) => {
        const timer = setTimeout(() => {
          rt._resolveStun = null;
          resolve(null);
        }, timeoutMs);
        if (timer.unref) timer.unref();
        rt._resolveStun = (mapped) => {
          clearTimeout(timer);
          resolve(mapped);
        };
        rt.socket.send(buildStunBindingRequest(), STUN_PORT, stunIp, (err) => {
          if (err) {
            clearTimeout(timer);
            rt._resolveStun = null;
            resolve(null);
          }
        });
      });
    } catch {
      return null;
    }
  }

  async _openTcpTransport(rt) {
    const sock = new net.Socket();
    rt.tcpSocket = sock;
    rt.tcpBuffer = Buffer.alloc(0);

    sock.on("data", (chunk) => {
      rt.lastResponseAt = Date.now();
      this._onTcpData(rt, chunk);
    });

    sock.on("error", (err) => {
      if (rt.stopping) return;
      rt.regState = "error";
      rt.lastError = err.message;
      this._emitState();
    });

    sock.on("close", () => {
      if (rt.stopping) return;
      rt.regState = "error";
      rt.lastError = "Conexão TCP encerrada — reconectando...";
      this._emitState();
      this._scheduleRecovery(rt, "tcp_closed");
    });

    await new Promise((resolve) => {
      const timer = setTimeout(() => {
        rt.regState = "error";
        rt.lastError = "Timeout TCP";
        this._scheduleRecovery(rt, "tcp_timeout");
        resolve();
      }, 6000);

      sock.connect(rt.cfg.port, rt.resolvedIp, () => {
        clearTimeout(timer);
        sock.setKeepAlive(true, 15000);
        rt.localPort = sock.localPort || 5060;
        resolve();
      });

      sock.once("error", () => {
        clearTimeout(timer);
        this._scheduleRecovery(rt, "tcp_connect_err");
        resolve();
      });
    });
  }

  _onTcpData(rt, chunk) {
    rt.tcpBuffer = Buffer.concat([rt.tcpBuffer, chunk]);
    while (rt.tcpBuffer.length > 0) {
      // Descarta CRLF keepalives no início do buffer
      while (rt.tcpBuffer.length >= 2 && rt.tcpBuffer[0] === 0x0d && rt.tcpBuffer[1] === 0x0a) {
        rt.tcpBuffer = rt.tcpBuffer.subarray(2);
      }
      if (rt.tcpBuffer.length === 0) break;

      const sepIdx = rt.tcpBuffer.indexOf("\r\n\r\n");
      if (sepIdx === -1) break;

      const headStr = rt.tcpBuffer.subarray(0, sepIdx).toString("utf8");
      const clMatch = headStr.match(/^(?:Content-Length|l)\s*:\s*(\d+)/im);
      const contentLen = clMatch ? parseInt(clMatch[1], 10) : 0;
      const totalLen = sepIdx + 4 + contentLen;
      if (rt.tcpBuffer.length < totalLen) break;

      const packet = rt.tcpBuffer.subarray(0, totalLen);
      rt.tcpBuffer = rt.tcpBuffer.subarray(totalLen);
      this._handleSipPacket(rt, packet, { address: rt.resolvedIp, port: rt.cfg.port });
    }
  }

  _scheduleRecovery(rt, reason = "") {
    if (rt.stopping || rt.recoveryTimer) return;
    if (!rt.cfg.enabled) return;
    const attempt = (rt.recoveryAttempt || 0) + 1;
    // Backoff rápido e anti-flood (3s -> 5s -> 8s -> 12s) para voltar logo após quedas rápidas
    const delayMs = RECOVERY_BACKOFF_MS[Math.min(attempt - 1, RECOVERY_BACKOFF_MS.length - 1)];
    rt.recoveryTimer = setTimeout(async () => {
      rt.recoveryTimer = null;
      if (rt.stopping || !this.accounts.has(rt.cfg.id)) return;
      const cfg = { ...rt.cfg, _recoveryAttempt: attempt };
      console.log(`[VoIP] Auto-recovery conta ${cfg.username} tentativa #${attempt} (${reason || "timeout"})...`);
      await this._stopAccount(cfg.id, true);
      if (cfg.enabled) {
        await this._startAccount(cfg).catch((err) => {
          console.warn(`[VoIP] Falha no recovery ${cfg.username}:`, err.message);
        });
      }
    }, delayMs);
    if (rt.recoveryTimer.unref) rt.recoveryTimer.unref();
  }

  async _stopAccount(accountId, silentUnregister = false) {
    const rt = this.accounts.get(accountId);
    if (!rt) return;
    rt.stopping = true;
    if (rt.regTimer) clearInterval(rt.regTimer);
    if (rt.regWatchdog) clearTimeout(rt.regWatchdog);
    if (rt.keepaliveTimer) clearInterval(rt.keepaliveTimer);
    if (rt.recoveryTimer) clearTimeout(rt.recoveryTimer);
    if (rt.socket) {
      if (!silentUnregister) {
        try { this._sendRegister(rt, 0); } catch { /* ignora */ }
      }
      try { rt.socket.close(); } catch { /* ignora */ }
    }
    if (!silentUnregister) {
      this._accountNotifiedOffline.delete(accountId);
    }
    if (rt.tcpSocket) {
      if (!silentUnregister && !rt.tcpSocket.destroyed) {
        try { this._sendRegister(rt, 0); } catch { /* ignora */ }
      }
      try { rt.tcpSocket.destroy(); } catch { /* ignora */ }
    }
    rt.socket = null;
    rt.tcpSocket = null;
    rt.regState = rt.cfg.enabled ? "unregistered" : "disabled";
  }

  async stopAll() {
    this.cancelledPendingInvites.clear();
    for (const callId of Array.from(this.calls.keys())) {
      await this.hangupCall(callId).catch(() => {});
    }
    for (const id of Array.from(this.accounts.keys())) {
      await this._stopAccount(id);
    }
    this._emitState();
  }

  _notifyAccountTransition(rt, online, reason = "") {
    if (!this.db || !rt?.cfg || !isLicenseActive() || !hasFeature("telegram")) return;
    const accId = rt.cfg.id;
    const wasOffline = this._accountNotifiedOffline.has(accId);
    if (!online) {
      if (wasOffline) return;
      this._accountNotifiedOffline.set(accId, Date.now());
    } else {
      if (!wasOffline) return;
    }
    const downSince = this._accountNotifiedOffline.get(accId);
    const durationSeconds = online && downSince ? Math.max(1, Math.round((Date.now() - downSince) / 1000)) : 0;
    if (online) this._accountNotifiedOffline.delete(accId);
    try {
      const { notifyVoipAccountTelegram } = require("./telegram");
      notifyVoipAccountTelegram(this.db, {
        label: rt.cfg.label,
        username: rt.cfg.username,
        server: rt.cfg.server,
        transport: rt.cfg.transport,
        online,
        reason,
        durationSeconds,
      }).catch(() => {});
    } catch { /* ignora */ }
  }

  _advIp(rt) {
    return rt.publicIp || rt.localIp;
  }

  _advPort(rt) {
    return rt.publicPort || rt.localPort;
  }

  _viaProto(rt) {
    return rt.cfg.transport === "TCP" ? "TCP" : "UDP";
  }

  _contactUri(rt) {
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const tParam = rt.cfg.transport === "TCP" ? ";transport=tcp" : "";
    const rinst = rt.rinstance ? `;rinstance=${rt.rinstance}` : "";
    return `<sip:${rt.cfg.username}@${advIp}:${advPort}${tParam}${rinst}>`;
  }

  _hasTransport(rt) {
    if (!rt) return false;
    if (rt.cfg.transport === "TCP") return Boolean(rt.tcpSocket && !rt.tcpSocket.destroyed);
    return Boolean(rt.socket);
  }

  _sendRaw(rt, packetText) {
    const buf = Buffer.from(packetText, "utf8");
    if (rt.cfg.transport === "TCP") {
      if (!rt.tcpSocket || rt.tcpSocket.destroyed) return;
      rt.tcpSocket.write(buf, (err) => {
        if (err && !rt.stopping) {
          rt.regState = "error";
          rt.lastError = err.message;
          this._emitState();
          this._scheduleRecovery(rt, err.message);
        }
      });
      return;
    }
    if (!rt.socket) return;
    rt.socket.send(buf, rt.cfg.port, rt.resolvedIp, (err) => {
      if (err && !rt.stopping) {
        rt.regState = "error";
        rt.lastError = err.message;
        this._emitState();
        this._scheduleRecovery(rt, err.message);
      }
    });
  }

  _sendRegister(rt, expires = rt.regExpires || DEFAULT_REGISTER_EXPIRES, authHeader = "") {
    if (!this._hasTransport(rt)) return;
    const cseq = rt.cseq++;
    const branch = `z9hG4bK${randomHex(8)}`;
    const uri = `sip:${rt.cfg.server}`;
    const aor = `sip:${rt.cfg.username}@${rt.cfg.server}`;
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const viaProto = this._viaProto(rt);

    const lines = [
      `REGISTER ${uri} SIP/2.0`,
      `Via: SIP/2.0/${viaProto} ${advIp}:${advPort};branch=${branch};rport`,
      "Max-Forwards: 70",
      `From: "${rt.cfg.displayName}" <${aor}>;tag=${rt.regTag}`,
      `To: <${aor}>`,
      `Call-ID: ${rt.regCallId}`,
      `CSeq: ${cseq} REGISTER`,
      `Contact: ${this._contactUri(rt)};expires=${expires}`,
      `Expires: ${expires}`,
      "User-Agent: IDPulse-VoIP/1.0",
    ];
    if (authHeader) lines.push(authHeader);
    lines.push("Content-Length: 0", "", "");

    this._prunePendingAuth(rt);
    rt.pendingAuth.set(cseq, { method: "REGISTER", uri, expires, retryCount: authHeader ? 1 : 0, ts: Date.now() });
    this._sendRaw(rt, lines.join("\r\n"));

    // Watchdog rápido com histerese (4s, 2 tentativas = 8s antes de recriar socket + STUN)
    if (expires > 0 && !rt.stopping) {
      if (rt.regWatchdog) clearTimeout(rt.regWatchdog);
      rt.regWatchdog = setTimeout(() => {
        if (rt.stopping || !rt.pendingAuth.has(cseq)) return;
        rt.missedRegCount = (rt.missedRegCount || 0) + 1;
        if (rt.missedRegCount >= REG_WATCHDOG_MAX_MISSES) {
          rt.regState = "error";
          rt.lastError = "Sem resposta do servidor — reconectando...";
          this._notifyAccountTransition(rt, false, rt.lastError);
          this._emitState();
          this._scheduleRecovery(rt, "register_timeout");
        } else {
          this._sendRegister(rt, expires);
        }
      }, REG_WATCHDOG_MS);
      if (rt.regWatchdog.unref) rt.regWatchdog.unref();
    }
  }

  async _matchDeviceByCaller(callerId) {
    if (!this.db || !callerId) return null;
    const clean = String(callerId).replace(/[^0-9a-zA-Z]/g, "").toLowerCase();
    if (!clean) return null;
    const now = Date.now();
    if (now - this.deviceLookupCache.ts > 15000) {
      try {
        const res = await this.db.query(`
          SELECT d.id, d.name, d.ip, d.sip_ramal, d.status, d.rtsp_url,
                 c.id AS condo_id, c.name AS condo_name, c.partner AS condo_partner,
                 c.voip_instructions, c.voip_contacts_json
          FROM devices d
          LEFT JOIN condos c ON c.id = d.condo_id
        `);
        this.deviceLookupCache = { ts: now, list: res.rows || [] };
      } catch {
        return null;
      }
    }
    return this.deviceLookupCache.list.find((d) => {
      const r = String(d.sip_ramal || "").replace(/[^0-9a-zA-Z]/g, "").toLowerCase();
      return r && (r === clean || clean.endsWith(r) || r.endsWith(clean));
    }) || null;
  }

  _handleSipPacket(rt, rawMsg, rinfo) {
    const parsed = parseSipMessage(rawMsg);
    if (!parsed) return;

    // Aprende IP/porta pública via Via received/rport (NAT traversal + detecção de failover de link!)
    if (parsed.isResponse && parsed.headers.via) {
      const recMatch = parsed.headers.via.match(/;received=([^;\s,]+)/i);
      const rportMatch = parsed.headers.via.match(/;rport=(\d+)/i);
      const prevIp = rt.publicIp;
      const prevPort = rt.publicPort;
      if (recMatch) rt.publicIp = recMatch[1];
      if (rportMatch) rt.publicPort = parseInt(rportMatch[1], 10);
      // Se já estava registrado e o IP público mudou (ex: failover Mikrotik), atualiza o Contact imediatamente!
      if (rt.regState === "registered" && prevIp && (prevIp !== rt.publicIp || prevPort !== rt.publicPort)) {
        this._sendRegister(rt);
      }
    }

    if (parsed.isResponse) {
      this._handleSipResponse(rt, parsed);
    } else {
      this._handleSipRequest(rt, parsed, rinfo);
    }
  }

  _handleSipResponse(rt, msg) {
    const pending = rt.pendingAuth.get(msg.cseqNum);

    // Desafio Digest Auth (401 / 407)
    if ((msg.statusCode === 401 || msg.statusCode === 407) && pending && pending.retryCount < 1) {
      rt.pendingAuth.delete(msg.cseqNum);
      const chalHeader = msg.statusCode === 401 ? msg.headers["www-authenticate"] : msg.headers["proxy-authenticate"];
      const challenge = parseAuthChallenge(chalHeader);
      const authHeader = buildDigestHeader({
        challenge,
        username: rt.cfg.authUser || rt.cfg.username,
        password: rt.cfg.password,
        method: pending.method,
        uri: pending.uri,
        headerName: msg.statusCode === 401 ? "Authorization" : "Proxy-Authorization",
      });

      if (pending.method === "REGISTER") {
        this._sendRegister(rt, pending.expires, authHeader);
      } else if (pending.method === "INVITE" && pending.callId) {
        const call = this.calls.get(pending.callId);
        if (call) {
          this._sendAckForFailure(rt, call, msg);
          this._sendOutboundInvite(rt, call, authHeader);
        }
      }
      return;
    }

    if (msg.cseqMethod === "REGISTER") {
      rt.pendingAuth.delete(msg.cseqNum);
      if (rt.regWatchdog) {
        clearTimeout(rt.regWatchdog);
        rt.regWatchdog = null;
      }
      if (msg.statusCode >= 200 && msg.statusCode < 300) {
        rt.missedRegCount = 0;
        rt.recoveryAttempt = 0;
        rt.regState = "registered";
        rt.lastError = "";
        rt.registeredAt = new Date().toISOString();
        this._notifyAccountTransition(rt, true);
      } else if (msg.statusCode === 423) {
        const minExpRaw = parseInt(msg.headers["min-expires"] || "", 10);
        const nextExp = Math.min(600, Math.max(60, Number.isFinite(minExpRaw) ? minExpRaw : 120));
        rt.regExpires = nextExp;
        this._startRegTimer(rt);
        this._sendRegister(rt, nextExp);
      } else if (msg.statusCode === 408 || msg.statusCode >= 500) {
        rt.regState = "error";
        rt.lastError = `SIP ${msg.statusCode} ${msg.reason}`;
        this._notifyAccountTransition(rt, false, rt.lastError);
        this._scheduleRecovery(rt, `sip_${msg.statusCode}`);
      } else if (msg.statusCode >= 400) {
        rt.regState = "error";
        rt.lastError = `SIP ${msg.statusCode} ${msg.reason}`;
        this._notifyAccountTransition(rt, false, rt.lastError);
      }
      this._emitState();
      return;
    }

    // Respostas para chamadas (INVITE / BYE / REFER)
    const call = this.calls.get(msg.callId);
    if (!call) return;

    if (msg.cseqMethod === "INVITE") {
      if (msg.statusCode === 180 || msg.statusCode === 183) {
        if (call.state === "dialing") {
          this._emitState();
        }
      } else if (msg.statusCode >= 200 && msg.statusCode < 300) {
        rt.pendingAuth.delete(msg.cseqNum);
        const toParsed = parseNameAddr(msg.headers.to);
        if (toParsed.tag) call.remoteTag = toParsed.tag;
        if (msg.headers.contact) {
          call.remoteContact = parseNameAddr(msg.headers.contact).uri;
        }
        if (msg.body) {
          const sdp = parseSdp(msg.body);
          if (sdp.ip && sdp.port) {
            call.remoteRtpIp = sdp.ip;
            call.remoteRtpPort = sdp.port;
            call.payloadType = sdp.payloadType;
            call.dtmfPt = sdp.dtmfPt;
          }
        }
        this._sendAck(rt, call);
        if (call.state === "dialing") {
          if (call.dialTimeoutTimer) {
            clearTimeout(call.dialTimeoutTimer);
            call.dialTimeoutTimer = null;
          }
          call.state = "active";
          call.answerStartMs = Date.now();
          this.activeCallId = call.callId;
          this._startRtpWatchdog(call);
          this._emitState();
        }
      } else if (msg.statusCode >= 400) {
        rt.pendingAuth.delete(msg.cseqNum);
        this._sendAckForFailure(rt, call, msg);
        if (call.state === "dialing") {
          this._finalizeCall(call, "failed", `SIP ${msg.statusCode} ${msg.reason}`);
        }
      }
    }
  }

  async _handleSipRequest(rt, msg) {
    if (msg.method === "OPTIONS") {
      this._sendSimpleResponse(rt, msg, 200, "OK");
      return;
    }

    if (msg.method === "INVITE") {
      const existing = this.calls.get(msg.callId);
      if (existing) {
        // Retransmissão de INVITE enquanto ainda está tocando: reenvia 180 Ringing (NUNCA 200 OK com rtpPort=0!)
        if (existing.state === "ringing") {
          existing.inviteMsg = msg;
          this._sendSimpleResponse(rt, msg, 180, "Ringing", "", existing.localTag);
          return;
        }
        // re-INVITE real em chamada já atendida (ex.: hold remoto ou atualização de SDP)
        if (msg.body) {
          const sdp = parseSdp(msg.body);
          if (sdp.ip && sdp.port) {
            existing.remoteRtpIp = sdp.ip;
            existing.remoteRtpPort = sdp.port;
            existing.payloadType = sdp.payloadType;
          }
        }
        const replySdp = buildSdp({
          localIp: this._advIp(rt),
          rtpPort: existing.rtpPort,
          direction: existing.state === "held" ? "sendonly" : "sendrecv",
          payloadType: existing.payloadType,
        });
        this._sendSimpleResponse(rt, msg, 200, "OK", replySdp, existing.localTag);
        return;
      }

      // Se operador está em Pausa ou Não Perturbe, devolve 486 Busy Here na hora para a fila do PxTalk chamar outro posto!
      if (this.operatorStatus !== "available") {
        this._sendSimpleResponse(rt, msg, 486, "Busy Here");
        return;
      }

      const fromParsedTmp = parseNameAddr(msg.headers.from);
      const incomingCallerKey = normalizeCallerKey(fromParsedTmp.user);
      if (this._hasActiveSiblingCall(rt.cfg.id, fromParsedTmp.user)) {
        this._sendSimpleResponse(rt, msg, 486, "Busy Here");
        return;
      }

      // Evita race condition se chegar retransmissão de INVITE durante o lookup do banco
      if (this.pendingInvites.has(msg.callId)) {
        this._sendSimpleResponse(rt, msg, 100, "Trying");
        return;
      }
      this.pendingInvites.add(msg.callId);
      // Responde 100 Trying imediatamente ANTES de qualquer await para parar retransmissões do PxTalk
      this._sendSimpleResponse(rt, msg, 100, "Trying");

      let matched = null;
      try {
        matched = await this._matchDeviceByCaller(fromParsedTmp.user);
      } finally {
        this.pendingInvites.delete(msg.callId);
      }

      if (this.cancelledPendingInvites.delete(msg.callId)) {
        this._sendSimpleResponse(rt, msg, 487, "Request Terminated");
        return;
      }

      if (this._hasActiveSiblingCall(rt.cfg.id, fromParsedTmp.user, matched?.id || null)) {
        this._sendSimpleResponse(rt, msg, 486, "Busy Here");
        return;
      }

      if (incomingCallerKey) {
        for (const stale of Array.from(this.calls.values())) {
          if (
            stale.callId !== msg.callId &&
            stale.state === "ringing" &&
            stale.accountId === rt.cfg.id &&
            normalizeCallerKey(stale.callerId) === incomingCallerKey
          ) {
            this._dismissCallSilently(stale);
          }
        }
      }

      const fromParsed = parseNameAddr(msg.headers.from);
      const contactParsed = parseNameAddr(msg.headers.contact || msg.headers.from);
      const sdp = parseSdp(msg.body);

      const call = {
        callId: msg.callId,
        accountId: rt.cfg.id,
        accountLabel: `${rt.cfg.username} • ${rt.cfg.label}`,
        direction: "inbound",
        state: "ringing",
        callerId: fromParsed.user || "Desconhecido",
        callerName: fromParsed.displayName || fromParsed.user || "Chamada recebida",
        condoId: matched?.condo_id || null,
        condoName: matched?.condo_name || fromParsed.displayName || `Ramal ${fromParsed.user}`,
        voipInstructions: String(matched?.voip_instructions || ""),
        voipContacts: parseContactsJsonSafe(matched?.voip_contacts_json),
        deviceName: matched?.name || "Interfone / Facial",
        deviceId: matched?.id || null,
        hasRtsp: Boolean(matched?.rtsp_url || matched?.ip),
        partner: matched?.condo_partner || rt.cfg.partner || rt.cfg.label,
        remoteUri: fromParsed.uri,
        remoteContact: contactParsed.uri || fromParsed.uri,
        remoteTag: fromParsed.tag,
        localTag: randomHex(6),
        inviteMsg: msg,
        remoteRtpIp: sdp.ip || rt.resolvedIp,
        remoteRtpPort: sdp.port || 0,
        payloadType: sdp.payloadType || 0,
        dtmfPt: sdp.dtmfPt || 101,
        rtpSocket: null,
        rtpPort: 0,
        rtpSeq: Math.floor(Math.random() * 65535),
        rtpTs: Math.floor(Math.random() * 0x7fffffff),
        rtpSsrc: crypto.randomBytes(4).readUInt32BE(0),
        rtpLastSeq: null,
        rtpRxPackets: 0,
        rtpLostPackets: 0,
        rtpLastArrivalMs: 0,
        rtpJitterMs: 0,
        rtpLossPct: 0,
        rtpLastEmitMs: 0,
        muted: false,
        dtmfHistory: "",
        note: "",
        disposition: "",
        handledByAi: false,
        aiStartMs: null,
        aiPhase: null,
        aiScheduledAtMs: null,
        aiTriggerTimer: null,
        autoAnswerTimer: null,
        aiPacerTimer: null,
        ringTimeoutTimer: null,
        rtpWatchdogTimer: null,
        okRetransmitTimer: null,
        dialTimeoutTimer: null,
        ackReceived: false,
        _answering: false,
        waitStartMs: Date.now(),
        answerStartMs: null,
      };

      this.calls.set(call.callId, call);
      call.ringTimeoutTimer = setTimeout(() => {
        call.ringTimeoutTimer = null;
        const cur = this.calls.get(call.callId);
        if (!cur || cur.state !== "ringing") return;
        const curRt = this.accounts.get(cur.accountId);
        if (this._hasTransport(curRt) && cur.inviteMsg) {
          this._sendSimpleResponse(curRt, cur.inviteMsg, 480, "Temporarily Unavailable", "", cur.localTag);
        }
        this._finalizeCall(cur, "missed", "Tempo de toque esgotado").catch(() => {});
      }, this.ringTimeoutMs);
      if (call.ringTimeoutTimer.unref) call.ringTimeoutTimer.unref();
      this._sendSimpleResponse(rt, msg, 180, "Ringing", "", call.localTag);
      this._scheduleInboundAutomation(call);
      this._emitState();
      return;
    }

    if (msg.method === "ACK") {
      const call = this.calls.get(msg.callId);
      if (call) {
        call.ackReceived = true;
        if (call.okRetransmitTimer) {
          clearTimeout(call.okRetransmitTimer);
          call.okRetransmitTimer = null;
        }
      }
      return;
    }

    if (msg.method === "CANCEL") {
      if (this.pendingInvites.has(msg.callId)) {
        this.cancelledPendingInvites.add(msg.callId);
        this._sendSimpleResponse(rt, msg, 200, "OK");
        return;
      }
      const call = this.calls.get(msg.callId);
      this._sendSimpleResponse(rt, msg, 200, "OK", "", call?.localTag || "");
      if (call && (call.state === "ringing" || call.state === "dialing")) {
        if (call.state === "ringing" && call.inviteMsg) {
          this._sendSimpleResponse(rt, call.inviteMsg, 487, "Request Terminated", "", call.localTag);
        }
        const reasonHdr = String(msg.headers.reason || "");
        if (/completed\s+elsewhere|cause=200/i.test(reasonHdr)) {
          this._dismissCallSilently(call);
        } else {
          this._finalizeCall(call, "missed", "Desligada antes de atender");
        }
      }
      return;
    }

    if (msg.method === "BYE") {
      const call = this.calls.get(msg.callId);
      this._sendSimpleResponse(rt, msg, 200, "OK", "", call?.localTag || "");
      if (call) {
        if (call.state === "ai_held" && !call.answerStartMs) {
          this._finalizeCall(call, "missed", "Desligou durante espera da IA");
        } else {
          this._finalizeCall(call, call.answerStartMs ? "answered" : "missed");
        }
      }
      return;
    }

    if (msg.method === "NOTIFY") {
      this._sendSimpleResponse(rt, msg, 200, "OK");
    }
  }

  _sendSimpleResponse(rt, reqMsg, code, reason, sdpBody = "", localTag = "") {
    let toHeader = reqMsg.headers.to || "";
    if (localTag && !/;tag=/i.test(toHeader)) {
      toHeader = `${toHeader};tag=${localTag}`;
    }
    const lines = [`SIP/2.0 ${code} ${reason}`];
    for (const v of reqMsg.viaList || []) lines.push(`Via: ${v}`);
    lines.push(
      `From: ${reqMsg.headers.from || ""}`,
      `To: ${toHeader}`,
      `Call-ID: ${reqMsg.callId}`,
      `CSeq: ${reqMsg.headers.cseq || ""}`,
      `Contact: ${this._contactUri(rt)}`,
      "User-Agent: IDPulse-VoIP/1.0"
    );
    if (sdpBody) {
      lines.push("Content-Type: application/sdp", `Content-Length: ${Buffer.byteLength(sdpBody, "utf8")}`, "", sdpBody);
    } else {
      lines.push("Content-Length: 0", "", "");
    }
    this._sendRaw(rt, lines.join("\r\n"));
  }

  async _openRtpSocket(call) {
    if (call.rtpSocket) return;
    const sock = dgram.createSocket("udp4");
    call.rtpSocket = sock;
    sock.on("error", () => {});
    sock.on("message", (pkt, rinfo) => {
      if (pkt.length <= 12) return;
      if ((pkt[0] & 0xc0) !== 0x80) return; // exige RTP v2
      const pt = pkt[1] & 0x7f;
      if (pt !== 0 && pt !== 8) return; // ignora DTMF/keepalive
      // Symmetric RTP: atualiza se IP OU porta mudarem (ex.: após Hold/Resume no mesmo SBC)
      if (
        rinfo.address &&
        rinfo.port &&
        (!call.remoteRtpPort || call.remoteRtpIp !== rinfo.address || call.remoteRtpPort !== rinfo.port)
      ) {
        call.remoteRtpIp = rinfo.address;
        call.remoteRtpPort = rinfo.port;
      }

      // Telemetria RTP custo-zero (perda % + jitter ms pelo cabeçalho RTP de 12 bytes)
      const seq = pkt.readUInt16BE(2);
      const nowMs = Date.now();
      if (call.rtpLastSeq !== null && call.rtpLastSeq !== undefined) {
        const delta = (seq - call.rtpLastSeq) & 0xffff;
        if (delta > 1 && delta < 500) {
          call.rtpLostPackets = (call.rtpLostPackets || 0) + (delta - 1);
        }
      }
      call.rtpLastSeq = seq;
      call.rtpRxPackets = (call.rtpRxPackets || 0) + 1;
      if (call.rtpLastArrivalMs) {
        const diff = Math.abs((nowMs - call.rtpLastArrivalMs) - 20);
        call.rtpJitterMs = Math.max(0, Math.round((call.rtpJitterMs || 0) + (diff - (call.rtpJitterMs || 0)) / 16));
      }
      call.rtpLastArrivalMs = nowMs;
      const totalExpected = Math.max(1, call.rtpRxPackets + (call.rtpLostPackets || 0));
      call.rtpLossPct = Number((((call.rtpLostPackets || 0) / totalExpected) * 100).toFixed(1));

      if (this.activeCallId === call.callId && nowMs - (call.rtpLastEmitMs || 0) >= 2000) {
        call.rtpLastEmitMs = nowMs;
        this._emitState();
      }

      // Só entrega áudio ao headset se esta for a chamada ativa!
      if (this.activeCallId !== call.callId || call.state !== "active") return;
      const csrcCount = pkt[0] & 0x0f;
      const headerLen = 12 + csrcCount * 4;
      if (pkt.length <= headerLen) return;
      const payload = pkt.subarray(headerLen);
      const pcm = g711ToPcm16(payload, pt);
      for (const ws of this.audioClients) {
        if (ws.readyState === 1 && (ws.bufferedAmount || 0) <= WS_AUDIO_BACKPRESSURE_BYTES) {
          try {
            ws.send(pcm);
          } catch { /* ignora */ }
        }
      }
    });

    await new Promise((resolve, reject) => {
      sock.once("error", reject);
      sock.bind(0, () => {
        sock.removeListener("error", reject);
        call.rtpPort = sock.address().port;
        resolve();
      });
    });
  }

  feedMicPcm(pcmBuf) {
    if (!this.activeCallId) return;
    const call = this.calls.get(this.activeCallId);
    if (!call || call.state !== "active" || call.muted || !call.rtpSocket || !call.remoteRtpPort) return;

    const g711 = pcm16ToG711(pcmBuf, call.payloadType);
    const header = Buffer.alloc(12);
    header[0] = 0x80; // V=2
    header[1] = call.payloadType & 0x7f;
    header.writeUInt16BE(call.rtpSeq & 0xffff, 2);
    header.writeUInt32BE(call.rtpTs >>> 0, 4);
    header.writeUInt32BE(call.rtpSsrc >>> 0, 8);
    call.rtpSeq = (call.rtpSeq + 1) & 0xffff;
    call.rtpTs = (call.rtpTs + g711.length) >>> 0;

    const pkt = Buffer.concat([header, g711]);
    try {
      call.rtpSocket.send(pkt, call.remoteRtpPort, call.remoteRtpIp, () => {});
    } catch { /* ignora socket encerrado */ }
  }

  // ==========================================================================
  // Ações da Central (Atender, Desviar, Hold, Retomar, Mudo, DTMF, Transfer, Discar)
  // ==========================================================================
  async answerCallByAi(callId) {
    const call = this.calls.get(callId);
    if (!call || call.state !== "ringing" || call._answering) return this.getSnapshot();
    const rt = this.accounts.get(call.accountId);
    if (!this._hasTransport(rt)) return this.getSnapshot();

    call._answering = true;
    try {
      this._clearCallTimers(call);
      await this._openRtpSocket(call);
      const sdp = buildSdp({
        localIp: this._advIp(rt),
        rtpPort: call.rtpPort,
        direction: "sendrecv",
        payloadType: call.payloadType,
      });
      this._sendSimpleResponse(rt, call.inviteMsg, 200, "OK", sdp, call.localTag);
      this._start200OkRetransmit(rt, call, sdp);
    } finally {
      call._answering = false;
    }

    call.state = "ai_held";
    call.handledByAi = true;
    call.aiStartMs = Date.now();
    call.aiPhase = "speaking";
    this._rolloverAiCounter();
    this.aiHeldTodayCount += 1;
    this._dismissSiblingRingingCalls(call);

    // Pacer RTP 20ms independente do headset do operador
    let frameIdx = 0;
    call.aiPacerTimer = setInterval(() => {
      if (call.state !== "ai_held" || !call.rtpSocket) {
        if (call.aiPacerTimer) {
          clearInterval(call.aiPacerTimer);
          call.aiPacerTimer = null;
        }
        return;
      }
      const loop = this._getAiLoopFrames(call.payloadType);
      if (!loop.frames.length) return;

      const idx = frameIdx % loop.frames.length;
      const nextPhase = idx < loop.greetingFrameCount ? "speaking" : "waiting";
      if (nextPhase !== call.aiPhase) {
        call.aiPhase = nextPhase;
        this._emitState();
      }

      const g711 = loop.frames[idx];
      frameIdx += 1;
      if (call.remoteRtpIp && call.remoteRtpPort) {
        const header = Buffer.alloc(12);
        header[0] = 0x80;
        header[1] = call.payloadType & 0x7f;
        header.writeUInt16BE(call.rtpSeq & 0xffff, 2);
        header.writeUInt32BE(call.rtpTs >>> 0, 4);
        header.writeUInt32BE(call.rtpSsrc >>> 0, 8);
        call.rtpSeq = (call.rtpSeq + 1) & 0xffff;
        call.rtpTs = (call.rtpTs + g711.length) >>> 0;
        try {
          call.rtpSocket.send(Buffer.concat([header, g711]), call.remoteRtpPort, call.remoteRtpIp);
        } catch { /* ignora */ }
      }
    }, 20);
    if (call.aiPacerTimer.unref) call.aiPacerTimer.unref();

    this._emitState();
    return this.getSnapshot();
  }

  async assumeAiCall(callId) {
    const call = this.calls.get(callId);
    if (!call || (call.state !== "ai_held" && call.state !== "ringing")) {
      throw new Error("Chamada não está aguardando atendimento.");
    }
    return this.answerCall(callId);
  }

  async answerCall(callId) {
    const call = this.calls.get(callId);
    if (!call || (call.state !== "ringing" && call.state !== "ai_held")) {
      throw new Error("Chamada não está tocando.");
    }
    if (call._answering) return this.getSnapshot();
    const rt = this.accounts.get(call.accountId);
    if (!this._hasTransport(rt)) throw new Error("Conta SIP desconectada.");

    call._answering = true;
    try {
      const wasAiHeld = call.state === "ai_held";
      this._clearCallTimers(call);

      // Se já há outra chamada ativa, coloca ela em espera automaticamente (multi-linha!)
      if (this.activeCallId && this.activeCallId !== callId) {
        await this.holdCall(this.activeCallId).catch(() => {});
      }

      if (!wasAiHeld) {
        await this._openRtpSocket(call);
        const sdp = buildSdp({
          localIp: this._advIp(rt),
          rtpPort: call.rtpPort,
          direction: "sendrecv",
          payloadType: call.payloadType,
        });
        this._sendSimpleResponse(rt, call.inviteMsg, 200, "OK", sdp, call.localTag);
        this._start200OkRetransmit(rt, call, sdp);
      }

      call.state = "active";
      call.aiPhase = null;
      call.answerStartMs = Date.now();
      this.activeCallId = call.callId;
      this._dismissSiblingRingingCalls(call);
      this._startRtpWatchdog(call);
      this._emitState();
      return this.getSnapshot();
    } finally {
      call._answering = false;
    }
  }

  async rejectCall(callId) {
    const call = this.calls.get(callId);
    if (!call || call.state !== "ringing") throw new Error("Chamada não está tocando.");
    const rt = this.accounts.get(call.accountId);
    if (this._hasTransport(rt)) {
      this._sendSimpleResponse(rt, call.inviteMsg, 486, "Busy Here", "", call.localTag);
    }
    await this._finalizeCall(call, "rejected", "Desviada pelo operador");
    return this.getSnapshot();
  }

  async holdCall(callId) {
    const call = this.calls.get(callId);
    if (!call || call.state !== "active") throw new Error("Chamada não está ativa.");
    const rt = this.accounts.get(call.accountId);
    call.state = "held";
    if (this.activeCallId === callId) this.activeCallId = null;
    if (this._hasTransport(rt)) {
      this._sendReInvite(rt, call, "sendonly");
    }
    this._emitState();
    return this.getSnapshot();
  }

  async resumeCall(callId) {
    const call = this.calls.get(callId);
    if (!call || call.state !== "held") throw new Error("Chamada não está em espera.");
    if (this.activeCallId && this.activeCallId !== callId) {
      await this.holdCall(this.activeCallId).catch(() => {});
    }
    const rt = this.accounts.get(call.accountId);
    call.state = "active";
    this.activeCallId = callId;
    if (this._hasTransport(rt)) {
      this._sendReInvite(rt, call, "sendrecv");
    }
    this._startRtpWatchdog(call);
    this._emitState();
    return this.getSnapshot();
  }

  setMute(callId, muted) {
    const call = this.calls.get(callId);
    if (!call) throw new Error("Chamada não encontrada.");
    call.muted = Boolean(muted);
    this._emitState();
    return this.getSnapshot();
  }

  setNote(callId, note) {
    const call = this.calls.get(callId);
    if (call) {
      call.note = String(note || "").slice(0, 300);
    }
  }

  setDisposition(callId, disposition) {
    const call = this.calls.get(callId);
    if (!call) throw new Error("Chamada não encontrada.");
    const val = String(disposition || "").trim().toLowerCase();
    if (!ALLOWED_DISPOSITIONS.has(val)) {
      throw new Error("Tabulação inválida.");
    }
    call.disposition = val;
    this._emitState();
    return this.getSnapshot();
  }

  async setAutoAnswer(enabled) {
    this.autoAnswerEnabled = Boolean(enabled);
    await this._upsertSetting("voip_auto_answer", this.autoAnswerEnabled ? "true" : "false");
    this._emitState();
    return this.getSnapshot();
  }

  async updateAiConfig(partial = {}) {
    const prevGreeting = this.aiConfig.greetingText;
    const prevSource = this.aiConfig.audioSource;

    const next = {
      enabled: partial.enabled !== undefined ? Boolean(partial.enabled) : this.aiConfig.enabled,
      mode: ["busy_delay", "always_delay", "busy_instant"].includes(partial.mode) ? partial.mode : this.aiConfig.mode,
      delaySec: partial.delaySec !== undefined ? Math.min(20, Math.max(2, Number(partial.delaySec) || 5)) : this.aiConfig.delaySec,
      repeatSec: partial.repeatSec !== undefined ? Math.min(60, Math.max(10, Number(partial.repeatSec) || 25)) : this.aiConfig.repeatSec,
      greetingText: partial.greetingText !== undefined
        ? (String(partial.greetingText || "").trim().slice(0, 600) || DEFAULT_AI_GREETING)
        : this.aiConfig.greetingText,
      audioSource: partial.audioSource === "custom_wav" || partial.audioSource === "neural"
        ? partial.audioSource
        : this.aiConfig.audioSource,
    };

    this.aiConfig = next;
    await this._upsertSetting("voip_ai_config", JSON.stringify(next));

    // Re-gera áudio TTS se estiver no modo neural e texto/origem mudou ou não há cache ainda
    if (next.audioSource === "neural" && (!this.aiGreetingPcm || next.greetingText !== prevGreeting || prevSource !== "neural")) {
      const tts = await synthesizePtBrTtsToPcm8k(next.greetingText);
      this.aiGreetingPcm = tts.pcm;
      this.aiVoiceName = tts.voiceName;
      this.aiVoiceFallback = Boolean(tts.fallback);
    }

    this.aiLoopCache.clear();
    this._emitState();
    return this.getSnapshot();
  }

  async setCustomAiWav(wavBuf) {
    const pcm = parseWavToPcm8k(wavBuf);
    this.aiGreetingPcm = pcm;
    this.aiVoiceName = "Áudio .WAV personalizado";
    this.aiVoiceFallback = false;
    this.aiConfig = { ...this.aiConfig, audioSource: "custom_wav" };
    this.aiLoopCache.clear();
    await this._upsertSetting("voip_ai_custom_wav_b64", wavBuf.toString("base64"));
    await this._upsertSetting("voip_ai_config", JSON.stringify(this.aiConfig));
    this._emitState();
    return this.getSnapshot();
  }

  async getAiPreviewWav() {
    if (!this.aiGreetingPcm) {
      if (this.aiConfig.audioSource === "neural") {
        const tts = await synthesizePtBrTtsToPcm8k(this.aiConfig.greetingText);
        this.aiGreetingPcm = tts.pcm;
        this.aiVoiceName = tts.voiceName;
        this.aiVoiceFallback = Boolean(tts.fallback);
        this.aiLoopCache.clear();
      } else {
        this.aiGreetingPcm = generateComfortChimePcm8k();
      }
    }
    return pcm8kToWavBuffer(this.aiGreetingPcm);
  }

  async updateQuickDirectory(list) {
    if (!Array.isArray(list)) throw new Error("Diretório inválido.");
    this.quickDirectory = list
      .filter((d) => d && typeof d === "object")
      .map((d) => ({
        name: String(d.name || "").trim().slice(0, 40),
        ext: String(d.ext || "").trim().slice(0, 30),
      }))
      .filter((d) => d.name && d.ext)
      .slice(0, 12);
    await this._upsertSetting("voip_quick_directory", JSON.stringify(this.quickDirectory));
    this._emitState();
    return this.getSnapshot();
  }

  sendDtmf(callId, digit) {
    const call = this.calls.get(callId);
    if (!call || call.state !== "active") throw new Error("Nenhuma chamada ativa para enviar DTMF.");
    const key = String(digit || "").toUpperCase();
    if (DTMF_MAP[key] === undefined) throw new Error("Dígito DTMF inválido.");
    const rt = this.accounts.get(call.accountId);
    call.dtmfHistory += key;

    // 1. Envia RFC 2833 RTP telephone-event (3 pacotes + 3 pacotes End)
    if (call.rtpSocket && call.remoteRtpPort) {
      const eventCode = DTMF_MAP[key];
      const ts = call.rtpTs >>> 0;
      const sendEv = (endBit, duration) => {
        const pkt = Buffer.alloc(16);
        pkt[0] = 0x80;
        pkt[1] = (call.dtmfPt || 101) & 0x7f;
        pkt.writeUInt16BE(call.rtpSeq & 0xffff, 2);
        pkt.writeUInt32BE(ts, 4);
        pkt.writeUInt32BE(call.rtpSsrc >>> 0, 8);
        pkt[12] = eventCode;
        pkt[13] = (endBit ? 0x80 : 0x00) | 10; // volume 10
        pkt.writeUInt16BE(duration, 14);
        call.rtpSeq = (call.rtpSeq + 1) & 0xffff;
        try {
          call.rtpSocket.send(pkt, call.remoteRtpPort, call.remoteRtpIp, () => {});
        } catch { /* ignora socket encerrado */ }
      };
      sendEv(false, 160);
      sendEv(false, 480);
      sendEv(true, 960);
      call.rtpTs = (call.rtpTs + 960) >>> 0;
    }

    // 2. Também envia SIP INFO (fallback para porteiros/PABX legados)
    if (this._hasTransport(rt)) {
      const body = `Signal=${key}\r\nDuration=160\r\n`;
      this._sendInDialogRequest(rt, call, "INFO", ["Content-Type: application/dtmf-relay"], body);
    }

    this._emitState();
    return this.getSnapshot();
  }

  async transferCall(callId, targetNumber) {
    const call = this.calls.get(callId);
    if (!call || (call.state !== "active" && call.state !== "held")) {
      throw new Error("Chamada precisa estar ativa ou em espera para transferir.");
    }
    const cleanTarget = String(targetNumber || "").trim();
    if (!cleanTarget) throw new Error("Informe o ramal de destino.");
    const rt = this.accounts.get(call.accountId);
    if (this._hasTransport(rt)) {
      const referTo = cleanTarget.includes("@")
        ? `sip:${cleanTarget}`
        : `sip:${cleanTarget}@${rt.cfg.server}`;
      this._sendInDialogRequest(rt, call, "REFER", [
        `Refer-To: <${referTo}>`,
        `Referred-By: <sip:${rt.cfg.username}@${rt.cfg.server}>`,
      ]);
      // Captura snapshot do diálogo antes de _finalizeCall remover de this.calls
      const callSnap = {
        callId: call.callId,
        remoteContact: call.remoteContact,
        remoteUri: call.remoteUri,
        remoteTag: call.remoteTag,
        localTag: call.localTag,
      };
      const byeTimer = setTimeout(() => {
        if (!rt.stopping && this._hasTransport(rt)) {
          this._sendInDialogRequest(rt, callSnap, "BYE");
        }
      }, 400);
      if (byeTimer.unref) byeTimer.unref();
    }
    await this._finalizeCall(call, "transferred", `Transferida para ${cleanTarget}`);
    return this.getSnapshot();
  }

  async attendedTransfer(sourceCallId, targetCallId) {
    const source = this.calls.get(sourceCallId);
    const target = this.calls.get(targetCallId);
    if (!source || !target || sourceCallId === targetCallId) {
      throw new Error("Selecione uma chamada em espera e outra em consulta válidas.");
    }
    if (source.state !== "held" && source.state !== "active") {
      throw new Error("Chamada de origem precisa estar ativa ou em espera.");
    }
    if (target.state !== "active" && target.state !== "held") {
      throw new Error("Chamada de consulta precisa estar ativa ou em espera.");
    }
    if (source.accountId !== target.accountId) {
      throw new Error("Transferência assistida exige que ambas as chamadas estejam na mesma conta SIP.");
    }

    const rt = this.accounts.get(source.accountId);
    if (this._hasTransport(rt)) {
      const baseUri = String(target.remoteUri || `sip:${target.callerId}@${rt.cfg.server}`).split("?")[0];
      const replaces = encodeURIComponent(
        `${target.callId};to-tag=${target.remoteTag || ""};from-tag=${target.localTag || ""}`
      );
      this._sendInDialogRequest(rt, source, "REFER", [
        `Refer-To: <${baseUri}?Replaces=${replaces}>`,
        `Referred-By: <sip:${rt.cfg.username}@${rt.cfg.server}>`,
      ]);
      const sourceSnap = {
        callId: source.callId,
        remoteContact: source.remoteContact,
        remoteUri: source.remoteUri,
        remoteTag: source.remoteTag,
        localTag: source.localTag,
      };
      const targetSnap = {
        callId: target.callId,
        remoteContact: target.remoteContact,
        remoteUri: target.remoteUri,
        remoteTag: target.remoteTag,
        localTag: target.localTag,
      };
      const byeTimer = setTimeout(() => {
        if (!rt.stopping && this._hasTransport(rt)) {
          this._sendInDialogRequest(rt, sourceSnap, "BYE");
          this._sendInDialogRequest(rt, targetSnap, "BYE");
        }
      }, 400);
      if (byeTimer.unref) byeTimer.unref();
    }

    await this._finalizeCall(source, "transferred", `Transferência assistida para ${target.callerId}`);
    await this._finalizeCall(target, "answered", "Consulta de transferência");
    return this.getSnapshot();
  }

  async dialOut(accountId, targetNumber, operatorName = "") {
    const rt = this.accounts.get(Number(accountId));
    if (!this._hasTransport(rt)) throw new Error("Conta SIP selecionada não está ativa.");
    const cleanTarget = String(targetNumber || "").trim();
    if (!cleanTarget) throw new Error("Informe o número ou ramal para discar.");

    if (this.activeCallId) {
      await this.holdCall(this.activeCallId).catch(() => {});
    }

    const matched = await this._matchDeviceByCaller(cleanTarget);
    const callId = `${randomHex(10)}@idpulse`;
    const targetUri = cleanTarget.includes("@")
      ? `sip:${cleanTarget}`
      : `sip:${cleanTarget}@${rt.cfg.server}`;

    const call = {
      callId,
      accountId: rt.cfg.id,
      accountLabel: `${rt.cfg.username} • ${rt.cfg.label}`,
      direction: "outbound",
      state: "dialing",
      callerId: cleanTarget,
      callerName: matched?.name || cleanTarget,
      condoId: matched?.condo_id || null,
      condoName: matched?.condo_name || `Discagem — ${cleanTarget}`,
      voipInstructions: String(matched?.voip_instructions || ""),
      voipContacts: parseContactsJsonSafe(matched?.voip_contacts_json),
      deviceName: matched?.name || "Ligação de Saída",
      deviceId: matched?.id || null,
      hasRtsp: Boolean(matched?.rtsp_url || matched?.ip),
      partner: matched?.condo_partner || rt.cfg.partner || rt.cfg.label,
      remoteUri: targetUri,
      remoteContact: targetUri,
      remoteTag: "",
      localTag: randomHex(6),
      inviteCseq: 0,
      inviteBranch: "",
      remoteRtpIp: rt.resolvedIp,
      remoteRtpPort: 0,
      payloadType: 0,
      dtmfPt: 101,
      rtpSocket: null,
      rtpPort: 0,
      rtpSeq: Math.floor(Math.random() * 65535),
      rtpTs: Math.floor(Math.random() * 0x7fffffff),
      rtpSsrc: crypto.randomBytes(4).readUInt32BE(0),
      rtpLastSeq: null,
      rtpRxPackets: 0,
      rtpLostPackets: 0,
      rtpLastArrivalMs: 0,
      rtpJitterMs: 0,
      rtpLossPct: 0,
      rtpLastEmitMs: 0,
      muted: false,
      dtmfHistory: "",
      note: "",
      disposition: "",
      handledByAi: false,
      aiStartMs: null,
      aiPhase: null,
      aiScheduledAtMs: null,
      aiTriggerTimer: null,
      autoAnswerTimer: null,
      aiPacerTimer: null,
      ringTimeoutTimer: null,
      rtpWatchdogTimer: null,
      okRetransmitTimer: null,
      dialTimeoutTimer: null,
      ackReceived: false,
      _answering: false,
      operatorName: operatorName || this.operatorName,
      waitStartMs: Date.now(),
      answerStartMs: null,
    };

    await this._openRtpSocket(call);
    this.calls.set(callId, call);
    this.activeCallId = callId;
    this._sendOutboundInvite(rt, call);
    call.dialTimeoutTimer = setTimeout(() => {
      call.dialTimeoutTimer = null;
      const cur = this.calls.get(callId);
      if (!cur || cur.state !== "dialing") return;
      if (!rt.stopping && this._hasTransport(rt)) {
        const advIp = this._advIp(rt);
        const advPort = this._advPort(rt);
        const lines = [
          `CANCEL ${cur.remoteUri} SIP/2.0`,
          `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${cur.inviteBranch};rport`,
          "Max-Forwards: 70",
          `From: <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${cur.localTag}`,
          `To: <${cur.remoteUri}>`,
          `Call-ID: ${cur.callId}`,
          `CSeq: ${cur.inviteCseq} CANCEL`,
          "Content-Length: 0",
          "",
          "",
        ];
        this._sendRaw(rt, lines.join("\r\n"));
      }
      this._finalizeCall(cur, "failed", "Sem resposta no destino").catch(() => {});
    }, this.dialTimeoutMs);
    if (call.dialTimeoutTimer.unref) call.dialTimeoutTimer.unref();
    this._emitState();
    return this.getSnapshot();
  }

  _sendOutboundInvite(rt, call, authHeader = "") {
    const cseq = rt.cseq++;
    const branch = `z9hG4bK${randomHex(8)}`;
    call.inviteCseq = cseq;
    call.inviteBranch = branch;
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const sdp = buildSdp({ localIp: advIp, rtpPort: call.rtpPort, direction: "sendrecv", payloadType: 0 });

    const lines = [
      `INVITE ${call.remoteUri} SIP/2.0`,
      `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${branch};rport`,
      "Max-Forwards: 70",
      `From: "${rt.cfg.displayName}" <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${call.localTag}`,
      `To: <${call.remoteUri}>`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${cseq} INVITE`,
      `Contact: ${this._contactUri(rt)}`,
      "User-Agent: IDPulse-VoIP/1.0",
    ];
    if (authHeader) lines.push(authHeader);
    lines.push("Content-Type: application/sdp", `Content-Length: ${Buffer.byteLength(sdp, "utf8")}`, "", sdp);

    this._prunePendingAuth(rt);
    rt.pendingAuth.set(cseq, { method: "INVITE", uri: call.remoteUri, callId: call.callId, retryCount: authHeader ? 1 : 0, ts: Date.now() });
    this._sendRaw(rt, lines.join("\r\n"));
  }

  _sendReInvite(rt, call, direction) {
    const sdp = buildSdp({
      localIp: this._advIp(rt),
      rtpPort: call.rtpPort,
      direction,
      payloadType: call.payloadType,
    });
    this._sendInDialogRequest(rt, call, "INVITE", ["Content-Type: application/sdp"], sdp);
  }

  _sendAck(rt, call) {
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const branch = `z9hG4bK${randomHex(8)}`;
    const toTag = call.remoteTag ? `;tag=${call.remoteTag}` : "";
    const lines = [
      `ACK ${call.remoteContact || call.remoteUri} SIP/2.0`,
      `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${branch};rport`,
      "Max-Forwards: 70",
      `From: <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${call.localTag}`,
      `To: <${call.remoteUri}>${toTag}`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${call.inviteCseq || 1} ACK`,
      "Content-Length: 0",
      "",
      "",
    ];
    this._sendRaw(rt, lines.join("\r\n"));
  }

  _sendAckForFailure(rt, call, errMsg) {
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const lines = [
      `ACK ${call.remoteUri} SIP/2.0`,
      `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${call.inviteBranch || `z9hG4bK${randomHex(8)}`};rport`,
      "Max-Forwards: 70",
      `From: <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${call.localTag}`,
      `To: ${errMsg.headers.to || `<${call.remoteUri}>`}`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${errMsg.cseqNum} ACK`,
      "Content-Length: 0",
      "",
      "",
    ];
    this._sendRaw(rt, lines.join("\r\n"));
  }

  _sendInDialogRequest(rt, call, method, extraHeaders = [], body = "") {
    const cseq = rt.cseq++;
    const branch = `z9hG4bK${randomHex(8)}`;
    const advIp = this._advIp(rt);
    const advPort = this._advPort(rt);
    const toTag = call.remoteTag ? `;tag=${call.remoteTag}` : "";
    const target = call.remoteContact || call.remoteUri;

    const lines = [
      `${method} ${target} SIP/2.0`,
      `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${branch};rport`,
      "Max-Forwards: 70",
      `From: <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${call.localTag}`,
      `To: <${call.remoteUri}>${toTag}`,
      `Call-ID: ${call.callId}`,
      `CSeq: ${cseq} ${method}`,
      `Contact: ${this._contactUri(rt)}`,
      "User-Agent: IDPulse-VoIP/1.0",
      ...extraHeaders,
      `Content-Length: ${Buffer.byteLength(body, "utf8")}`,
      "",
      body,
    ];
    this._sendRaw(rt, lines.join("\r\n"));
  }

  async hangupCall(callId) {
    const call = this.calls.get(callId);
    if (!call) return this.getSnapshot();
    const rt = this.accounts.get(call.accountId);

    if (this._hasTransport(rt)) {
      if (call.state === "ringing") {
        this._sendSimpleResponse(rt, call.inviteMsg, 486, "Busy Here", "", call.localTag);
      } else if (call.state === "dialing") {
        // CANCEL para chamada de saída ainda chamando
        const advIp = this._advIp(rt);
        const advPort = this._advPort(rt);
        const lines = [
          `CANCEL ${call.remoteUri} SIP/2.0`,
          `Via: SIP/2.0/${this._viaProto(rt)} ${advIp}:${advPort};branch=${call.inviteBranch};rport`,
          "Max-Forwards: 70",
          `From: <sip:${rt.cfg.username}@${rt.cfg.server}>;tag=${call.localTag}`,
          `To: <${call.remoteUri}>`,
          `Call-ID: ${call.callId}`,
          `CSeq: ${call.inviteCseq} CANCEL`,
          "Content-Length: 0",
          "",
          "",
        ];
        this._sendRaw(rt, lines.join("\r\n"));
      } else {
        this._sendInDialogRequest(rt, call, "BYE");
      }
    }

    if (call.state === "ai_held" && !call.answerStartMs) {
      await this._finalizeCall(call, "missed", "Desligada durante espera da IA");
    } else {
      await this._finalizeCall(call, call.answerStartMs ? "answered" : "missed");
    }
    return this.getSnapshot();
  }

  async _finalizeCall(call, finalStatus, extraNote = "") {
    if (!this.calls.has(call.callId)) return;
    this._clearCallTimers(call);
    this.calls.delete(call.callId);
    if (this.activeCallId === call.callId) {
      this.activeCallId = null;
    }
    if (call.rtpSocket) {
      try {
        call.rtpSocket.close();
      } catch { /* ignora */ }
      call.rtpSocket = null;
    }

    // Notifica frontend imediatamente para cortar toque e fechar pop-up com latência zero
    this._emitState();

    const nowMs = Date.now();
    const waitSec = call.answerStartMs
      ? Math.max(0, Math.round((call.answerStartMs - call.waitStartMs) / 1000))
      : Math.max(0, Math.round((nowMs - call.waitStartMs) / 1000));
    const durSec = call.answerStartMs ? Math.max(1, Math.round((nowMs - call.answerStartMs) / 1000)) : 0;
    const note = [call.note, extraNote].filter(Boolean).join(" • ").slice(0, 300);
    const slaMet = (finalStatus === "answered" || finalStatus === "transferred") ? waitSec <= 15 : false;
    const viaAi = Boolean(call.handledByAi);
    const disposition = String(call.disposition || "").slice(0, 40);
    const rtpJitterMs = Number(call.rtpJitterMs) || 0;
    const rtpLossPct = Number(call.rtpLossPct) || 0;

    if (this.db) {
      try {
        await this.db.query(
          `INSERT INTO voip_call_logs
           (account_id, account_label, direction, caller_id, caller_name, condo_name, device_name, partner, operator_name, wait_seconds, duration_seconds, status, note, disposition, via_ai, sla_met, rtp_jitter_ms, rtp_loss_pct, started_at, ended_at)
           VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14,$15,$16,$17,$18,$19,$20)`,
          [
            call.accountId,
            call.accountLabel,
            call.direction,
            call.callerId,
            call.callerName,
            call.condoName,
            call.deviceName,
            call.partner,
            call.operatorName || this.operatorName,
            waitSec,
            durSec,
            finalStatus,
            note,
            disposition,
            viaAi,
            slaMet,
            rtpJitterMs,
            rtpLossPct,
            new Date(call.waitStartMs),
            new Date(nowMs),
          ]
        );
      } catch (err) {
        console.error("[VoIP] Erro ao salvar log de chamada:", err.message);
      }
    }

    if (finalStatus === "missed" && call.direction === "inbound" && this.db && isLicenseActive() && hasFeature("telegram")) {
      try {
        const { notifyVoipMissedTelegram } = require("./telegram");
        notifyVoipMissedTelegram(this.db, {
          condoName: call.condoName,
          deviceName: call.deviceName,
          callerId: call.callerId,
          accountLabel: call.accountLabel,
          waitSeconds: waitSec,
          viaAi,
          note,
        }).catch(() => {});
      } catch { /* ignora */ }
    }
  }

  setOperatorStatus(status, operatorName) {
    if (["available", "break", "dnd"].includes(status)) {
      this.operatorStatus = status;
    }
    if (operatorName) this.operatorName = String(operatorName).slice(0, 80);
    this._emitState();
    return this.getSnapshot();
  }

  getSnapshot() {
    this._rolloverAiCounter();
    const accounts = Array.from(this.accounts.values()).map((rt) => ({
      id: rt.cfg.id,
      label: rt.cfg.label,
      partner: rt.cfg.partner,
      server: rt.cfg.server,
      port: rt.cfg.port,
      transport: rt.cfg.transport,
      username: rt.cfg.username,
      displayName: rt.cfg.displayName,
      color: rt.cfg.color,
      enabled: rt.cfg.enabled,
      regState: rt.regState,
      lastError: rt.lastError,
      registeredAt: rt.registeredAt,
    }));

    const calls = Array.from(this.calls.values()).map((c) => ({
      callId: c.callId,
      accountId: c.accountId,
      accountLabel: c.accountLabel,
      direction: c.direction,
      state: c.state,
      callerId: c.callerId,
      callerName: c.callerName,
      condoId: c.condoId || null,
      condoName: c.condoName,
      voipInstructions: c.voipInstructions || "",
      voipContacts: Array.isArray(c.voipContacts) ? c.voipContacts : [],
      deviceName: c.deviceName,
      deviceId: c.deviceId,
      hasRtsp: c.hasRtsp,
      partner: c.partner,
      muted: c.muted,
      dtmfHistory: c.dtmfHistory,
      note: c.note,
      disposition: c.disposition || "",
      handledByAi: Boolean(c.handledByAi),
      aiStartMs: c.aiStartMs || null,
      aiPhase: c.aiPhase || null,
      aiScheduledAtMs: c.aiScheduledAtMs || null,
      rtpJitterMs: Number(c.rtpJitterMs) || 0,
      rtpLossPct: Number(c.rtpLossPct) || 0,
      waitStartMs: c.waitStartMs,
      answerStartMs: c.answerStartMs,
    }));

    return {
      operatorStatus: this.operatorStatus,
      activeCallId: this.activeCallId,
      autoAnswer: this.autoAnswerEnabled,
      aiConfig: { ...this.aiConfig },
      aiVoiceName: this.aiVoiceName,
      aiVoiceFallback: Boolean(this.aiVoiceFallback),
      aiHeldTodayCount: this.aiHeldTodayCount,
      quickDirectory: this.quickDirectory,
      accounts,
      calls,
    };
  }

  _emitState() {
    this.emit("state", this.getSnapshot());
  }
}

const voipEngine = new VoipEngine();

module.exports = {
  voipEngine,
  VoipEngine,
  pcm16ToG711,
  g711ToPcm16,
  parseSipMessage,
  buildDigestHeader,
  parseSdp,
  buildSdp,
};
