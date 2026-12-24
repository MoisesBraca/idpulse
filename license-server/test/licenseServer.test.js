const test = require("node:test");
const assert = require("node:assert/strict");
const crypto = require("crypto");
const os = require("os");
const fs = require("fs");
const path = require("path");

const { createLicenseServer } = require("../server");

test("license-server cria cliente, assina validacao Ed25519, trava PC e bloqueia quando desativada", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-lic-test-"));
  const { app, store, publicKeyPem } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "secret123",
    graceDays: 3,
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    // 1. Login admin
    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "secret123" }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    // 2. Cria licença com privilégios customizados e limites
    const createRes = await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clientName: "Cliente Alpha",
        features: { digifort: false, rtsp_popup: false, telegram: true },
        limits: { maxCondos: 10, maxUsers: 5 },
      }),
    });
    assert.equal(createRes.status, 200);
    const { license } = await createRes.json();
    assert.match(license.licenseKey, /^IDP-/);

    // 3. Valida no PC-1 e verifica assinatura Ed25519
    const val1 = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        licenseKey: license.licenseKey,
        product: "idpulse",
        machineId: "PC-1",
        hostname: "BASE-ALPHA",
        appVersion: "3.9.9",
      }),
    });
    assert.equal(val1.status, 200);
    const body1 = await val1.json();
    assert.equal(body1.valid, true);
    assert.equal(body1.payload.status, "active");
    assert.equal(body1.payload.features.digifort, false);
    assert.equal(body1.payload.features.telegram, true);
    assert.equal(body1.payload.limits.maxCondos, 10);

    const sigOk = crypto.verify(
      null,
      Buffer.from(body1.payloadStr, "utf8"),
      publicKeyPem,
      Buffer.from(body1.signature, "base64")
    );
    assert.equal(sigOk, true);

    // 4. Outro PC deve dar machine_mismatch
    const valOther = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey: license.licenseKey, product: "idpulse", machineId: "PC-2" }),
    });
    const bodyOther = await valOther.json();
    assert.equal(bodyOther.valid, false);
    assert.equal(bodyOther.payload.status, "machine_mismatch");

    // 5. Desativa licença no painel admin
    const disRes = await fetch(`${base}/api/admin/licenses/${license.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ status: "disabled", message: "Acesso suspenso" }),
    });
    assert.equal(disRes.status, 200);

    const valDis = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey: license.licenseKey, product: "idpulse", machineId: "PC-1" }),
    });
    const bodyDis = await valDis.json();
    assert.equal(bodyDis.valid, false);
    assert.equal(bodyDis.payload.status, "disabled");
    assert.equal(bodyDis.payload.message, "Acesso suspenso");
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
