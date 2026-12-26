const fs = require("fs");
const path = require("path");
const { encryptBuffer, isEncryptedBuffer } = require("./secrets");

const DEFAULT_INTERVAL_HOURS = 24;
const DEFAULT_RETENTION_DAYS = 14;
const MIN_KEEP_FILES = 3;
const BACKUP_FILE_REGEX = /^idpulse_auto_.*\.db(\.enc)?$/i;

function getBackupDir(db) {
  if (!db || !db.dbPath) return null;
  return path.join(path.dirname(db.dbPath), "backups");
}

function formatBackupTimestamp(date = new Date()) {
  const pad = (n) => String(n).padStart(2, "0");
  return [
    date.getFullYear(),
    pad(date.getMonth() + 1),
    pad(date.getDate()),
  ].join("-") + "_" + [
    pad(date.getHours()),
    pad(date.getMinutes()),
    pad(date.getSeconds()),
  ].join("-");
}

function listLocalBackups(db) {
  const dir = getBackupDir(db);
  if (!dir || !fs.existsSync(dir)) return [];

  const entries = fs.readdirSync(dir, { withFileTypes: true });
  const items = [];
  for (const entry of entries) {
    if (!entry.isFile()) continue;
    if (!/\.db(\.enc)?$/i.test(entry.name)) continue;
    const fullPath = path.join(dir, entry.name);
    try {
      const stat = fs.statSync(fullPath);
      items.push({
        filename: entry.name,
        sizeKb: Math.max(1, Math.round(stat.size / 1024)),
        createdAt: stat.mtime.toISOString(),
        mtimeMs: stat.mtimeMs,
        encrypted: entry.name.toLowerCase().endsWith(".enc") || (() => {
          try {
            const fd = fs.openSync(fullPath, "r");
            const head = Buffer.alloc(16);
            fs.readSync(fd, head, 0, 16, 0);
            fs.closeSync(fd);
            return isEncryptedBuffer(head);
          } catch {
            return false;
          }
        })(),
      });
    } catch { /* ignora arquivo inacessível */ }
  }

  items.sort((a, b) => b.mtimeMs - a.mtimeMs);
  return items.map(({ mtimeMs: _mtimeMs, ...rest }) => rest);
}

function pruneOldBackups(dir, retentionDays) {
  if (!fs.existsSync(dir)) return 0;
  const files = fs
    .readdirSync(dir, { withFileTypes: true })
    .filter((e) => e.isFile() && BACKUP_FILE_REGEX.test(e.name))
    .map((e) => {
      const fullPath = path.join(dir, e.name);
      const stat = fs.statSync(fullPath);
      return { name: e.name, fullPath, mtimeMs: stat.mtimeMs };
    })
    .sort((a, b) => b.mtimeMs - a.mtimeMs);

  const cutoffMs = Date.now() - retentionDays * 24 * 60 * 60 * 1000;
  let pruned = 0;

  for (let i = MIN_KEEP_FILES; i < files.length; i++) {
    if (files[i].mtimeMs < cutoffMs) {
      try {
        fs.unlinkSync(files[i].fullPath);
        pruned++;
      } catch { /* ignora erro ao remover */ }
    }
  }
  return pruned;
}

async function runLocalBackup(db, { force = false } = {}) {
  if (!db || db.driver !== "sqlite" || !db.dbPath) {
    return { skipped: true, reason: "not_sqlite" };
  }
  if (!force && process.env.LOCAL_BACKUP_ENABLED === "false") {
    return { skipped: true, reason: "disabled" };
  }

  const intervalHours = Math.max(1, Number(process.env.LOCAL_BACKUP_INTERVAL_HOURS) || DEFAULT_INTERVAL_HOURS);
  const retentionDays = Math.max(1, Number(process.env.LOCAL_BACKUP_RETENTION_DAYS) || DEFAULT_RETENTION_DAYS);

  const dir = getBackupDir(db);
  fs.mkdirSync(dir, { recursive: true });

  if (!force) {
    const existing = listLocalBackups(db).filter((b) => BACKUP_FILE_REGEX.test(b.filename));
    if (existing.length > 0) {
      const lastMs = new Date(existing[0].createdAt).getTime();
      if (!Number.isNaN(lastMs) && Date.now() - lastMs < intervalHours * 60 * 60 * 1000) {
        return { skipped: true, reason: "recent", lastBackup: existing[0].filename };
      }
    }
  }

  if (typeof db.flush === "function") {
    db.flush();
  }
  if (!fs.existsSync(db.dbPath)) {
    return { skipped: true, reason: "db_missing" };
  }

  const plainBuf = fs.readFileSync(db.dbPath);
  const encBuf = encryptBuffer(plainBuf);

  const filename = `idpulse_auto_${formatBackupTimestamp(new Date())}.db.enc`;
  const finalPath = path.join(dir, filename);
  const tmpPath = `${finalPath}.tmp`;

  fs.writeFileSync(tmpPath, encBuf);
  fs.renameSync(tmpPath, finalPath);

  const pruned = pruneOldBackups(dir, retentionDays);
  const sizeKb = Math.max(1, Math.round(encBuf.length / 1024));

  return {
    created: true,
    filename,
    path: finalPath,
    sizeKb,
    encrypted: true,
    pruned,
  };
}

module.exports = {
  getBackupDir,
  listLocalBackups,
  runLocalBackup,
};
