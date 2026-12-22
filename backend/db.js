const path = require("path");
const fs = require("fs");
require("dotenv").config({ path: path.resolve(__dirname, ".env") });

const driver = (process.env.DB_DRIVER || "pg-mem").toLowerCase();

const BOOLEAN_COLUMNS = new Set(["active", "sip_enabled", "sip_registered", "suppress_condo_alerts", "must_change_password", "in_call", "ignored"]);
const TIMESTAMP_COLUMNS = new Set(["created_at", "last_checked", "offline_since", "started_at", "ended_at", "updated_at"]);

// SQLite grava CURRENT_TIMESTAMP / datetime('now') em UTC sem indicar fuso ("2026-12-05 23:00:00").
// O navegador interpretaria isso como horário local (+3h de erro), então convertemos para ISO com "Z".
const SQLITE_UTC_REGEX = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}(\.\d+)?$/;

function normalizeRow(row) {
  if (!row || typeof row !== "object") return row;
  const out = {};
  for (const [k, v] of Object.entries(row)) {
    if (BOOLEAN_COLUMNS.has(k) && (v === 0 || v === 1)) {
      out[k] = v === 1;
    } else if (TIMESTAMP_COLUMNS.has(k) && typeof v === "string" && SQLITE_UTC_REGEX.test(v)) {
      out[k] = v.replace(" ", "T") + "Z";
    } else {
      out[k] = v;
    }
  }
  return out;
}

/** Converte Date para o mesmo formato UTC usado pelo SQLite, para comparações (ex.: expurgo de logs) */
function toSqliteUtc(date) {
  return date.toISOString().replace("T", " ").slice(0, 19);
}

const PERSIST_DELAY_MS = 3000;

function createSqliteAdapter() {
  const initSqlJs = require("sql.js");
  const dbPath = process.env.SQLITE_PATH || path.resolve(__dirname, "idpulse.db");
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });

  let sqlDb = null;
  let initPromise = null;

  async function ensureDb() {
    if (sqlDb) return sqlDb;
    if (!initPromise) {
      initPromise = (async () => {
        const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
        const SQL = await initSqlJs({
          locateFile: () => wasmPath,
        });
        if (fs.existsSync(dbPath)) {
          backupBeforeUpgrade();
          const buffer = fs.readFileSync(dbPath);
          sqlDb = new SQL.Database(buffer);
        } else {
          sqlDb = new SQL.Database();
        }
        sqlDb.run("PRAGMA foreign_keys = ON;");
        return sqlDb;
      })();
    }
    return initPromise;
  }

  /**
   * Cópia de segurança do banco uma vez por versão do aplicativo, antes de qualquer migração.
   * Ex.: idpulse.db.backup-antes-2.2.0
   */
  function backupBeforeUpgrade() {
    let version = process.env.APP_VERSION;
    if (!version) {
      try {
        version = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../package.json"), "utf-8")).version;
      } catch {
        version = null;
      }
    }
    if (!version) return;
    const backupPath = `${dbPath}.backup-antes-${version}`;
    try {
      if (!fs.existsSync(backupPath)) {
        fs.copyFileSync(dbPath, backupPath);
        console.log(`Backup do banco criado: ${backupPath}`);
      }
    } catch (err) {
      console.error("Falha ao criar backup do banco:", err.message);
    }
  }

  let persistTimer = null;

  function persist() {
    if (persistTimer) {
      clearTimeout(persistTimer);
      persistTimer = null;
    }
    if (!sqlDb) return;
    const data = Buffer.from(sqlDb.export());
    const tmpPath = `${dbPath}.tmp`;
    fs.writeFileSync(tmpPath, data);
    fs.renameSync(tmpPath, dbPath);
  }

  /** Agrupa as gravações: no máximo 1 gravação do arquivo a cada PERSIST_DELAY_MS */
  function schedulePersist() {
    if (persistTimer) return;
    persistTimer = setTimeout(() => {
      persistTimer = null;
      try {
        persist();
      } catch (err) {
        console.error("Falha ao gravar banco SQLite:", err.message);
      }
    }, PERSIST_DELAY_MS);
  }

  function translateSql(text) {
    let sql = text.trim();
    if (/^SELECT\s+NOW\(\)\s*;?$/i.test(sql)) {
      return { specialNow: true };
    }
    sql = sql
      .replace(/\bSERIAL\s+PRIMARY\s+KEY\b/gi, "INTEGER PRIMARY KEY AUTOINCREMENT")
      .replace(/\bTIMESTAMP\s+DEFAULT\s+NOW\(\)/gi, "DATETIME DEFAULT CURRENT_TIMESTAMP")
      .replace(/\bNOW\(\)/gi, "datetime('now')")
      .replace(/\$(\d+)/g, "?$1");
    return { sql };
  }

  function normalizeParams(params) {
    if (!params || params.length === 0) return [];
    return params.map((p) => {
      if (p === undefined) return null;
      if (typeof p === "boolean") return p ? 1 : 0;
      if (p instanceof Date) return toSqliteUtc(p);
      return p;
    });
  }

  return {
    driver: "sqlite",
    dbPath,
    async query(text, params = []) {
      const db = await ensureDb();
      const translated = translateSql(text);
      if (translated.specialNow) {
        return { rows: [{ now: new Date() }], rowCount: 1 };
      }

      const sql = translated.sql;
      const bound = normalizeParams(params);
      const isWrite = /^\s*(INSERT|UPDATE|DELETE|CREATE|ALTER|DROP|REPLACE)/i.test(sql);

      try {
        const stmt = db.prepare(sql);
        stmt.bind(bound);
        const rows = [];
        while (stmt.step()) {
          rows.push(normalizeRow(stmt.getAsObject()));
        }
        stmt.free();

        const rowCount = isWrite ? db.getRowsModified() : rows.length;
        if (isWrite) {
          schedulePersist();
        }
        return { rows, rowCount };
      } catch (err) {
        if (err.message && err.message.includes("UNIQUE constraint failed")) {
          err.code = "23505";
        }
        throw err;
      }
    },
    flush() {
      if (sqlDb) persist();
    },
    async reloadFromDisk() {
      if (persistTimer) {
        clearTimeout(persistTimer);
        persistTimer = null;
      }
      if (sqlDb) {
        sqlDb.close();
        sqlDb = null;
      }
      initPromise = null;
      await ensureDb();
    },
    async close() {
      if (sqlDb) {
        persist();
        sqlDb.close();
        sqlDb = null;
        initPromise = null;
      }
    },
  };
}

let adapter;

if (driver === "sqlite") {
  adapter = createSqliteAdapter();
} else if (driver === "pg" || driver === "postgres") {
  const { Pool } = require("pg");
  const pool = new Pool({
    host: process.env.DB_HOST || "localhost",
    port: parseInt(process.env.DB_PORT) || 5432,
    database: process.env.DB_NAME || "controlid",
    user: process.env.DB_USER || "controlid",
    password: process.env.DB_PASS,
  });

  pool.on("error", (err) => {
    console.error("Erro inesperado no pool PostgreSQL:", err.message);
  });

  adapter = {
    driver: "pg",
    query: (text, params) => pool.query(text, params),
    pool,
    close: () => pool.end(),
  };
} else {
  const { newDb } = require("pg-mem");
  const memDb = newDb();
  memDb.public.registerFunction("NOW", () => new Date());
  const pg = memDb.adapters.createPg();
  const pool = new pg.Pool();

  adapter = {
    driver: "pg-mem",
    query: (text, params) => pool.query(text, params),
    pool,
    close: async () => {},
  };
}

module.exports = adapter;
