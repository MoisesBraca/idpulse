const test = require("node:test");
const assert = require("node:assert/strict");
const http = require("node:http");
const express = require("express");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-idpulse";

const db = require("../db");
const handoverRoutes = require("../routes/handovers");

const VALID_PNG_BASE64 =
  "data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2ZkAAAAASUVORK5CYII=";

function makeToken(user = { id: 7, tv: 0 }) {
  return jwt.sign(user, process.env.JWT_SECRET, { expiresIn: "1h" });
}

function createTestServer() {
  const app = express();
  app.use(express.json({ limit: "1mb" }));
  app.use("/api/handovers", handoverRoutes);
  const server = http.createServer(app);
  return new Promise((resolve) => {
    server.listen(0, "127.0.0.1", () => {
      const { port } = server.address();
      resolve({ server, baseUrl: `http://127.0.0.1:${port}` });
    });
  });
}

test("POST /api/handovers salva photo_base64 PNG válido e GET retorna", async () => {
  const origQuery = db.query;
  const rows = [];
  const auditRows = [];
  const opUser = { id: 7, username: "tecnico", name: "Técnico Campo", role: "operator", active: 1, must_change_password: 0, token_version: 0 };

  db.query = async (sql, params = []) => {
    const q = String(sql).trim();
    if (q.includes("FROM users")) return { rows: [opUser] };
    if (q.startsWith("SELECT d.name, d.type")) return { rows: [{ name: "Facial 1", type: "facial", status: "online", sip_enabled: true, sip_registered: true, condo_name: "Portal" }] };
    if (q.startsWith("INSERT INTO shift_handovers")) {
      const row = {
        id: rows.length + 1,
        user_id: params[0],
        username: params[1],
        shift_label: params[2],
        online_count: params[3],
        offline_count: params[4],
        offline_summary: params[5],
        notes: params[6],
        photo_base64: params[7],
        resolved: false,
        resolved_at: null,
        resolved_by: "",
        created_at: new Date().toISOString(),
      };
      rows.unshift(row);
      return { rows: [row] };
    }
    if (q.startsWith("INSERT INTO audit_logs")) {
      auditRows.push(params);
      return { rows: [] };
    }
    if (q.startsWith("SELECT * FROM shift_handovers")) {
      return { rows };
    }
    return { rows: [] };
  };

  const { server, baseUrl } = await createTestServer();
  try {
    const token = makeToken();
    const res = await fetch(`${baseUrl}/api/handovers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
      body: JSON.stringify({
        shift_label: "Campo",
        notes: "Troca de fonte 12V",
        photo_base64: VALID_PNG_BASE64,
      }),
    });
    assert.equal(res.status, 200);
    const created = await res.json();
    assert.equal(created.success, true);
    assert.equal(created.handover.photo_base64, VALID_PNG_BASE64);

    const listRes = await fetch(`${baseUrl}/api/handovers`, {
      headers: { Authorization: `Bearer ${token}` },
    });
    assert.equal(listRes.status, 200);
    const listed = await listRes.json();
    assert.equal(listed.handovers.length, 1);
    assert.equal(listed.handovers[0].photo_base64, VALID_PNG_BASE64);
    assert.equal(auditRows.length, 1);
  } finally {
    server.close();
    db.query = origQuery;
  }
});

test("POST /api/handovers rejeita photo_base64 inválido/forjado com 400", async () => {
  const origQuery = db.query;
  const opUser = { id: 7, username: "tecnico", name: "Técnico Campo", role: "operator", active: 1, must_change_password: 0, token_version: 0 };
  db.query = async (sql) => {
    if (String(sql).includes("FROM users")) return { rows: [opUser] };
    return { rows: [] };
  };

  const { server, baseUrl } = await createTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/handovers`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${makeToken()}` },
      body: JSON.stringify({
        shift_label: "Campo",
        notes: "Tentativa inválida",
        photo_base64: "data:image/png;base64,bm90LWEtcmVhbC1wbmctZmlsZQ==",
      }),
    });
    assert.equal(res.status, 400);
    const payload = await res.json();
    assert.match(payload.error, /Foto inválida/i);
  } finally {
    server.close();
    db.query = origQuery;
  }
});

test("PATCH /api/handovers/:id/resolve marca como resolvida e grava auditoria", async () => {
  const origQuery = db.query;
  const opUser = { id: 7, username: "tecnico", name: "Técnico Campo", role: "operator", active: 1, must_change_password: 0, token_version: 0 };
  const auditCalls = [];
  const stored = {
    id: 42,
    shift_label: "Plantão Manhã",
    notes: "Ramal 1811 oscilando",
    resolved: false,
    resolved_at: null,
    resolved_by: "",
  };

  db.query = async (sql, params = []) => {
    const q = String(sql).trim();
    if (q.includes("FROM users")) return { rows: [opUser] };
    if (q.startsWith("UPDATE shift_handovers")) {
      assert.equal(params[3], 42);
      stored.resolved = params[0];
      stored.resolved_at = params[1];
      stored.resolved_by = params[2];
      return { rows: [{ ...stored }] };
    }
    if (q.startsWith("INSERT INTO audit_logs")) {
      auditCalls.push(params);
      return { rows: [] };
    }
    return { rows: [] };
  };

  const { server, baseUrl } = await createTestServer();
  try {
    const res = await fetch(`${baseUrl}/api/handovers/42/resolve`, {
      method: "PATCH",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${makeToken()}` },
      body: JSON.stringify({ resolved: true }),
    });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.success, true);
    assert.equal(body.handover.resolved, true);
    assert.equal(body.handover.resolved_by, "Técnico Campo");
    assert.ok(body.handover.resolved_at);
    assert.equal(auditCalls.length, 1);
    assert.equal(auditCalls[0][2], "RESOLVER_PLANTAO");
  } finally {
    server.close();
    db.query = origQuery;
  }
});
