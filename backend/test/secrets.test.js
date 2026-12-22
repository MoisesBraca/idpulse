const test = require("node:test");
const assert = require("node:assert/strict");

process.env.DATA_ENCRYPTION_KEY = "chave-de-teste-apenas-para-ci";

const {
  encryptSecret,
  decryptSecret,
  isEncryptedSecret,
  encryptBuffer,
  decryptBuffer,
  isEncryptedBuffer,
  migrateSecrets,
} = require("../services/secrets");

test("criptografa e descriptografa um segredo", () => {
  const original = "admin123";
  const encrypted = encryptSecret(original);

  assert.notEqual(encrypted, original);
  assert.ok(isEncryptedSecret(encrypted));
  assert.equal(decryptSecret(encrypted), original);
});

test("não criptografa duas vezes o mesmo valor", () => {
  const encrypted = encryptSecret("segredo");
  assert.equal(encryptSecret(encrypted), encrypted);
});

test("mantém compatibilidade com valores legados em texto puro", () => {
  assert.equal(decryptSecret("admin"), "admin");
  assert.equal(decryptSecret(""), "");
  assert.equal(decryptSecret(null), "");
});

test("retorna vazio (e não lança) quando a chave mudou", () => {
  const encrypted = encryptSecret("admin");
  process.env.DATA_ENCRYPTION_KEY = "outra-chave";
  try {
    assert.equal(decryptSecret(encrypted), "");
  } finally {
    process.env.DATA_ENCRYPTION_KEY = "chave-de-teste-apenas-para-ci";
  }
});

test("envelope de backup faz round-trip e detecta criptografia", () => {
  const original = Buffer.from("SQLite format 3\0conteudo-fake", "utf8");
  const encrypted = encryptBuffer(original);

  assert.ok(isEncryptedBuffer(encrypted));
  assert.notDeepEqual(encrypted, original);
  assert.deepEqual(decryptBuffer(encrypted), { data: original, encrypted: true });
});

test("backup legado em texto puro continua aceito", () => {
  const original = Buffer.from("SQLite format 3\0legado", "utf8");
  assert.deepEqual(decryptBuffer(original), { data: original, encrypted: false });
});

test("migra senhas e token do Telegram em texto puro", async () => {
  const devices = [
    { id: 1, senha: "admin" },
    { id: 2, senha: "1234" },
    { id: 3, senha: "" },
  ];
  const settings = [{ key: "telegram_bot_token", value: "123:token" }];

  const db = {
    async query(sql, params = []) {
      if (sql.includes("SELECT id, senha FROM devices")) return { rows: devices, rowCount: devices.length };
      if (sql.includes("UPDATE devices SET senha")) {
        devices.find((d) => d.id === params[1]).senha = params[0];
        return { rows: [], rowCount: 1 };
      }
      if (sql.includes("SELECT value FROM settings")) return { rows: settings, rowCount: 1 };
      if (sql.includes("UPDATE settings SET value")) {
        settings[0].value = params[0];
        return { rows: [], rowCount: 1 };
      }
      throw new Error(`Query não esperada no teste: ${sql}`);
    },
  };

  const result = await migrateSecrets(db);
  assert.equal(result.migratedDevices, 2);
  assert.equal(result.migratedSettings, 1);
  assert.ok(isEncryptedSecret(devices[0].senha));
  assert.equal(decryptSecret(devices[0].senha), "admin");
  assert.equal(devices[2].senha, "");
  assert.ok(isEncryptedSecret(settings[0].value));

  // Idempotente
  const secondRun = await migrateSecrets(db);
  assert.equal(secondRun.migratedDevices, 0);
  assert.equal(secondRun.migratedSettings, 0);
});
