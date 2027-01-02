const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");

const { createLicenseServer } = require("../../license-server/server");
const {
  activateLicenseKey,
  syncLicenseWithServer,
  isLicenseActive,
  hasFeature,
  getLimits,
  licenseGuardMiddleware,
  featureRequired,
  onLicenseChange,
  resetLicenseStateForTests,
} = require("../services/license");

function createMockDb() {
  const store = new Map();
  return {
    store,
    async query(sql, params = []) {
      const s = String(sql);
      if (/SELECT\s+key,\s*value\s+FROM\s+settings/i.test(s)) {
        const rows = [];
        for (const [key, value] of store.entries()) {
          if (params.length === 0 || params.includes(key)) {
            rows.push({ key, value });
          }
        }
        return { rows };
      }
      if (/INSERT\s+INTO\s+settings/i.test(s)) {
        store.set(String(params[0]), String(params[1] ?? ""));
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE\s+settings/i.test(s)) {
        store.set(String(params[1]), String(params[0] ?? ""));
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };
}

function createMockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) {
      this.statusCode = code;
      return this;
    },
    json(payload) {
      this.body = payload;
      return this;
    },
  };
}

test("Integracao ID Pulse <-> License Server: ativacao, privilegios, offline 3 dias, clock rollback e bloqueio remoto", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-client-lic-"));
  const { app } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "testpass123",
    graceDays: 3,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = createMockDb();

  try {
    // 1. Cria licença via Admin API com módulos específicos e limites
    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "testpass123" }),
    });
    const { token } = await loginRes.json();

    const createRes = await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clientName: "Portaria Teste",
        features: { digifort: false, telegram: true, rtsp_popup: false },
        limits: { maxCondos: 7, maxUsers: 3 },
      }),
    });
    const { license } = await createRes.json();

    // 2. Ativa no ID Pulse
    const state = await activateLicenseKey(db, license.licenseKey, `${base}/api/license`);
    assert.equal(state.enforced, true);
    assert.equal(state.active, true);
    assert.equal(state.status, "active");
    assert.equal(state.clientName, "Portaria Teste");
    assert.equal(isLicenseActive(), true);
    assert.equal(hasFeature("digifort"), false);
    assert.equal(hasFeature("telegram"), true);
    assert.equal(hasFeature("rtsp_popup"), false);
    assert.deepEqual(getLimits(), { maxCondos: 7, maxUsers: 3 });

    // 3. Middleware featureRequired bloqueia digifort com 403 e permite telegram
    let nextCalled = false;
    const res403 = createMockRes();
    featureRequired("digifort")({}, res403, () => { nextCalled = true; });
    assert.equal(nextCalled, false);
    assert.equal(res403.statusCode, 403);
    assert.equal(res403.body.code, "FEATURE_DISABLED");

    const resOk = createMockRes();
    featureRequired("telegram")({}, resOk, () => { nextCalled = true; });
    assert.equal(nextCalled, true);

    // 4. Modo offline (servidor fora do ar): mantém ativo dentro da carência de 3 dias
    await new Promise((resolve) => server.close(resolve));
    const offlineState = await syncLicenseWithServer(db);
    assert.equal(offlineState.active, true);
    assert.equal(offlineState.offlineMode, true);
    assert.equal(hasFeature("digifort"), false);

    // 5. Proteção contra voltar o relógio do Windows (clock rollback > 10 min)
    db.store.set("license_last_verified_at", String(Date.now() + 5 * 60 * 60 * 1000));
    const tamperedState = await syncLicenseWithServer(db);
    assert.equal(tamperedState.active, false);
    assert.equal(tamperedState.status, "clock_tampered");

    // Restaura relógio e religa o servidor para testar bloqueio remoto
    db.store.set("license_last_verified_at", String(Date.now()));
    const server2 = await new Promise((resolve) => {
      const s = app.listen(0, "127.0.0.1", () => resolve(s));
    });
    const base2 = `http://127.0.0.1:${server2.address().port}`;
    db.store.set("license_server_url", `${base2}/api/license`);

    try {
      const disRes = await fetch(`${base2}/api/admin/licenses/${license.id}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
        body: JSON.stringify({ status: "disabled", message: "Mensalidade pendente" }),
      });
      assert.equal(disRes.status, 200);

      const blockedState = await syncLicenseWithServer(db);
      assert.equal(blockedState.active, false);
      assert.equal(blockedState.status, "disabled");
      assert.equal(blockedState.message, "Mensalidade pendente");

      const res402 = createMockRes();
      let guardNext = false;
      licenseGuardMiddleware({}, res402, () => { guardNext = true; });
      assert.equal(guardNext, false);
      assert.equal(res402.statusCode, 402);
      assert.equal(res402.body.code, "LICENSE_INACTIVE");
    } finally {
      await new Promise((resolve) => server2.close(resolve));
    }
  } finally {
    resetLicenseStateForTests();
    try { server.close(); } catch { /* já fechado */ }
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("Provisionamento remoto E2E: ADD_CONDO + ADD_DEVICE criptografado, ACK e inventario na Central", async () => {
  process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || "test-e2e-enc-key-123456789012345";
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-e2e-prov-"));
  const { app, store: licStore } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "e2epass123",
    graceDays: 3,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  // Mock DB com suporte a settings, condos, devices e audit_logs
  const settings = new Map();
  const condos = [];
  const devices = [];
  let nextCondoId = 1;
  let nextDevId = 1;

  const mockDb = {
    async query(sql, params = []) {
      const s = String(sql).trim();
      if (/SELECT\s+key,\s*value\s+FROM\s+settings/i.test(s)) {
        return {
          rows: Array.from(settings.entries())
            .filter(([k]) => params.length === 0 || params.includes(k))
            .map(([key, value]) => ({ key, value })),
        };
      }
      if (/INSERT\s+INTO\s+settings/i.test(s)) {
        settings.set(String(params[0]), String(params[1] ?? ""));
        return { rows: [], rowCount: 1 };
      }
      if (/UPDATE\s+settings/i.test(s)) {
        settings.set(String(params[1]), String(params[0] ?? ""));
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT\s+COUNT\(\*\)\s+AS\s+cnt\s+FROM\s+condos/i.test(s)) {
        return { rows: [{ cnt: condos.length }] };
      }
      if (/SELECT\s+id\s+FROM\s+condos\s+WHERE\s+LOWER\(name\)/i.test(s)) {
        const hit = condos.find((c) => c.name.toLowerCase() === String(params[0]).toLowerCase());
        return { rows: hit ? [{ id: hit.id }] : [] };
      }
      if (/SELECT\s+id\s+FROM\s+condos\s+WHERE\s+id\s*=/i.test(s)) {
        const hit = condos.find((c) => c.id === Number(params[0]));
        return { rows: hit ? [{ id: hit.id }] : [] };
      }
      if (/SELECT\s+id,\s*name,\s*city,\s*partner\s+FROM\s+condos/i.test(s)) {
        return { rows: [...condos] };
      }
      if (/INSERT\s+INTO\s+condos/i.test(s)) {
        condos.push({ id: nextCondoId++, name: params[0], city: params[1] || "", partner: params[2] || "" });
        return { rows: [], rowCount: 1 };
      }
      if (/SELECT\s+id,\s*condo_id,\s*name/i.test(s)) {
        return { rows: [...devices] };
      }
      if (/INSERT\s+INTO\s+devices/i.test(s)) {
        devices.push({
          id: nextDevId++,
          condo_id: params[0],
          name: params[1],
          type: params[2],
          ip: params[3],
          port: params[4],
          login: params[5],
          senha: params[6],
          sip_enabled: params[7],
          sip_ramal: params[8],
          rtsp_url: params[9],
          rtsp_popup_enabled: params[10],
          status: "checking",
          latency: null,
        });
        return { rows: [], rowCount: 1 };
      }
      if (/INSERT\s+INTO\s+audit_logs/i.test(s)) {
        return { rows: [], rowCount: 1 };
      }
      return { rows: [] };
    },
  };

  try {
    const { token } = await (await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "e2epass123" }),
    })).json();

    const { license } = await (await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ clientName: "Cliente E2E" }),
    })).json();

    // 1. Ativa no ID Pulse
    await activateLicenseKey(mockDb, license.licenseKey, `${base}/api/license`);

    // 2. Central enfileira ADD_CONDO e ADD_DEVICE (com senha)
    await fetch(`${base}/api/admin/licenses/${license.id}/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "ADD_CONDO", payload: { name: "Solar das Flores", partner: "Fox" } }),
    });
    await fetch(`${base}/api/admin/licenses/${license.id}/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "ADD_DEVICE",
        payload: {
          condoName: "Solar das Flores",
          name: "Facial Portaria",
          type: "facial",
          ip: "172.16.20.10",
          port: "80",
          login: "admin",
          senha: "DeviceSecret@2026",
          sip_ramal: "1901",
        },
      }),
    });

    // 3. ID Pulse executa sync (valida Ed25519, aplica comandos e manda ACK + inventário)
    await syncLicenseWithServer(mockDb);

    assert.equal(condos.length, 1);
    assert.equal(condos[0].name, "Solar das Flores");
    assert.equal(devices.length, 1);
    assert.equal(devices[0].name, "Facial Portaria");
    assert.match(devices[0].senha, /^enc:v1:/);
    assert.equal(devices[0].senha.includes("DeviceSecret@2026"), false);

    // 4. Confirma na Central que inventário chegou (sem senha) e comandos foram ACKed com senha redatada
    const remoteRes = await (await fetch(`${base}/api/admin/licenses/${license.id}/remote`, {
      headers: { Authorization: `Bearer ${token}` },
    })).json();
    assert.equal(remoteRes.inventory.condos.length, 1);
    assert.equal(remoteRes.inventory.devices.length, 1);
    assert.equal("senha" in remoteRes.inventory.devices[0], false);
    assert.equal(remoteRes.commands.length, 2);
    assert.ok(remoteRes.commands.every((c) => c.status === "acked"));
    const devCmd = remoteRes.commands.find((c) => c.action === "ADD_DEVICE");
    assert.equal(devCmd.payload.senha, "[redacted]");
  } finally {
    resetLicenseStateForTests();
    await new Promise((r) => server.close(r));
    licStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("License: HTTP 403 de proxy (sem valid:false) usa cache offline e onLicenseChange dispara ao mudar voip_center", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-lic-proxy-"));
  const { app, store: licStore } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "proxypass123",
    graceDays: 3,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;
  const db = createMockDb();

  const events = [];
  const unsub = onLicenseChange((ev) => events.push(ev));

  let proxyServer = null;
  try {
    const { token } = await (await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "proxypass123" }),
    })).json();

    const { license } = await (await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clientName: "Cliente Proxy",
        features: { voip_center: false },
      }),
    })).json();

    // 1. Ativa com voip_center=false -> dispara listener
    await activateLicenseKey(db, license.licenseKey, `${base}/api/license`);
    assert.equal(hasFeature("voip_center"), false);
    assert.ok(events.length >= 1, "onLicenseChange deve disparar na ativacao");

    // 2. Libera voip_center=true no Admin -> sync dispara listener novamente
    events.length = 0;
    await fetch(`${base}/api/admin/licenses/${license.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ features: { voip_center: true } }),
    });
    await syncLicenseWithServer(db);
    assert.equal(hasFeature("voip_center"), true);
    assert.equal(events.length, 1);
    assert.equal(events[0].prev.features.voip_center, false);
    assert.equal(events[0].next.features.voip_center, true);

    // 3. Proxy retorna HTTP 403 genérico (sem valid:false) -> deve manter cache offline ativo!
    const http = require("http");
    proxyServer = http.createServer((_req, res) => {
      res.writeHead(403, { "Content-Type": "text/html" });
      res.end("<html>Tailscale proxy error</html>");
    });
    await new Promise((resolve) => proxyServer.listen(0, "127.0.0.1", resolve));
    const proxyUrl = `http://127.0.0.1:${proxyServer.address().port}/api/license`;
    db.store.set("license_server_url", proxyUrl);

    const fallbackState = await syncLicenseWithServer(db);
    assert.equal(fallbackState.active, true, "HTTP 403 de proxy nao deve derrubar licenca");
    assert.equal(fallbackState.offlineMode, true);
    assert.equal(hasFeature("voip_center"), true);
  } finally {
    unsub();
    resetLicenseStateForTests();
    if (proxyServer) await new Promise((r) => proxyServer.close(r));
    await new Promise((r) => server.close(r));
    licStore.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
