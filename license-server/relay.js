const crypto = require("crypto");
const { WebSocketServer, WebSocket } = require("ws");

const AUTH_TIMEOUT_MS = 8000;
const HEARTBEAT_MS = 25000;
const MAX_WS_PAYLOAD = 12 * 1024 * 1024;
const DEFAULT_PROXY_TIMEOUT_MS = 20000;
const PDF_PROXY_TIMEOUT_MS = 45000;

function slugifyName(name) {
  const base = String(name || "base")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, 48);
  return base || "base";
}

function getSlugForLicense(lic, allRows = []) {
  const rawSlug = slugifyName(lic.clientName);
  const duplicates = allRows.filter((r) => slugifyName(r.client_name) === rawSlug);
  return duplicates.length > 1 ? `${rawSlug}-${lic.id}` : rawSlug;
}

function isAllowedSubPath(subPath) {
  if (!subPath || typeof subPath !== "string") return false;
  if (!subPath.startsWith("/api/")) return false;
  if (subPath.includes("..") || subPath.includes("\\")) return false;
  const pathOnly = subPath.split("?")[0].toLowerCase();
  if (pathOnly === "/api/license/activate" || pathOnly === "/api/license/refresh") return false;
  return true;
}

function pickSafeRequestHeaders(headers = {}, clientIp = "") {
  const out = {};
  if (headers.authorization) out.authorization = String(headers.authorization);
  if (headers["content-type"]) out["content-type"] = String(headers["content-type"]);
  if (headers.accept) out.accept = String(headers.accept);
  if (clientIp) out["x-forwarded-for"] = String(clientIp);
  return out;
}

function createRelayManager({ store, formatLicenseRow, recordAudit, getClientIp }) {
  const agents = new Map(); // licenseId -> agent
  const relayMetrics = new Map(); // licenseId -> metrics
  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_WS_PAYLOAD });
  let heartbeatTimer = null;
  const CONFLICT_ACTIVE_MS = 30 * 60 * 1000;

  function ensureMetrics(licenseId) {
    const key = Number(licenseId);
    if (!relayMetrics.has(key)) {
      relayMetrics.set(key, {
        requestsCount: 0,
        lastReqAt: "",
        conflictCount: 0,
        conflictHosts: "",
        conflictAt: "",
        lastConnectedAt: "",
        lastHostname: "",
        lastDisconnectReason: "",
        lastDisconnectAt: "",
      });
    }
    return relayMetrics.get(key);
  }

  function resolveLicenseBySlug(slug) {
    const clean = String(slug || "").trim().toLowerCase();
    if (!clean) return null;
    const rows = store.all("SELECT * FROM licenses");
    for (const row of rows) {
      const lic = formatLicenseRow(row);
      if (getSlugForLicense(lic, rows) === clean) {
        return { lic, slug: clean };
      }
    }
    return null;
  }

  function isLicenseOnline(licenseId) {
    const agent = agents.get(Number(licenseId));
    return Boolean(agent && agent.ws && agent.ws.readyState === WebSocket.OPEN);
  }

  function disconnectLicense(licenseId, reason = "Desconectado pelo administrador", closeCode = 4003) {
    const id = Number(licenseId);
    const m = ensureMetrics(id);
    m.lastDisconnectReason = String(reason || "").slice(0, 120);
    m.lastDisconnectAt = new Date().toISOString();
    const agent = agents.get(id);
    if (!agent) return false;
    agents.delete(id);
    for (const [, p] of agent.pending.entries()) {
      clearTimeout(p.timer);
      p.reject(Object.assign(new Error(reason), { code: "BASE_OFFLINE" }));
    }
    agent.pending.clear();
    try {
      agent.ws.close(closeCode, reason.slice(0, 120));
    } catch {
      // ignore
    }
    return true;
  }

  function getLicenseRelayInfo(licenseId) {
    const id = Number(licenseId);
    const agent = agents.get(id);
    const m = ensureMetrics(id);
    const online = Boolean(agent && agent.ws && agent.ws.readyState === WebSocket.OPEN);
    const conflictActive = Boolean(
      m.conflictAt && (Date.now() - new Date(m.conflictAt).getTime()) < CONFLICT_ACTIVE_MS
    );
    return {
      online,
      hostname: online ? (agent.hostname || m.lastHostname || "") : (m.lastHostname || ""),
      appVersion: online ? (agent.appVersion || "") : "",
      connectedAt: online ? (agent.connectedAt || "") : (m.lastConnectedAt || ""),
      requestsCount: m.requestsCount || 0,
      lastReqAt: m.lastReqAt || "",
      lastDisconnectReason: online ? "" : (m.lastDisconnectReason || ""),
      lastDisconnectAt: online ? "" : (m.lastDisconnectAt || ""),
      conflict: {
        active: conflictActive,
        hosts: m.conflictHosts || "",
        at: m.conflictAt || "",
        count: m.conflictCount || 0,
      },
    };
  }

  function getRelaySummary() {
    let onlineCount = 0;
    for (const agent of agents.values()) {
      if (agent && agent.ws && agent.ws.readyState === WebSocket.OPEN) onlineCount += 1;
    }
    let totalRequests = 0;
    const conflicts = [];
    const now = Date.now();
    for (const [licId, m] of relayMetrics.entries()) {
      totalRequests += m.requestsCount || 0;
      if (m.conflictAt && (now - new Date(m.conflictAt).getTime()) < CONFLICT_ACTIVE_MS) {
        const row = store.get("SELECT client_name FROM licenses WHERE id = ?", [licId]);
        if (row) {
          conflicts.push({
            licenseId: licId,
            clientName: row.client_name,
            hosts: m.conflictHosts || "",
            at: m.conflictAt,
            count: m.conflictCount || 1,
          });
        }
      }
    }
    return {
      onlineCount,
      conflictCount: conflicts.length,
      totalRequests,
      conflicts,
    };
  }

  function listPublicBases() {
    const rows = store.all("SELECT * FROM licenses ORDER BY client_name ASC");
    const out = [];
    for (const row of rows) {
      const lic = formatLicenseRow(row);
      if (lic.status === "disabled" || !lic.mobileRelayEnabled) continue;
      out.push({
        slug: getSlugForLicense(lic, rows),
        name: lic.clientName,
        hostname: lic.lastHostname || "",
        online: isLicenseOnline(lic.id),
        lastSeenAt: lic.lastSeenAt || "",
      });
    }
    return out;
  }

  function handleAgentConnection(ws, req) {
    const ip = getClientIp(req);
    let authedAgent = null;
    let isAlive = true;
    let missedPongs = 0;

    const authTimer = setTimeout(() => {
      if (!authedAgent) {
        try {
          ws.send(JSON.stringify({ type: "auth_error", error: "Timeout na autenticação do túnel." }));
          ws.close(4001, "Auth timeout");
        } catch {
          ws.terminate();
        }
      }
    }, AUTH_TIMEOUT_MS);

    ws.on("pong", () => {
      isAlive = true;
      missedPongs = 0;
    });

    ws.on("message", (raw) => {
      isAlive = true;
      missedPongs = 0;
      let msg;
      try {
        msg = JSON.parse(raw.toString("utf8"));
      } catch {
        return;
      }

      if (!authedAgent) {
        if (msg?.type !== "auth") return;
        clearTimeout(authTimer);
        const rawKey = typeof msg.licenseKey === "string" ? msg.licenseKey.trim().toUpperCase() : "";
        const machineId = typeof msg.machineId === "string" ? msg.machineId.trim().slice(0, 128) : "";
        const hostname = typeof msg.hostname === "string" ? msg.hostname.trim().slice(0, 120) : "";
        const appVersion = typeof msg.appVersion === "string" ? msg.appVersion.trim().slice(0, 40) : "";

        if (!rawKey) {
          ws.send(JSON.stringify({ type: "auth_error", error: "Chave de licença ausente." }));
          ws.close(4001, "Missing key");
          return;
        }

        const row = store.get("SELECT * FROM licenses WHERE UPPER(license_key) = ?", [rawKey]);
        if (!row) {
          recordAudit("relay", "RELAY_AUTH_FALHA", rawKey.slice(0, 40), "Chave não encontrada", ip, { throttleMs: 60000 });
          ws.send(JSON.stringify({ type: "auth_error", error: "Chave de licença inválida." }));
          ws.close(4001, "Invalid key");
          return;
        }

        const lic = formatLicenseRow(row);
        if (lic.status === "disabled") {
          ws.send(JSON.stringify({ type: "auth_error", error: "Licença desativada." }));
          ws.close(4003, "License disabled");
          return;
        }
        if (!lic.mobileRelayEnabled) {
          ws.send(JSON.stringify({ type: "auth_error", error: "Relay Mobile desabilitado para esta licença." }));
          ws.close(4003, "Relay disabled");
          return;
        }

        const nowIso = new Date().toISOString();
        if (lic.machineLocked && machineId) {
          if (!lic.machineId) {
            store.run("UPDATE licenses SET machine_id = ?, updated_at = ? WHERE id = ?", [machineId, nowIso, lic.id]);
          } else if (lic.machineId !== machineId) {
            recordAudit("relay", "RELAY_MACHINE_MISMATCH", lic.clientName, hostname || "--", ip, { throttleMs: 60000 });
            ws.send(JSON.stringify({ type: "auth_error", error: "Machine ID não corresponde à licença." }));
            ws.close(4003, "Machine mismatch");
            return;
          }
        }

        store.run(
          "UPDATE licenses SET last_seen_at = ?, last_hostname = ?, last_version = ?, last_ip = ? WHERE id = ?",
          [nowIso, hostname || lic.lastHostname, appVersion || lic.lastVersion, ip || lic.lastIp, lic.id]
        );

        const allRows = store.all("SELECT id, client_name FROM licenses");
        const slug = getSlugForLicense(lic, allRows);
        const metrics = ensureMetrics(lic.id);

        if (agents.has(lic.id)) {
          const existing = agents.get(lic.id);
          const sameMachine =
            (existing.machineId && machineId && existing.machineId === machineId) ||
            (!existing.machineId && !machineId && existing.hostname && hostname && existing.hostname === hostname);
          if (!sameMachine) {
            const existingLabel = existing.hostname || existing.machineId || "PC-1";
            const incomingLabel = hostname || machineId || "PC-2";
            const hosts = `${existingLabel} × ${incomingLabel}`;
            metrics.conflictCount = (metrics.conflictCount || 0) + 1;
            metrics.conflictHosts = hosts;
            metrics.conflictAt = nowIso;
            disconnectLicense(lic.id, `Outra estação assumiu esta licença (${incomingLabel})`, 4009);
            recordAudit(
              "relay",
              "RELAY_CONFLITO_2PC",
              lic.clientName,
              `${hosts} disputando a mesma licença (reconexão pausada 5 min)`,
              ip,
              { throttleMs: 15 * 60 * 1000 }
            );
          } else {
            disconnectLicense(lic.id, "Reconexão da mesma estação", 4000);
          }
        }

        metrics.lastConnectedAt = nowIso;
        metrics.lastHostname = hostname || lic.lastHostname;
        metrics.lastDisconnectReason = "";
        metrics.lastDisconnectAt = "";

        authedAgent = {
          ws,
          licenseId: lic.id,
          slug,
          clientName: lic.clientName,
          machineId,
          hostname: hostname || lic.lastHostname,
          appVersion: appVersion || lic.lastVersion,
          connectedAt: nowIso,
          requestCount: 0,
          pending: new Map(),
          isAlive: () => isAlive,
          getMissedPongs: () => missedPongs,
          recordHeartbeatMiss: () => {
            missedPongs += 1;
            isAlive = false;
            return missedPongs;
          },
          markPing: () => { isAlive = false; },
        };
        agents.set(lic.id, authedAgent);

        // Conexões normais do Relay atualizam apenas métricas/saúde (sem poluir a Auditoria!)
        ws.send(JSON.stringify({ type: "auth_ok", slug, clientName: lic.clientName }));
        return;
      }

      if (msg?.type === "ping") {
        try {
          ws.send(JSON.stringify({ type: "pong", ts: Date.now() }));
        } catch {
          // ignore
        }
        return;
      }
      if (msg?.type === "pong") {
        return;
      }

      if (msg?.type === "http_res" && msg.id && authedAgent.pending.has(msg.id)) {
        const entry = authedAgent.pending.get(msg.id);
        authedAgent.pending.delete(msg.id);
        clearTimeout(entry.timer);
        entry.resolve(msg);
      }
    });

    ws.on("close", (_code, reasonBuf) => {
      clearTimeout(authTimer);
      if (authedAgent && agents.get(authedAgent.licenseId) === authedAgent) {
        const m = ensureMetrics(authedAgent.licenseId);
        const reason = Buffer.isBuffer(reasonBuf) ? reasonBuf.toString("utf8").trim() : String(reasonBuf || "").trim();
        m.lastDisconnectReason = (reason || "Conexão encerrada pela estação").slice(0, 120);
        m.lastDisconnectAt = new Date().toISOString();
        agents.delete(authedAgent.licenseId);
        for (const [, p] of authedAgent.pending.entries()) {
          clearTimeout(p.timer);
          p.reject(Object.assign(new Error("Base desconectada durante a requisição."), { code: "BASE_OFFLINE" }));
        }
        authedAgent.pending.clear();
      }
    });

    ws.on("error", () => {
      // handled in close
    });
  }

  function attachWebSocketServer(httpServer) {
    httpServer.on("upgrade", (req, socket, head) => {
      let pathname = "";
      try {
        pathname = new URL(req.url, "http://localhost").pathname;
      } catch {
        socket.destroy();
        return;
      }
      if (pathname !== "/api/license/relay/agent") return;

      wss.handleUpgrade(req, socket, head, (ws) => {
        handleAgentConnection(ws, req);
      });
    });

    if (heartbeatTimer) clearInterval(heartbeatTimer);
    heartbeatTimer = setInterval(() => {
      for (const [licId, agent] of agents.entries()) {
        if (!agent.isAlive() && agent.getMissedPongs() >= 2) {
          disconnectLicense(licId, "Heartbeat timeout", 4008);
          try { agent.ws.terminate(); } catch { /* ignore */ }
          continue;
        }
        agent.recordHeartbeatMiss();
        try {
          if (agent.ws.readyState === WebSocket.OPEN) {
            agent.ws.ping();
            agent.ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
          }
        } catch {
          disconnectLicense(licId, "Ping error", 4008);
        }
      }
    }, HEARTBEAT_MS);
  }

  async function proxyHttpRequest(slug, req, res) {
    const resolved = resolveLicenseBySlug(slug);
    if (!resolved) {
      return res.status(404).json({ error: "Base não encontrada." });
    }
    const { lic } = resolved;

    if (lic.status === "disabled" || !lic.mobileRelayEnabled) {
      return res.status(403).json({
        error: "Acesso Mobile Relay bloqueado pelo administrador.",
        code: "RELAY_DISABLED",
      });
    }

    const prefix = `/api/license/relay/${slug}`;
    const originalUrl = req.originalUrl || req.url || "";
    const subPath = originalUrl.startsWith(prefix) ? originalUrl.slice(prefix.length) : "";
    if (!isAllowedSubPath(subPath)) {
      return res.status(400).json({ error: "Rota de relay inválida ou não permitida." });
    }

    const agent = agents.get(lic.id);
    if (!agent || agent.ws.readyState !== WebSocket.OPEN) {
      if (subPath.split("?")[0] === "/api/health" && req.method === "GET") {
        return res.json({
          ok: true,
          relay: true,
          baseOnline: false,
          lastSeenAt: lic.lastSeenAt || "",
        });
      }
      return res.status(503).json({
        error: "Base temporariamente offline (sem túnel WSS ativo).",
        code: "BASE_OFFLINE",
        lastSeenAt: lic.lastSeenAt || "",
      });
    }

    const reqId = crypto.randomUUID();
    const isSlow = /pdf|digifort|status-report|final-report/i.test(subPath);
    const timeoutMs = isSlow ? PDF_PROXY_TIMEOUT_MS : DEFAULT_PROXY_TIMEOUT_MS;
    const metrics = ensureMetrics(lic.id);
    agent.requestCount = (agent.requestCount || 0) + 1;
    metrics.requestsCount = (metrics.requestsCount || 0) + 1;
    metrics.lastReqAt = new Date().toISOString();

    const bodyBuf = Buffer.isBuffer(req.body)
      ? req.body
      : req.body && typeof req.body === "object" && Object.keys(req.body).length > 0
        ? Buffer.from(JSON.stringify(req.body), "utf8")
        : Buffer.alloc(0);

    try {
      const reply = await new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          agent.pending.delete(reqId);
          reject(Object.assign(new Error("Tempo esgotado aguardando resposta da base."), { code: "BASE_TIMEOUT" }));
        }, timeoutMs);

        agent.pending.set(reqId, { resolve, reject, timer });
        agent.ws.send(
          JSON.stringify({
            type: "http_req",
            id: reqId,
            method: req.method,
            path: subPath,
            headers: pickSafeRequestHeaders(req.headers, getClientIp(req)),
            bodyBase64: bodyBuf.length > 0 ? bodyBuf.toString("base64") : "",
          })
        );
      });

      const status = Number(reply.status) || 502;
      res.status(status);
      const rHeaders = reply.headers && typeof reply.headers === "object" ? reply.headers : {};
      if (rHeaders["content-type"]) res.setHeader("Content-Type", String(rHeaders["content-type"]));
      if (rHeaders["content-disposition"]) res.setHeader("Content-Disposition", String(rHeaders["content-disposition"]));
      res.setHeader("Cache-Control", "no-store");
      const outBuf = reply.bodyBase64 ? Buffer.from(reply.bodyBase64, "base64") : Buffer.alloc(0);
      return res.send(outBuf);
    } catch (err) {
      if (err?.code === "BASE_OFFLINE") {
        return res.status(503).json({
          error: "Base temporariamente offline (sem túnel WSS ativo).",
          code: "BASE_OFFLINE",
          lastSeenAt: lic.lastSeenAt || "",
        });
      }
      return res.status(504).json({ error: err?.message || "Falha de comunicação com a base." });
    }
  }

  function closeAll() {
    if (heartbeatTimer) {
      clearInterval(heartbeatTimer);
      heartbeatTimer = null;
    }
    for (const licId of Array.from(agents.keys())) {
      disconnectLicense(licId, "Servidor reiniciando");
    }
    try {
      wss.close();
    } catch {
      // ignore
    }
  }

  return {
    attachWebSocketServer,
    proxyHttpRequest,
    listPublicBases,
    isLicenseOnline,
    disconnectLicense,
    getLicenseRelayInfo,
    getRelaySummary,
    getSlugForLicense: (lic) => {
      const allRows = store.all("SELECT id, client_name FROM licenses");
      return getSlugForLicense(lic, allRows);
    },
    closeAll,
  };
}

module.exports = { createRelayManager, slugifyName, isAllowedSubPath };
