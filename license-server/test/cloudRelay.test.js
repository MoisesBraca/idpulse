const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");
const WebSocket = require("ws");

const { createLicenseServer } = require("../server");
const { startCloudRelay, stopCloudRelay, getCloudRelayStatus } = require("../../backend/services/cloudRelay");

function listenOnRandomPort(server) {
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      resolve(server.address().port);
    });
  });
}

function waitFor(fn, timeoutMs = 4000, intervalMs = 50) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const timer = setInterval(() => {
      if (fn()) {
        clearInterval(timer);
        resolve();
        return;
      }
      if (Date.now() - start > timeoutMs) {
        clearInterval(timer);
        reject(new Error("Timeout aguardando condição"));
      }
    }, intervalMs);
  });
}

test("Cloud Relay E2E: túnel WSS, proxy HTTP, lista pública segura, /api/license/app e bloqueio imediato", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-relay-test-"));
  const adminUser = "admin";
  const adminPass = "SenhaForte@2026";

  const { app, store, attachRelay, relay } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser,
    adminPass,
    sessionSecret: "test-secret-relay-e2e",
  });

  const centralServer = http.createServer(app);
  attachRelay(centralServer);
  const centralPort = await listenOnRandomPort(centralServer);
  const centralUrl = `http://127.0.0.1:${centralPort}`;

  // Mock do backend ID Pulse local da base (127.0.0.1)
  const localApp = express();
  localApp.use(express.json());
  localApp.get("/api/health", (_req, res) => res.json({ ok: true, driver: "sqlite" }));
  localApp.post("/api/login", (req, res) => {
    res.json({ token: "jwt-base-token", user: { username: req.body?.username, role: "admin" } });
  });
  localApp.get("/api/data", (req, res) => {
    res.json({ authReceived: req.headers.authorization || "", condos: [{ id: 1, name: "Portal Teste" }] });
  });
  localApp.post("/api/devices/:id/open-door", (req, res) => {
    res.json({
      success: true,
      deviceId: Number(req.params.id),
      reason: req.body?.reason || "",
      authReceived: req.headers.authorization || "",
    });
  });

  const localServer = http.createServer(localApp);
  const localPort = await listenOnRandomPort(localServer);

  try {
    // 1) Login admin no Painel Privado e cria licença FoxProtege
    const loginAdmin = await fetch(`${centralUrl}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: adminUser, password: adminPass }),
    });
    assert.equal(loginAdmin.status, 200);
    const { token: adminToken } = await loginAdmin.json();

    const createRes = await fetch(`${centralUrl}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ clientName: "FoxProtege", product: "idpulse", status: "active" }),
    });
    assert.equal(createRes.status, 200);
    const { license } = await createRes.json();

    // 2) Antes do túnel conectar, /api/health via relay retorna baseOnline: false
    const preHealth = await fetch(`${centralUrl}/api/license/relay/foxprotege/api/health`);
    assert.equal(preHealth.status, 200);
    const preHealthJson = await preHealth.json();
    assert.equal(preHealthJson.relay, true);
    assert.equal(preHealthJson.baseOnline, false);

    // 3) Conecta o cliente cloudRelay da base (túnel WSS de saída)
    startCloudRelay({
      db: null,
      localPort,
      getConnectionInfo: async () => ({
        licenseKey: license.licenseKey,
        serverUrl: `${centralUrl}/api/license`,
        machineId: "machine-fox-001",
      }),
    });

    await waitFor(() => getCloudRelayStatus().connected && relay.isLicenseOnline(license.id));

    // 4) Lista pública segura não expõe licenseKey nem machineId
    const basesRes = await fetch(`${centralUrl}/api/license/relay/bases`);
    assert.equal(basesRes.status, 200);
    const basesJson = await basesRes.json();
    assert.equal(basesJson.bases.length, 1);
    assert.equal(basesJson.bases[0].slug, "foxprotege");
    assert.equal(basesJson.bases[0].online, true);
    assert.equal("licenseKey" in basesJson.bases[0], false);
    assert.equal("machineId" in basesJson.bases[0], false);

    // 5) Proxy E2E de login, /api/data e open-door preservando Authorization
    const mobileLogin = await fetch(`${centralUrl}/api/license/relay/foxprotege/api/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "123" }),
    });
    assert.equal(mobileLogin.status, 200);
    const mobileLoginJson = await mobileLogin.json();
    assert.equal(mobileLoginJson.token, "jwt-base-token");

    const dataRes = await fetch(`${centralUrl}/api/license/relay/foxprotege/api/data`, {
      headers: { Authorization: "Bearer jwt-base-token" },
    });
    assert.equal(dataRes.status, 200);
    const dataJson = await dataRes.json();
    assert.equal(dataJson.authReceived, "Bearer jwt-base-token");
    assert.equal(dataJson.condos[0].name, "Portal Teste");

    const doorRes = await fetch(`${centralUrl}/api/license/relay/foxprotege/api/devices/1/open-door`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: "Bearer jwt-base-token" },
      body: JSON.stringify({ reason: "Acionamento via Mobile Relay" }),
    });
    assert.equal(doorRes.status, 200);
    const doorJson = await doorRes.json();
    assert.equal(doorJson.success, true);
    assert.equal(doorJson.deviceId, 1);
    assert.equal(doorJson.reason, "Acionamento via Mobile Relay");
    assert.equal(doorJson.authReceived, "Bearer jwt-base-token");

    // 6) App Mobile PWA servido em /api/license/app/
    const appRes = await fetch(`${centralUrl}/api/license/app/`);
    assert.equal(appRes.status, 200);
    const appHtml = await appRes.text();
    assert.match(appHtml, /ID Pulse Mobile/i);

    // 6.1) CORS seguro no Relay para Capacitor (http://localhost) + 404 JSON em rota /api/license desconhecida
    const preflightRes = await fetch(`${centralUrl}/api/license/relay/bases`, {
      method: "OPTIONS",
      headers: { Origin: "http://localhost" },
    });
    assert.equal(preflightRes.status, 204);
    assert.equal(preflightRes.headers.get("access-control-allow-origin"), "http://localhost");

    const unknownRes = await fetch(`${centralUrl}/api/license/rota-inexistente`);
    assert.equal(unknownRes.status, 404);
    const unknownJson = await unknownRes.json();
    assert.match(unknownJson.error, /não encontrada/i);

    // 7) Bloquear Relay no Painel Privado derruba WSS na hora e retorna 403 RELAY_DISABLED
    const blockRes = await fetch(`${centralUrl}/api/admin/licenses/${license.id}/relay`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ enabled: false }),
    });
    assert.equal(blockRes.status, 200);
    assert.equal(relay.isLicenseOnline(license.id), false);

    const blockedData = await fetch(`${centralUrl}/api/license/relay/foxprotege/api/data`, {
      headers: { Authorization: "Bearer jwt-base-token" },
    });
    assert.equal(blockedData.status, 403);
    const blockedJson = await blockedData.json();
    assert.equal(blockedJson.code, "RELAY_DISABLED");
  } finally {
    stopCloudRelay();
    relay.closeAll();
    centralServer.close();
    localServer.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Relay Zero-Noise: não polui auditoria, detecta conflito 2 PCs (4009), limpa legado e exporta CSV", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-relay-noise-"));
  const adminUser = "admin";
  const adminPass = "SenhaForte@2026";

  const { app, store, attachRelay, relay } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser,
    adminPass,
    sessionSecret: "test-secret-relay-noise",
  });

  const centralServer = http.createServer(app);
  attachRelay(centralServer);
  const centralPort = await listenOnRandomPort(centralServer);
  const centralUrl = `http://127.0.0.1:${centralPort}`;
  const wsUrl = `ws://127.0.0.1:${centralPort}/api/license/relay/agent`;

  const connectAgent = (authPayload) =>
    new Promise((resolve, reject) => {
      const ws = new WebSocket(wsUrl);
      const info = { ws, closeCode: null, closeReason: "" };
      ws.on("close", (code, reason) => {
        info.closeCode = code;
        info.closeReason = reason.toString("utf8");
      });
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "auth_ok") resolve(info);
        if (msg.type === "auth_error") reject(new Error(msg.error));
      });
      ws.on("error", reject);
      ws.on("open", () => {
        ws.send(JSON.stringify({ type: "auth", ...authPayload }));
      });
    });

  try {
    const loginRes = await fetch(`${centralUrl}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: adminUser, password: adminPass }),
    });
    const { token: adminToken } = await loginRes.json();

    const createRes = await fetch(`${centralUrl}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ clientName: "FoxNoise", product: "idpulse", status: "active", machineLocked: false }),
    });
    const { license } = await createRes.json();

    // 1. Insere ruído legado RELAY_CONECTADO simulando histórico antigo
    store.run(
      "INSERT INTO license_audit_logs (actor, action, target, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["relay", "RELAY_CONECTADO", "FoxNoise", "OLD-PC", "1.2.3.4", new Date().toISOString()]
    );
    store.run(
      "INSERT INTO license_audit_logs (actor, action, target, details, ip, created_at) VALUES (?, ?, ?, ?, ?, ?)",
      ["relay", "RELAY_CONECTADO", "FoxNoise", "OLD-PC", "1.2.3.4", new Date().toISOString()]
    );

    // 2. Conexão normal não deve gravar novo RELAY_CONECTADO
    const agent1 = await connectAgent({
      licenseKey: license.licenseKey,
      machineId: "pc-alpha",
      hostname: "DESKTOP-ALPHA",
      appVersion: "3.15.5",
    });

    const auditMid = await fetch(`${centralUrl}/api/admin/audit?limit=50`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const auditMidJson = await auditMid.json();
    assert.equal(auditMidJson.legacyNoiseCount, 2);
    assert.equal(auditMidJson.logs.some((r) => r.action === "RELAY_CONECTADO"), false);

    // 3. Segundo PC diferente conecta com a mesma chave -> fecha PC1 com 4009 e grava 1 RELAY_CONFLITO_2PC
    const agent2 = await connectAgent({
      licenseKey: license.licenseKey,
      machineId: "pc-beta",
      hostname: "DESKTOP-BETA",
      appVersion: "3.15.5",
    });
    await waitFor(() => agent1.closeCode !== null);
    assert.equal(agent1.closeCode, 4009);

    const relayInfo = relay.getLicenseRelayInfo(license.id);
    assert.equal(relayInfo.conflict.active, true);
    assert.match(relayInfo.conflict.hosts, /DESKTOP-ALPHA/);
    assert.match(relayInfo.conflict.hosts, /DESKTOP-BETA/);

    const metaRes = await fetch(`${centralUrl}/api/admin/meta`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const metaJson = await metaRes.json();
    assert.equal(metaJson.relaySummary.conflictCount, 1);
    assert.equal(metaJson.legacyRelayNoiseCount, 2);

    const auditAfterConflict = await fetch(`${centralUrl}/api/admin/audit?limit=50`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const auditAfterJson = await auditAfterConflict.json();
    assert.equal(auditAfterJson.logs.filter((r) => r.action === "RELAY_CONFLITO_2PC").length, 1);

    // 4. Limpar ruído legado remove exatamente as 2 linhas antigas
    const cleanRes = await fetch(`${centralUrl}/api/admin/audit/relay-noise`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    const cleanJson = await cleanRes.json();
    assert.equal(cleanJson.success, true);
    assert.equal(cleanJson.deleted, 2);

    // 5. Exportar CSV retorna texto válido com RELAY_CONFLITO_2PC
    const csvRes = await fetch(`${centralUrl}/api/admin/audit/export.csv`, {
      headers: { Authorization: `Bearer ${adminToken}` },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.match(csvText, /;"RELAY_CONFLITO_2PC";/);
    assert.doesNotMatch(csvText, /;"RELAY_CONECTADO";/);

    agent2.ws.close();
  } finally {
    relay.closeAll();
    centralServer.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Relay keepalive JSON ping/pong e motivo de desconexão 4008", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-relay-ping-"));
  const adminUser = "admin";
  const adminPass = "SenhaForte@2026";
  const { app, store, attachRelay, relay } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser,
    adminPass,
    sessionSecret: "segredo-ping-1234567890",
  });

  const centralServer = http.createServer(app);
  attachRelay(centralServer);
  await new Promise((resolve) => centralServer.listen(0, "127.0.0.1", resolve));
  const centralPort = centralServer.address().port;
  const centralUrl = `http://127.0.0.1:${centralPort}`;
  const wsUrl = `ws://127.0.0.1:${centralPort}/api/license/relay/agent`;

  try {
    const loginRes = await fetch(`${centralUrl}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: adminUser, password: adminPass }),
    });
    const { token: adminToken } = await loginRes.json();

    const createRes = await fetch(`${centralUrl}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${adminToken}` },
      body: JSON.stringify({ clientName: "FoxPing", product: "idpulse", status: "active", machineLocked: false }),
    });
    const { license } = await createRes.json();

    let pongReceived = false;
    let closeCode = null;
    const ws = new WebSocket(wsUrl);
    await new Promise((resolve, reject) => {
      ws.on("error", reject);
      ws.on("close", (code) => { closeCode = code; });
      ws.on("message", (raw) => {
        const msg = JSON.parse(raw.toString("utf8"));
        if (msg.type === "auth_ok") resolve();
        if (msg.type === "pong") pongReceived = true;
      });
      ws.on("open", () => {
        ws.send(JSON.stringify({
          type: "auth",
          licenseKey: license.licenseKey,
          machineId: "pc-ping",
          hostname: "DESKTOP-PING",
          appVersion: "3.15.6",
        }));
      });
    });

    ws.send(JSON.stringify({ type: "ping", ts: Date.now() }));
    await waitFor(() => pongReceived === true);
    assert.equal(pongReceived, true);

    relay.disconnectLicense(license.id, "Heartbeat timeout", 4008);
    await waitFor(() => closeCode !== null);
    assert.equal(closeCode, 4008);

    const info = relay.getLicenseRelayInfo(license.id);
    assert.equal(info.online, false);
    assert.equal(info.lastDisconnectReason, "Heartbeat timeout");
  } finally {
    relay.closeAll();
    centralServer.close();
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
