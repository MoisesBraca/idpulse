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
    // 1. Headers de segurança (CSP estrita, Permissions-Policy, HSTS sob proxy HTTPS)
    const healthRes = await fetch(`${base}/api/license/health`, {
      headers: { "X-Forwarded-Proto": "https" },
    });
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get("content-security-policy") || "", /script-src 'self'/);
    assert.match(healthRes.headers.get("permissions-policy") || "", /geolocation=\(\)/);
    assert.match(healthRes.headers.get("strict-transport-security") || "", /max-age=\d+; includeSubDomains/);

    // 2. Login admin
    const loginRes = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "secret123" }),
    });
    assert.equal(loginRes.status, 200);
    const { token } = await loginRes.json();

    // 3. Refresh gera novo token válido
    const refreshRes = await fetch(`${base}/api/admin/refresh`, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(refreshRes.status, 200);
    const { token: refreshedToken } = await refreshRes.json();
    assert.ok(refreshedToken);

    // 4. Cria licença com privilégios customizados, limites e nome com fórmula (=cmd) para testar CSV seguro
    const createRes = await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshedToken}` },
      body: JSON.stringify({
        clientName: "=Cliente Alpha",
        features: { digifort: false, rtsp_popup: false, telegram: true },
        limits: { maxCondos: 10, maxUsers: 5 },
      }),
    });
    assert.equal(createRes.status, 200);
    const { license } = await createRes.json();
    assert.match(license.licenseKey, /^IDP-/);

    // 5. Valida no PC-1 e verifica assinatura Ed25519
    const val1 = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        licenseKey: license.licenseKey,
        product: "idpulse",
        machineId: "PC-1",
        hostname: "BASE-ALPHA",
        appVersion: "3.12.0",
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

    // 6. Outro PC deve dar machine_mismatch
    const valOther = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey: license.licenseKey, product: "idpulse", machineId: "PC-2" }),
    });
    const bodyOther = await valOther.json();
    assert.equal(bodyOther.valid, false);
    assert.equal(bodyOther.payload.status, "machine_mismatch");

    // 7. Estende validade (+30d) e depois define como vitalícia (0)
    const extRes = await fetch(`${base}/api/admin/licenses/${license.id}/extend`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshedToken}` },
      body: JSON.stringify({ days: 30 }),
    });
    assert.equal(extRes.status, 200);
    const extBody = await extRes.json();
    assert.match(extBody.license.expiresAt, /^\d{4}-\d{2}-\d{2}$/);

    const lifeRes = await fetch(`${base}/api/admin/licenses/${license.id}/extend`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshedToken}` },
      body: JSON.stringify({ days: 0 }),
    });
    assert.equal(lifeRes.status, 200);
    assert.equal((await lifeRes.json()).license.expiresAt, "");

    // 8. Regenera chave e confirma limpeza do machineId
    const regenRes = await fetch(`${base}/api/admin/licenses/${license.id}/regenerate-key`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshedToken}` },
      body: JSON.stringify({ resetMachine: true }),
    });
    assert.equal(regenRes.status, 200);
    const regenBody = await regenRes.json();
    assert.notEqual(regenBody.license.licenseKey, license.licenseKey);
    assert.equal(regenBody.license.machineId, "");

    // 9. Desativa licença no painel admin
    const disRes = await fetch(`${base}/api/admin/licenses/${license.id}`, {
      method: "PUT",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${refreshedToken}` },
      body: JSON.stringify({ status: "disabled", message: "Acesso suspenso" }),
    });
    assert.equal(disRes.status, 200);

    const valDis = await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey: regenBody.license.licenseKey, product: "idpulse", machineId: "PC-1" }),
    });
    const bodyDis = await valDis.json();
    assert.equal(bodyDis.valid, false);
    assert.equal(bodyDis.payload.status, "disabled");
    assert.equal(bodyDis.payload.message, "Acesso suspenso");

    // 10. Backup manual + listagem + CSV seguro (anti formula injection) + meta + auditoria
    const bkpRes = await fetch(`${base}/api/admin/backups/run`, {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(bkpRes.status, 200);
    const bkpBody = await bkpRes.json();
    assert.equal(bkpBody.success, true);
    assert.ok(bkpBody.backups.length >= 1);

    const csvRes = await fetch(`${base}/api/admin/licenses/export.csv`, {
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(csvRes.status, 200);
    const csvText = await csvRes.text();
    assert.ok(csvText.includes(`"'=Cliente Alpha"`));

    const metaRes = await fetch(`${base}/api/admin/meta`, {
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(metaRes.status, 200);
    const metaBody = await metaRes.json();
    assert.equal(metaBody.serverVersion, "3.0.0");
    assert.equal(metaBody.stats.total, 1);

    const auditRes = await fetch(`${base}/api/admin/audit?limit=50`, {
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(auditRes.status, 200);
    const auditBody = await auditRes.json();
    const actions = new Set(auditBody.logs.map((r) => r.action));
    assert.ok(actions.has("LOGIN_OK"));
    assert.ok(actions.has("CRIAR_LICENCA"));
    assert.ok(actions.has("MACHINE_MISMATCH"));
    assert.ok(actions.has("REGENERAR_CHAVE"));
    assert.ok(actions.has("RENOVAR_VALIDADE"));
    assert.ok(actions.has("BACKUP_MANUAL"));

    // 11. Logout revoga token imediatamente (401 ao reusar)
    const logoutRes = await fetch(`${base}/api/admin/logout`, {
      method: "POST",
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(logoutRes.status, 200);

    const afterLogout = await fetch(`${base}/api/admin/licenses`, {
      headers: { Authorization: `Bearer ${refreshedToken}` },
    });
    assert.equal(afterLogout.status, 401);
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("license-server bloqueia brute-force no login apos 10 falhas e registra auditoria", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-lic-bf-"));
  const { app, store } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "senha-forte-123",
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    for (let i = 1; i <= 9; i++) {
      const r = await fetch(`${base}/api/admin/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username: "admin", password: "errada" }),
      });
      assert.equal(r.status, 401);
    }

    const r10 = await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "errada" }),
    });
    assert.equal(r10.status, 429);
    assert.ok(r10.headers.get("retry-after"));

    const logs = store.all("SELECT action FROM license_audit_logs WHERE action = 'BRUTEFORCE_BLOQUEADO'");
    assert.equal(logs.length, 1);
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("license-server gerencia comandos remotos Ed25519, redige senha apos ACK e cancela pendentes", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-lic-rem-"));
  const { app, store, publicKeyPem } = await createLicenseServer({
    dataDir: tmpDir,
    adminUser: "admin",
    adminPass: "senha-remota-123",
  });

  const server = await new Promise((resolve) => {
    const s = app.listen(0, "127.0.0.1", () => resolve(s));
  });
  const base = `http://127.0.0.1:${server.address().port}`;

  try {
    const { token } = await (await fetch(`${base}/api/admin/login`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username: "admin", password: "senha-remota-123" }),
    })).json();

    const { license } = await (await fetch(`${base}/api/admin/licenses`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        clientName: "Cliente Remoto",
        planName: "Pro",
        monthlyPrice: 290,
      }),
    })).json();
    assert.equal(license.monthlyPrice, 290);
    assert.equal(license.planName, "Pro");

    // Vincula PC-REMOTO
    await fetch(`${base}/api/license/validate`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ licenseKey: license.licenseKey, product: "idpulse", machineId: "PC-REMOTO" }),
    });

    // Enfileira ADD_DEVICE com senha
    const cmdRes = await fetch(`${base}/api/admin/licenses/${license.id}/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        action: "ADD_DEVICE",
        payload: {
          condoName: "Portal Teste",
          name: "Facial Entrada",
          type: "facial",
          ip: "172.16.10.50",
          port: "80",
          login: "admin",
          senha: "SegredoSuperForte!",
          sip_ramal: "1815",
        },
      }),
    });
    assert.equal(cmdRes.status, 200);
    const { command } = await cmdRes.json();
    // UI admin nunca deve receber a senha em texto puro
    assert.equal(command.payload.senha, "[redacted]");

    // Cliente sincroniza inventario (mesmo se tentar mandar senha, deve ser removida) e recebe comando assinado
    const sync1 = await (await fetch(`${base}/api/license/remote/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        licenseKey: license.licenseKey,
        product: "idpulse",
        machineId: "PC-REMOTO",
        inventory: {
          condos: [{ id: 1, name: "Portal Teste", partner: "2BSpace" }],
          devices: [{ id: 10, condo_id: 1, name: "Old", type: "facial", ip: "10.0.0.1", port: "80", senha: "NAO_SALVAR" }],
        },
        acks: [],
      }),
    })).json();
    assert.equal(sync1.ok, true);
    assert.equal(sync1.commands.length, 1);
    const delivered = sync1.commands[0];
    assert.equal(delivered.payload.senha, "SegredoSuperForte!");
    assert.equal(
      crypto.verify(null, Buffer.from(delivered.payloadStr, "utf8"), publicKeyPem, Buffer.from(delivered.signature, "base64")),
      true
    );

    // Verifica que inventario não gravou senha
    const invRow = store.get("SELECT inventory_json FROM licenses WHERE id = ?", [license.id]);
    assert.equal(invRow.inventory_json.includes("NAO_SALVAR"), false);

    // Cliente envia ACK e confirma que a senha foi redatada no banco da Central
    await fetch(`${base}/api/license/remote/sync`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        licenseKey: license.licenseKey,
        product: "idpulse",
        machineId: "PC-REMOTO",
        acks: [{ commandUid: delivered.commandUid, ok: true, message: "Criado com sucesso" }],
      }),
    });
    const dbCmd = store.get("SELECT status, payload_json FROM remote_commands WHERE command_uid = ?", [delivered.commandUid]);
    assert.equal(dbCmd.status, "acked");
    assert.equal(dbCmd.payload_json.includes("SegredoSuperForte!"), false);
    assert.equal(dbCmd.payload_json.includes("[redacted]"), true);

    // Enfileira comando extra e testa cancelamento
    const cancelCreate = await (await fetch(`${base}/api/admin/licenses/${license.id}/commands`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({ action: "ADD_CONDO", payload: { name: "Temporario" } }),
    })).json();
    const cancelRes = await fetch(`${base}/api/admin/commands/${cancelCreate.command.commandUid}`, {
      method: "DELETE",
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(cancelRes.status, 200);
  } finally {
    await new Promise((r) => server.close(r));
    store.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
