const test = require("node:test");
const assert = require("node:assert/strict");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-idpulse";

const db = require("../db");
const { authRequired } = require("../middleware/auth");

function mockRes() {
  return {
    statusCode: 200,
    body: null,
    status(code) { this.statusCode = code; return this; },
    json(payload) { this.body = payload; return this; },
  };
}

function makeToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" });
}

test("rejeita 401 quando o header Authorization está ausente", async () => {
  const mw = authRequired("viewer");
  const req = { headers: {} };
  const res = mockRes();
  let called = false;
  await mw(req, res, () => { called = true; });
  assert.equal(called, false);
  assert.equal(res.statusCode, 401);
});

test("rejeita 401 quando token_version do usuário mudou (sessão invalidada)", async () => {
  const origQuery = db.query;
  db.query = async () => ({
    rows: [{ id: 1, username: "admin", name: "Admin", role: "admin", active: 1, must_change_password: 0, token_version: 2 }],
  });
  try {
    const mw = authRequired("viewer");
    const req = { headers: { authorization: `Bearer ${makeToken({ id: 1, tv: 1 })}` } };
    const res = mockRes();
    let called = false;
    await mw(req, res, () => { called = true; });
    assert.equal(called, false);
    assert.equal(res.statusCode, 401);
  } finally {
    db.query = origQuery;
  }
});

test("bloqueia 403 quando must_change_password está ativo, exceto com allowPasswordChange", async () => {
  const origQuery = db.query;
  db.query = async () => ({
    rows: [{ id: 2, username: "op", name: "Op", role: "operator", active: 1, must_change_password: 1, token_version: 0 }],
  });
  try {
    const token = makeToken({ id: 2, tv: 0 });
    const res1 = mockRes();
    let called1 = false;
    await authRequired("viewer")({ headers: { authorization: `Bearer ${token}` } }, res1, () => { called1 = true; });
    assert.equal(called1, false);
    assert.equal(res1.statusCode, 403);
    assert.equal(res1.body.code, "PASSWORD_CHANGE_REQUIRED");

    const res2 = mockRes();
    let called2 = false;
    await authRequired("viewer", { allowPasswordChange: true })({ headers: { authorization: `Bearer ${token}` } }, res2, () => { called2 = true; });
    assert.equal(called2, true);
  } finally {
    db.query = origQuery;
  }
});

test("respeita hierarquia viewer < operator < admin", async () => {
  const origQuery = db.query;
  const run = async (role, minRole) => {
    db.query = async () => ({
      rows: [{ id: 10, username: role, name: role, role, active: 1, must_change_password: 0, token_version: 0 }],
    });
    const res = mockRes();
    let nextCalled = false;
    await authRequired(minRole)({ headers: { authorization: `Bearer ${makeToken({ id: 10, tv: 0 })}` } }, res, () => { nextCalled = true; });
    return { nextCalled, statusCode: res.statusCode };
  };

  try {
    assert.equal((await run("viewer", "operator")).statusCode, 403);
    assert.equal((await run("operator", "operator")).nextCalled, true);
    assert.equal((await run("operator", "admin")).statusCode, 403);
    assert.equal((await run("admin", "admin")).nextCalled, true);
  } finally {
    db.query = origQuery;
  }
});
