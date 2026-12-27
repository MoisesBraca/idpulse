const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const express = require("express");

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
