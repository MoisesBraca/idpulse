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
