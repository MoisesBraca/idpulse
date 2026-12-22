const crypto = require("crypto");

/**
 * Criptografia de segredos em repouso e de backups.
 *
 * - Senhas de dispositivos e token do Telegram são gravados no banco no formato
 *   "enc:v1:<iv>:<tag>:<ciphertext>" (AES-256-GCM).
 * - Backups enviados ao Telegram são criptografados com um envelope binário
 *   "IDPULSE-ENC1\n" + iv + tag + ciphertext.
 *
 * A chave é derivada de DATA_ENCRYPTION_KEY. Por compatibilidade, se ela não
 * existir, usamos JWT_SECRET (com aviso no console). Em produção, defina
 * DATA_ENCRYPTION_KEY e mantenha o mesmo valor entre reinícios/upgrades.
 */

const SECRET_PREFIX = "enc:v1:";
const BACKUP_MAGIC = Buffer.from("IDPULSE-ENC1\n", "utf8");
const IV_LENGTH = 12;
const TAG_LENGTH = 16;

let warnedFallback = false;

function deriveKey(rawKey, scope) {
  return crypto.createHash("sha256").update(`${scope}:${rawKey}`).digest();
}

function getRawDataKey() {
  const raw = process.env.DATA_ENCRYPTION_KEY || process.env.JWT_SECRET;
  if (!raw) {
    throw new Error(
      "DATA_ENCRYPTION_KEY (ou JWT_SECRET) não definido. Sem essa chave não é possível ler/gravar credenciais."
    );
  }
  if (!process.env.DATA_ENCRYPTION_KEY && !warnedFallback) {
    warnedFallback = true;
    console.warn(
      "[Segredos] DATA_ENCRYPTION_KEY não definida; usando JWT_SECRET como chave de dados. " +
        "Defina DATA_ENCRYPTION_KEY para separar as chaves e evitar perda de credenciais ao trocar o JWT_SECRET."
    );
  }
  return raw;
}

function getDataKey() {
  return deriveKey(getRawDataKey(), "idpulse:data:v1");
}

function getBackupKey() {
  const raw = process.env.BACKUP_ENCRYPTION_KEY || getRawDataKey();
  return deriveKey(raw, "idpulse:backup:v1");
}

function isEncryptedSecret(value) {
  return typeof value === "string" && value.startsWith(SECRET_PREFIX);
}

/** Criptografa um segredo textual. Valores vazios e já criptografados são retornados como estão. */
function encryptSecret(value) {
  const plain = value == null ? "" : String(value);
  if (!plain) return "";
  if (isEncryptedSecret(plain)) return plain;

  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", getDataKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(plain, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();

  return (
    SECRET_PREFIX +
    [iv, tag, ciphertext].map((part) => part.toString("base64")).join(":")
  );
}

/**
 * Descriptografa um segredo. Valores legados em texto puro são retornados como estão
 * (a migração converte no próximo start). Em caso de chave errada, registra o erro e
 * retorna string vazia para que a autenticação falhe de forma segura.
 */
function decryptSecret(value) {
  const raw = value == null ? "" : String(value);
  if (!raw || !isEncryptedSecret(raw)) return raw;

  const parts = raw.slice(SECRET_PREFIX.length).split(":");
  if (parts.length !== 3) {
    console.error("[Segredos] Formato de segredo criptografado inválido.");
    return "";
  }

  try {
    const [ivB64, tagB64, dataB64] = parts;
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      getDataKey(),
      Buffer.from(ivB64, "base64")
    );
    decipher.setAuthTag(Buffer.from(tagB64, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(dataB64, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch (err) {
    console.error(
      "[Segredos] Falha ao descriptografar segredo. A DATA_ENCRYPTION_KEY mudou? " +
        "Será necessário recadastrar a credencial. Detalhe:",
      err.message
    );
    return "";
  }
}

function isEncryptedBuffer(buffer) {
  return (
    Buffer.isBuffer(buffer) &&
    buffer.length >= BACKUP_MAGIC.length &&
    buffer.subarray(0, BACKUP_MAGIC.length).equals(BACKUP_MAGIC)
  );
}

/** Criptografa um Buffer (usado para o arquivo .db enviado ao Telegram). */
function encryptBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error("encryptBuffer espera um Buffer");
  }
  const iv = crypto.randomBytes(IV_LENGTH);
  const cipher = crypto.createCipheriv("aes-256-gcm", getBackupKey(), iv);
  const ciphertext = Buffer.concat([cipher.update(buffer), cipher.final()]);
  return Buffer.concat([BACKUP_MAGIC, iv, cipher.getAuthTag(), ciphertext]);
}

/**
 * Descriptografa um backup. Se o Buffer não tiver o envelope de criptografia,
 * retorna o conteúdo original (compatibilidade com backups .db antigos).
 */
function decryptBuffer(buffer) {
  if (!Buffer.isBuffer(buffer)) {
    throw new Error("decryptBuffer espera um Buffer");
  }
  if (!isEncryptedBuffer(buffer)) {
    return { data: buffer, encrypted: false };
  }

  const ivStart = BACKUP_MAGIC.length;
  const tagStart = ivStart + IV_LENGTH;
  const dataStart = tagStart + TAG_LENGTH;
  if (buffer.length <= dataStart) {
    throw new Error("Backup criptografado truncado ou inválido.");
  }

  const iv = buffer.subarray(ivStart, tagStart);
  const tag = buffer.subarray(tagStart, dataStart);
  const ciphertext = buffer.subarray(dataStart);

  try {
    const decipher = crypto.createDecipheriv("aes-256-gcm", getBackupKey(), iv);
    decipher.setAuthTag(tag);
    const data = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return { data, encrypted: true };
  } catch (err) {
    throw new Error(
      "Não foi possível descriptografar o backup. Verifique se DATA_ENCRYPTION_KEY/BACKUP_ENCRYPTION_KEY é a mesma do servidor que gerou o arquivo."
    );
  }
}

/**
 * Migra segredos legados em texto puro para o formato criptografado.
 * Idempotente: pode rodar em todo start.
 */
async function migrateSecrets(db) {
  let migratedDevices = 0;
  let migratedSettings = 0;

  try {
    const devices = await db.query("SELECT id, senha FROM devices");
    for (const row of devices.rows) {
      if (row.senha && !isEncryptedSecret(row.senha)) {
        await db.query("UPDATE devices SET senha = $1 WHERE id = $2", [
          encryptSecret(row.senha),
          row.id,
        ]);
        migratedDevices++;
      }
    }
  } catch (err) {
    console.error("[Segredos] Falha ao migrar senhas de dispositivos:", err.message);
  }

  try {
    const tokenRes = await db.query(
      "SELECT value FROM settings WHERE key = 'telegram_bot_token'"
    );
    const value = tokenRes.rows[0]?.value;
    if (value && !isEncryptedSecret(value)) {
      await db.query("UPDATE settings SET value = $1 WHERE key = 'telegram_bot_token'", [
        encryptSecret(value),
      ]);
      migratedSettings++;
    }
  } catch (err) {
    console.error("[Segredos] Falha ao migrar token do Telegram:", err.message);
  }

  if (migratedDevices > 0 || migratedSettings > 0) {
    console.log(
      `🔐 [Segredos] Migração concluída: ${migratedDevices} senha(s) de dispositivo e ${migratedSettings} token(s) criptografados.`
    );
  }
  return { migratedDevices, migratedSettings };
}

module.exports = {
  SECRET_PREFIX,
  isEncryptedSecret,
  encryptSecret,
  decryptSecret,
  isEncryptedBuffer,
  encryptBuffer,
  decryptBuffer,
  migrateSecrets,
};
