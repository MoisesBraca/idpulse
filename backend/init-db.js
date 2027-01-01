const db = require("./db");
const bcrypt = require("bcryptjs");
const crypto = require("crypto");

// Senha padrão de fábrica: quem ainda usa ela é obrigado a trocar no próximo acesso
const DEFAULT_ADMIN_PASSWORD = "admin123";

// Colunas de data que, no PostgreSQL, devem ser TIMESTAMPTZ (com fuso) para exibir o horário correto
const PG_TIMESTAMP_COLUMNS = [
  ["users", "created_at"],
  ["condos", "created_at"],
  ["devices", "offline_since"],
  ["devices", "last_checked"],
  ["devices", "created_at"],
  ["events", "created_at"],
];

/**
 * Converte colunas TIMESTAMP (sem fuso) para TIMESTAMPTZ.
 * Os valores antigos foram gravados em UTC (fuso padrão do container do Postgres).
 * Idempotente: só altera colunas que ainda estão sem fuso.
 */
async function migratePgTimestamps() {
  const res = await db.query(
    `SELECT table_name, column_name FROM information_schema.columns
     WHERE table_schema = current_schema() AND data_type = 'timestamp without time zone'`
  );
  const pending = new Set(res.rows.map((r) => `${r.table_name}.${r.column_name}`));
  for (const [table, column] of PG_TIMESTAMP_COLUMNS) {
    if (!pending.has(`${table}.${column}`)) continue;
    await db.query(
      `ALTER TABLE ${table} ALTER COLUMN ${column} TYPE TIMESTAMPTZ USING ${column} AT TIME ZONE 'UTC'`
    );
    console.log(`Coluna ${table}.${column} convertida para TIMESTAMPTZ`);
  }
}

/** Marca para troca obrigatória os usuários que ainda usam a senha padrão */
async function flagDefaultPasswords() {
  const users = await db.query(
    "SELECT id, username, password FROM users WHERE active = TRUE AND (must_change_password IS NULL OR must_change_password = FALSE)"
  );
  for (const u of users.rows) {
    if (await bcrypt.compare(DEFAULT_ADMIN_PASSWORD, u.password)) {
      await db.query("UPDATE users SET must_change_password = TRUE WHERE id = $1", [u.id]);
      console.log(`Usuário "${u.username}" usa a senha padrão: troca será exigida no próximo acesso.`);
    }
  }
}

async function ensureSqliteColumns(table, columns) {
  const info = await db.query(`PRAGMA table_info(${table})`);
  const existing = new Set(info.rows.map((r) => r.name));
  for (const [col, def] of columns) {
    if (!existing.has(col)) {
      await db.query(`ALTER TABLE ${table} ADD COLUMN ${col} ${def}`);
    }
  }
}

async function initDatabase() {
  console.log(`Inicializando banco de dados (${db.driver})...`);

  await db.query(`
    CREATE TABLE IF NOT EXISTS users (
      id          SERIAL PRIMARY KEY,
      name        VARCHAR(100) NOT NULL,
      username    VARCHAR(50) UNIQUE NOT NULL,
      password    VARCHAR(255) NOT NULL,
      role        VARCHAR(10) NOT NULL DEFAULT 'viewer',
      active      BOOLEAN DEFAULT TRUE,
      must_change_password BOOLEAN DEFAULT FALSE,
      token_version INTEGER DEFAULT 0,
      created_at  TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS condos (
      id          SERIAL PRIMARY KEY,
      name        VARCHAR(100) NOT NULL,
      city        VARCHAR(100),
      partner     VARCHAR(100) DEFAULT '',
      notes       TEXT DEFAULT '',
      hybrid_enabled BOOLEAN DEFAULT FALSE,
      remote_start VARCHAR(5) DEFAULT '19:00',
      remote_end VARCHAR(5) DEFAULT '07:00',
      remote_weekends_24h BOOLEAN DEFAULT FALSE,
      voip_instructions TEXT DEFAULT '',
      voip_contacts_json TEXT DEFAULT '[]',
      created_at  TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS devices (
      id             SERIAL PRIMARY KEY,
      condo_id       INTEGER REFERENCES condos(id) ON DELETE CASCADE,
      name           VARCHAR(100) NOT NULL,
      type           VARCHAR(20) NOT NULL DEFAULT 'facial',
      ip             VARCHAR(50) NOT NULL,
      port           VARCHAR(10) DEFAULT '80',
      login          VARCHAR(50) DEFAULT 'admin',
      senha          VARCHAR(255) DEFAULT 'admin',
      sip_enabled    BOOLEAN DEFAULT FALSE,
      sip_ramal      VARCHAR(20),
      rtsp_url       VARCHAR(255) DEFAULT '',
      rtsp_popup_enabled BOOLEAN DEFAULT FALSE,
      hide_open_door BOOLEAN DEFAULT FALSE,
      status         VARCHAR(20) DEFAULT 'checking',
      latency        INTEGER DEFAULT NULL,
      sip_registered        BOOLEAN DEFAULT NULL,
      sip_status            INTEGER DEFAULT NULL,
      suppress_condo_alerts BOOLEAN DEFAULT TRUE,
      offline_since         TIMESTAMP DEFAULT NULL,
      last_checked   TIMESTAMP DEFAULT NULL,
      created_at     TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS events (
      id               SERIAL PRIMARY KEY,
      condo_id         INTEGER,
      device_id        INTEGER,
      condo_name       VARCHAR(100),
      device_name      VARCHAR(100),
      ip               VARCHAR(50),
      port             VARCHAR(10),
      event_type       VARCHAR(10) DEFAULT 'HTTP',
      status           VARCHAR(20) DEFAULT NULL,
      details          VARCHAR(255) DEFAULT NULL,
      sip_ramal        VARCHAR(20),
      duration_seconds INTEGER DEFAULT NULL,
      created_at       TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS settings (
      key   VARCHAR(100) PRIMARY KEY,
      value TEXT
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS calls (
      id               SERIAL PRIMARY KEY,
      condo_id         INTEGER,
      device_id        INTEGER,
      condo_name       VARCHAR(100),
      device_name      VARCHAR(100),
      sip_ramal        VARCHAR(20),
      started_at       TIMESTAMP DEFAULT NOW(),
      ended_at         TIMESTAMP DEFAULT NULL,
      duration_seconds INTEGER DEFAULT NULL,
      concurrent_peak  INTEGER DEFAULT 1
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS audit_logs (
      id         SERIAL PRIMARY KEY,
      user_id    INTEGER,
      username   VARCHAR(50),
      action     VARCHAR(50) NOT NULL,
      target     VARCHAR(150),
      details    VARCHAR(255),
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS agents (
      id            SERIAL PRIMARY KEY,
      name          VARCHAR(100) NOT NULL,
      operator_name VARCHAR(100) DEFAULT '',
      ramal         VARCHAR(20) DEFAULT '',
      ip            VARCHAR(50) NOT NULL,
      port          VARCHAR(10) DEFAULT '80',
      phone_status  VARCHAR(20) DEFAULT 'checking',
      latency       INTEGER DEFAULT NULL,
      agent_state   VARCHAR(20) DEFAULT 'available',
      last_checked  TIMESTAMP DEFAULT NULL,
      created_at    TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS partners (
      id         SERIAL PRIMARY KEY,
      name       VARCHAR(100) UNIQUE NOT NULL,
      whatsapp   VARCHAR(30) DEFAULT '',
      notes      TEXT DEFAULT '',
      created_at TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS shift_handovers (
      id              SERIAL PRIMARY KEY,
      user_id         INTEGER,
      username        VARCHAR(50) NOT NULL,
      shift_label     VARCHAR(60) DEFAULT '',
      online_count    INTEGER DEFAULT 0,
      offline_count   INTEGER DEFAULT 0,
      offline_summary TEXT DEFAULT '',
      notes           TEXT DEFAULT '',
      photo_base64    TEXT DEFAULT '',
      resolved        BOOLEAN DEFAULT FALSE,
      resolved_at     TIMESTAMP DEFAULT NULL,
      resolved_by     VARCHAR(50) DEFAULT '',
      created_at      TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS digifort_dvr_partners (
      dvr_key       VARCHAR(150) PRIMARY KEY,
      dvr_name      VARCHAR(150) NOT NULL,
      dvr_ip        VARCHAR(50) DEFAULT '',
      portaria_type VARCHAR(10) DEFAULT '',
      partner       VARCHAR(100) DEFAULT '',
      condo_id      INTEGER DEFAULT NULL,
      ignored       BOOLEAN DEFAULT FALSE,
      updated_at    TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS voip_accounts (
      id           SERIAL PRIMARY KEY,
      label        VARCHAR(100) NOT NULL,
      partner      VARCHAR(100) DEFAULT '',
      server       VARCHAR(150) NOT NULL,
      port         INTEGER DEFAULT 5060,
      transport    VARCHAR(10) DEFAULT 'UDP',
      username     VARCHAR(100) NOT NULL,
      auth_user    VARCHAR(100) DEFAULT '',
      password     TEXT NOT NULL,
      display_name VARCHAR(100) DEFAULT '',
      color        VARCHAR(20) DEFAULT '#10b981',
      enabled      BOOLEAN DEFAULT TRUE,
      created_at   TIMESTAMP DEFAULT NOW()
    );
  `);

  await db.query(`
    CREATE TABLE IF NOT EXISTS voip_call_logs (
      id               SERIAL PRIMARY KEY,
      account_id       INTEGER DEFAULT NULL,
      account_label    VARCHAR(120) DEFAULT '',
      direction        VARCHAR(15) NOT NULL DEFAULT 'inbound',
      caller_id        VARCHAR(100) DEFAULT '',
      caller_name      VARCHAR(150) DEFAULT '',
      condo_name       VARCHAR(150) DEFAULT '',
      device_name      VARCHAR(150) DEFAULT '',
      partner          VARCHAR(100) DEFAULT '',
      operator_name    VARCHAR(100) DEFAULT '',
      wait_seconds     INTEGER DEFAULT 0,
      duration_seconds INTEGER DEFAULT 0,
      status           VARCHAR(25) DEFAULT 'answered',
      note             TEXT DEFAULT '',
      disposition      VARCHAR(40) DEFAULT '',
      via_ai           BOOLEAN DEFAULT FALSE,
      sla_met          BOOLEAN DEFAULT TRUE,
      rtp_jitter_ms    INTEGER DEFAULT 0,
      rtp_loss_pct     REAL DEFAULT 0,
      started_at       TIMESTAMP DEFAULT NOW(),
      ended_at         TIMESTAMP DEFAULT NOW()
    );
  `);

  try {
    console.log("Verificando atualizações de esquema (migrations)...");
    if (db.driver === "sqlite") {
      await ensureSqliteColumns("users", [
        ["must_change_password", "BOOLEAN DEFAULT 0"],
        ["token_version", "INTEGER DEFAULT 0"],
      ]);
      await ensureSqliteColumns("condos", [
        ["partner", "VARCHAR(100) DEFAULT ''"],
        ["notes", "TEXT DEFAULT ''"],
        ["hybrid_enabled", "BOOLEAN DEFAULT 0"],
        ["remote_start", "VARCHAR(5) DEFAULT '19:00'"],
        ["remote_end", "VARCHAR(5) DEFAULT '07:00'"],
        ["remote_weekends_24h", "BOOLEAN DEFAULT 0"],
        ["voip_instructions", "TEXT DEFAULT ''"],
        ["voip_contacts_json", "TEXT DEFAULT '[]'"],
      ]);
      await ensureSqliteColumns("devices", [
        ["sip_enabled", "BOOLEAN DEFAULT 0"],
        ["sip_ramal", "VARCHAR(20)"],
        ["sip_registered", "BOOLEAN DEFAULT NULL"],
        ["sip_status", "INTEGER DEFAULT NULL"],
        ["suppress_condo_alerts", "BOOLEAN DEFAULT 1"],
        ["offline_since", "DATETIME DEFAULT NULL"],
        ["rtsp_url", "VARCHAR(255) DEFAULT ''"],
        ["rtsp_popup_enabled", "BOOLEAN DEFAULT 0"],
        ["hide_open_door", "BOOLEAN DEFAULT 0"],
      ]);
      await ensureSqliteColumns("events", [
        ["event_type", "VARCHAR(10) DEFAULT 'HTTP'"],
        ["status", "VARCHAR(20) DEFAULT NULL"],
        ["details", "VARCHAR(255) DEFAULT NULL"],
        ["sip_ramal", "VARCHAR(20)"],
        ["duration_seconds", "INTEGER DEFAULT NULL"],
      ]);
      await ensureSqliteColumns("digifort_dvr_partners", [
        ["condo_id", "INTEGER DEFAULT NULL"],
      ]);
      await ensureSqliteColumns("voip_call_logs", [
        ["disposition", "VARCHAR(40) DEFAULT ''"],
        ["via_ai", "BOOLEAN DEFAULT 0"],
        ["sla_met", "BOOLEAN DEFAULT 1"],
        ["rtp_jitter_ms", "INTEGER DEFAULT 0"],
        ["rtp_loss_pct", "REAL DEFAULT 0"],
      ]);
      await ensureSqliteColumns("shift_handovers", [
        ["photo_base64", "TEXT DEFAULT ''"],
        ["resolved", "BOOLEAN DEFAULT 0"],
        ["resolved_at", "DATETIME DEFAULT NULL"],
        ["resolved_by", "VARCHAR(50) DEFAULT ''"],
      ]);
    } else {
      await db.query(`
        ALTER TABLE users
        ADD COLUMN IF NOT EXISTS must_change_password BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS token_version INTEGER DEFAULT 0;
      `);
      await db.query(`
        ALTER TABLE condos
        ADD COLUMN IF NOT EXISTS partner VARCHAR(100) DEFAULT '',
        ADD COLUMN IF NOT EXISTS notes TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS hybrid_enabled BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS remote_start VARCHAR(5) DEFAULT '19:00',
        ADD COLUMN IF NOT EXISTS remote_end VARCHAR(5) DEFAULT '07:00',
        ADD COLUMN IF NOT EXISTS remote_weekends_24h BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS voip_instructions TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS voip_contacts_json TEXT DEFAULT '[]';
      `);
      await db.query(`
        ALTER TABLE devices
        ADD COLUMN IF NOT EXISTS sip_enabled BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS sip_ramal VARCHAR(20),
        ADD COLUMN IF NOT EXISTS sip_registered BOOLEAN DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS sip_status INTEGER DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS suppress_condo_alerts BOOLEAN DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS offline_since TIMESTAMP DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS rtsp_url VARCHAR(255) DEFAULT '',
        ADD COLUMN IF NOT EXISTS rtsp_popup_enabled BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS hide_open_door BOOLEAN DEFAULT FALSE;
      `);
      await db.query(`
        ALTER TABLE events
        ADD COLUMN IF NOT EXISTS event_type VARCHAR(10) DEFAULT 'HTTP',
        ADD COLUMN IF NOT EXISTS status VARCHAR(20) DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS details VARCHAR(255) DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS sip_ramal VARCHAR(20),
        ADD COLUMN IF NOT EXISTS duration_seconds INTEGER DEFAULT NULL;
      `);
      await db.query(`
        ALTER TABLE digifort_dvr_partners
        ADD COLUMN IF NOT EXISTS condo_id INTEGER DEFAULT NULL;
      `);
      await db.query(`
        ALTER TABLE voip_call_logs
        ADD COLUMN IF NOT EXISTS disposition VARCHAR(40) DEFAULT '',
        ADD COLUMN IF NOT EXISTS via_ai BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS sla_met BOOLEAN DEFAULT TRUE,
        ADD COLUMN IF NOT EXISTS rtp_jitter_ms INTEGER DEFAULT 0,
        ADD COLUMN IF NOT EXISTS rtp_loss_pct REAL DEFAULT 0;
      `);
      await db.query(`
        ALTER TABLE shift_handovers
        ADD COLUMN IF NOT EXISTS photo_base64 TEXT DEFAULT '',
        ADD COLUMN IF NOT EXISTS resolved BOOLEAN DEFAULT FALSE,
        ADD COLUMN IF NOT EXISTS resolved_at TIMESTAMP DEFAULT NULL,
        ADD COLUMN IF NOT EXISTS resolved_by VARCHAR(50) DEFAULT '';
      `);
    }
  } catch (migErr) {
    console.log("Aviso ao atualizar esquema:", migErr.message);
  }

  if (db.driver === "pg") {
    try {
      await migratePgTimestamps();
    } catch (tzErr) {
      console.error("Aviso ao converter colunas de data:", tzErr.message);
    }
  }

  const existing = await db.query("SELECT id FROM users WHERE role = $1", ["admin"]);
  if (existing.rows.length === 0) {
    const adminUsername = process.env.ADMIN_USERNAME || "admin";
    let adminPassword = process.env.ADMIN_PASSWORD;
    let mustChange = false;

    if (!adminPassword) {
      adminPassword = crypto.randomBytes(4).toString("hex").toUpperCase();
      mustChange = true;
      console.log(`\nSenha de admin gerada: ${adminPassword}`);
      console.log("Defina ADMIN_PASSWORD no ambiente para usar uma senha personalizada.\n");
    } else if (adminPassword === DEFAULT_ADMIN_PASSWORD) {
      mustChange = true;
    }

    const hash = await bcrypt.hash(adminPassword, 10);
    await db.query(
      "INSERT INTO users (name, username, password, role, must_change_password) VALUES ($1, $2, $3, $4, $5)",
      ["Administrador", adminUsername, hash, "admin", mustChange]
    );
    console.log(`Admin criado: ${adminUsername}`);
  }

  try {
    await flagDefaultPasswords();
  } catch (flagErr) {
    console.error("Aviso ao verificar senhas padrão:", flagErr.message);
  }

  try {
    await db.query("CREATE INDEX IF NOT EXISTS idx_events_created_at ON events(created_at DESC)");
    await db.query("CREATE INDEX IF NOT EXISTS idx_devices_condo_id ON devices(condo_id)");
    await db.query("CREATE INDEX IF NOT EXISTS idx_calls_started_at ON calls(started_at DESC)");
    await db.query("CREATE INDEX IF NOT EXISTS idx_audit_created_at ON audit_logs(created_at DESC)");
  await db.query("CREATE INDEX IF NOT EXISTS idx_voip_logs_ended_at ON voip_call_logs(ended_at DESC)");
  } catch (idxErr) {
    console.error("Falha ao criar índices:", idxErr.message);
  }

  console.log("Banco de dados inicializado!");
}

if (require.main === module) {
  initDatabase()
    .then(() => process.exit(0))
    .catch((err) => { console.error("Erro:", err.message); process.exit(1); });
}

module.exports = initDatabase;
