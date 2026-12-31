const http = require("http");
const os = require("os");
const WebSocket = require("ws");
const { getLicenseConnectionInfo } = require("./license");

const BACKOFF_MS = [3000, 5000, 10000, 20000, 30000];
const CONFLICT_OR_BLOCKED_RETRY_MS = 5 * 60 * 1000;
const CLIENT_PING_MS = 20000;
const CLIENT_STALE_MS = 65000;
const MAX_LOCAL_RESPONSE_BYTES = 10 * 1024 * 1024;
const LOCAL_REQ_TIMEOUT_MS = 40000;

let activeWs = null;
let reconnectTimer = null;
let lastCtx = null;
let stopped = true;
let backoffIdx = 0;
let relayStatus = {
  connected: false,
  url: "",
  slug: "",
  lastError: "",
  connectedAt: null,
};

function deriveRelayWsUrl(serverUrl) {
  const clean = String(serverUrl || "").trim().replace(/\/+$/, "");
  if (!clean) return "";
  try {
    const u = new URL(clean);
    const proto = u.protocol === "https:" ? "wss:" : "ws:";
    const basePath = u.pathname.replace(/\/+$/, "");
    return `${proto}//${u.host}${basePath}/relay/agent`;
  } catch {
    return "";
  }
}

function isSafeRelayPath(subPath) {
  if (!subPath || typeof subPath !== "string") return false;
  if (!subPath.startsWith("/api/")) return false;
  if (subPath.includes("..") || subPath.includes("\\")) return false;
  const pathOnly = subPath.split("?")[0].toLowerCase();
  if (pathOnly === "/api/license/activate" || pathOnly === "/api/license/refresh") return false;
  return true;
}

function forwardLocalHttp(localPort, reqMsg) {
  return new Promise((resolve) => {
    const method = String(reqMsg.method || "GET").toUpperCase();
    const subPath = String(reqMsg.path || "");
    if (!isSafeRelayPath(subPath)) {
      return resolve({
        status: 400,
        headers: { "content-type": "application/json" },
        bodyBase64: Buffer.from(JSON.stringify({ error: "Rota não permitida pelo Cloud Relay." })).toString("base64"),
      });
    }

    const bodyBuf = reqMsg.bodyBase64 ? Buffer.from(reqMsg.bodyBase64, "base64") : Buffer.alloc(0);
    const inHeaders = reqMsg.headers && typeof reqMsg.headers === "object" ? reqMsg.headers : {};
    const outHeaders = {};
    if (inHeaders.authorization) outHeaders.authorization = String(inHeaders.authorization);
    if (inHeaders["content-type"]) outHeaders["content-type"] = String(inHeaders["content-type"]);
    if (inHeaders.accept) outHeaders.accept = String(inHeaders.accept);
    if (inHeaders["x-forwarded-for"]) outHeaders["x-forwarded-for"] = String(inHeaders["x-forwarded-for"]);
    if (bodyBuf.length > 0) outHeaders["content-length"] = String(bodyBuf.length);

    const localReq = http.request(
      {
        hostname: "127.0.0.1",
        port: Number(localPort),
        path: subPath,
        method,
        headers: outHeaders,
        timeout: LOCAL_REQ_TIMEOUT_MS,
      },
      (localRes) => {
        const chunks = [];
        let totalBytes = 0;
        let overflow = false;

        localRes.on("data", (chunk) => {
          totalBytes += chunk.length;
          if (totalBytes > MAX_LOCAL_RESPONSE_BYTES) {
            overflow = true;
            localReq.destroy();
            return;
          }
          chunks.push(chunk);
        });

        localRes.on("end", () => {
          if (overflow) {
            return resolve({
              status: 413,
              headers: { "content-type": "application/json" },
              bodyBase64: Buffer.from(JSON.stringify({ error: "Resposta excede o limite do Relay (10 MB)." })).toString("base64"),
            });
          }
          const respBuf = Buffer.concat(chunks);
          const respHeaders = {};
          if (localRes.headers["content-type"]) {
            respHeaders["content-type"] = String(localRes.headers["content-type"]);
          }
          if (localRes.headers["content-disposition"]) {
            respHeaders["content-disposition"] = String(localRes.headers["content-disposition"]);
          }
          resolve({
            status: Number(localRes.statusCode) || 200,
            headers: respHeaders,
            bodyBase64: respBuf.length > 0 ? respBuf.toString("base64") : "",
          });
        });
      }
    );

    localReq.on("timeout", () => {
      localReq.destroy(new Error("timeout"));
    });
    localReq.on("error", (err) => {
      resolve({
        status: 502,
        headers: { "content-type": "application/json" },
        bodyBase64: Buffer.from(JSON.stringify({ error: err?.message === "timeout" ? "Tempo esgotado no servidor local." : "Falha ao encaminhar para o ID Pulse local." })).toString("base64"),
      });
    });

    if (bodyBuf.length > 0) localReq.write(bodyBuf);
    localReq.end();
  });
}

function scheduleReconnect(ctx, delayOverrideMs = null) {
  if (stopped) return;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  const delay = delayOverrideMs != null
    ? delayOverrideMs
    : BACKOFF_MS[Math.min(backoffIdx, BACKOFF_MS.length - 1)];
  backoffIdx = Math.min(backoffIdx + 1, BACKOFF_MS.length - 1);
  reconnectTimer = setTimeout(() => {
    connectLoop(ctx).catch(() => scheduleReconnect(ctx));
  }, delay);
}

async function connectLoop(ctx) {
  if (stopped) return;

  let info;
  try {
    info = await ctx.getConnectionInfo(ctx.db);
  } catch {
    scheduleReconnect(ctx, 15000);
    return;
  }

  if (!info?.licenseKey || !info?.serverUrl) {
    relayStatus = { ...relayStatus, connected: false, lastError: "Licença ainda não ativada" };
    scheduleReconnect(ctx, 15000);
    return;
  }

  const wsUrl = deriveRelayWsUrl(info.serverUrl);
  if (!wsUrl) {
    relayStatus = { ...relayStatus, connected: false, lastError: "URL da Central inválida" };
    scheduleReconnect(ctx, 30000);
    return;
  }

  relayStatus = { ...relayStatus, url: wsUrl };

  let ws;
  try {
    ws = new WebSocket(wsUrl, { handshakeTimeout: 8000, maxPayload: 12 * 1024 * 1024 });
  } catch (err) {
    relayStatus = { ...relayStatus, connected: false, lastError: err.message };
    scheduleReconnect(ctx);
    return;
  }

  activeWs = ws;
  let lastActivityMs = Date.now();
  let keepaliveTimer = null;

  const clearKeepalive = () => {
    if (keepaliveTimer) {
      clearInterval(keepaliveTimer);
      keepaliveTimer = null;
    }
  };

  ws.on("ping", () => {
    lastActivityMs = Date.now();
  });
  ws.on("pong", () => {
    lastActivityMs = Date.now();
  });

  ws.on("open", () => {
    lastActivityMs = Date.now();
    try {
      ws.send(
        JSON.stringify({
          type: "auth",
          licenseKey: info.licenseKey,
          machineId: info.machineId || "",
          hostname: os.hostname(),
          appVersion: process.env.APP_VERSION || "3.15.7",
        })
      );
    } catch {
      // close will retry
    }
  });

  ws.on("message", async (raw) => {
    lastActivityMs = Date.now();
    let msg;
    try {
      msg = JSON.parse(raw.toString("utf8"));
    } catch {
      return;
    }

    if (msg?.type === "ping") {
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {
          // ignore
        }
      }
      return;
    }
    if (msg?.type === "pong") {
      return;
    }

    if (msg?.type === "auth_ok") {
      backoffIdx = 0;
      clearKeepalive();
      keepaliveTimer = setInterval(() => {
        if (ws.readyState !== WebSocket.OPEN) {
          clearKeepalive();
          return;
        }
        if (Date.now() - lastActivityMs > CLIENT_STALE_MS) {
          clearKeepalive();
          try { ws.close(4008, "Keepalive timeout"); } catch { ws.terminate(); }
          return;
        }
        try {
          ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
        } catch {
          // ignore
        }
      }, CLIENT_PING_MS);
      relayStatus = {
        connected: true,
        url: wsUrl,
        slug: msg.slug || "",
        lastError: "",
        connectedAt: new Date().toISOString(),
      };
      console.log(`[CloudRelay] Túnel WSS conectado em ${wsUrl} (base: ${msg.slug || info.licenseKey})`);
      return;
    }

    if (msg?.type === "auth_error") {
      relayStatus = {
        ...relayStatus,
        connected: false,
        lastError: msg.error || "Autenticação recusada",
      };
      return;
    }

    if (msg?.type === "http_req" && msg.id) {
      const resp = await forwardLocalHttp(ctx.localPort, msg);
      if (ws.readyState === WebSocket.OPEN) {
        try {
          ws.send(JSON.stringify({ type: "http_res", id: msg.id, ...resp }));
        } catch {
          // ignore send error on closing socket
        }
      }
    }
  });

  ws.on("close", (code, reasonBuf) => {
    clearKeepalive();
    if (activeWs === ws) activeWs = null;
    const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString("utf8") : String(reasonBuf || "");
    if (code === 4009 || code === 4003) {
      backoffIdx = 0;
      relayStatus = {
        ...relayStatus,
        connected: false,
        lastError: reason || (code === 4009
          ? "Outra estação assumiu esta licença (aguardando 5 min)"
          : "Relay bloqueado ou desabilitado"),
      };
      console.warn(`[CloudRelay] Túnel pausado por 5 min (código ${code}): ${relayStatus.lastError}`);
      scheduleReconnect(ctx, CONFLICT_OR_BLOCKED_RETRY_MS);
      return;
    }
    relayStatus = { ...relayStatus, connected: false };
    scheduleReconnect(ctx);
  });

  ws.on("error", (err) => {
    clearKeepalive();
    relayStatus = { ...relayStatus, connected: false, lastError: err?.message || "Erro WSS" };
  });
}

function startCloudRelay({ db, localPort, getConnectionInfo = getLicenseConnectionInfo }) {
  if (process.env.DISABLE_CLOUD_RELAY === "true") {
    return;
  }
  stopCloudRelay();
  stopped = false;
  backoffIdx = 0;
  const ctx = { db, localPort, getConnectionInfo };
  lastCtx = ctx;
  connectLoop(ctx).catch(() => scheduleReconnect(ctx));
}

function reconnectCloudRelay() {
  if (!lastCtx || process.env.DISABLE_CLOUD_RELAY === "true") {
    return false;
  }
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  stopped = false;
  backoffIdx = 0;
  if (activeWs) {
    const ws = activeWs;
    activeWs = null;
    try { ws.close(1000, "Reconnecting"); } catch { /* ignore */ }
  }
  connectLoop(lastCtx).catch(() => scheduleReconnect(lastCtx));
  return true;
}

function stopCloudRelay() {
  stopped = true;
  if (reconnectTimer) {
    clearTimeout(reconnectTimer);
    reconnectTimer = null;
  }
  if (activeWs) {
    const ws = activeWs;
    activeWs = null;
    try { ws.close(1000, "Shutdown"); } catch { /* ignore */ }
  }
  relayStatus = { ...relayStatus, connected: false };
}

function getCloudRelayStatus() {
  return { ...relayStatus };
}

module.exports = {
  startCloudRelay,
  reconnectCloudRelay,
  stopCloudRelay,
  getCloudRelayStatus,
  deriveRelayWsUrl,
};
