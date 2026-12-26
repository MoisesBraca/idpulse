const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const zlib = require("node:zlib");
const jwt = require("jsonwebtoken");

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt-secret-idpulse";
process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || "test-data-key-idpulse-1234567890";

const db = require("../db");
const { verifyJwtUser } = require("../middleware/auth");
const { decryptBuffer } = require("../services/secrets");
const {
  isOriginAllowed,
  safeErrorMessage,
  validateLogoBase64,
  checkAccountLockout,
  recordLoginFailure,
  clearLoginFailures,
  _resetLockoutsForTest,
  registerUserSocket,
  closeUserWebSockets,
} = require("../services/security");
const { runLocalBackup, listLocalBackups } = require("../services/localBackup");
const { buildXlsxBuffer } = require("../services/xlsxWriter");

function makeToken(payload) {
  return jwt.sign(payload, process.env.JWT_SECRET, { expiresIn: "1h" });
}

function readZipEntry(zipBuf, targetName) {
  let offset = 0;
  while (offset + 30 <= zipBuf.length) {
    const sig = zipBuf.readUInt32LE(offset);
    if (sig !== 0x04034b50) break;
    const method = zipBuf.readUInt16LE(offset + 8);
    const compSize = zipBuf.readUInt32LE(offset + 18);
    const nameLen = zipBuf.readUInt16LE(offset + 26);
    const extraLen = zipBuf.readUInt16LE(offset + 28);
    const name = zipBuf.toString("utf8", offset + 30, offset + 30 + nameLen);
    const dataStart = offset + 30 + nameLen + extraLen;
    const data = zipBuf.subarray(dataStart, dataStart + compSize);
    if (name === targetName) {
      return method === 8 ? zlib.inflateRawSync(data).toString("utf8") : data.toString("utf8");
    }
    offset = dataStart + compSize;
  }
  return null;
}

test("verifyJwtUser valida token_version, active, must_change_password e role", async () => {
  const origQuery = db.query;
  try {
    // Usuário revogado (token_version diferente)
    db.query = async () => ({
      rows: [{ id: 1, username: "op", name: "Op", role: "operator", active: 1, must_change_password: 0, token_version: 3 }],
    });
    const r1 = await verifyJwtUser(makeToken({ id: 1, tv: 2 }), "operator");
    assert.equal(r1.ok, false);
    assert.equal(r1.status, 401);

    // Usuário inativo
    db.query = async () => ({
      rows: [{ id: 1, username: "op", name: "Op", role: "operator", active: 0, must_change_password: 0, token_version: 3 }],
    });
    const r2 = await verifyJwtUser(makeToken({ id: 1, tv: 3 }), "operator");
    assert.equal(r2.ok, false);
    assert.equal(r2.status, 401);

    // must_change_password ativo
    db.query = async () => ({
      rows: [{ id: 1, username: "op", name: "Op", role: "operator", active: 1, must_change_password: 1, token_version: 3 }],
    });
    const r3 = await verifyJwtUser(makeToken({ id: 1, tv: 3 }), "operator");
    assert.equal(r3.ok, false);
    assert.equal(r3.status, 403);
    assert.equal(r3.code, "PASSWORD_CHANGE_REQUIRED");

    // Role insuficiente
    db.query = async () => ({
      rows: [{ id: 1, username: "vw", name: "Vw", role: "viewer", active: 1, must_change_password: 0, token_version: 0 }],
    });
    const r4 = await verifyJwtUser(makeToken({ id: 1, tv: 0 }), "operator");
    assert.equal(r4.ok, false);
    assert.equal(r4.status, 403);

    // OK
    const r5 = await verifyJwtUser(makeToken({ id: 1, tv: 0 }), "viewer");
    assert.equal(r5.ok, true);
    assert.equal(r5.user.username, "vw");
  } finally {
    db.query = origQuery;
  }
});

test("isOriginAllowed aceita Tailscale same-origin, localhost, mobile e CORS_ORIGIN e bloqueia malicioso", () => {
  const prevCors = process.env.CORS_ORIGIN;
  const prevMobile = process.env.ALLOW_MOBILE_ORIGINS;
  try {
    process.env.CORS_ORIGIN = "https://painel.minhaempresa.com.br";
    process.env.ALLOW_MOBILE_ORIGINS = "true";

    assert.equal(isOriginAllowed(undefined, {}), true);
    assert.equal(isOriginAllowed("http://100.64.0.10:3001", { headers: { host: "100.64.0.10:3001" } }), true);
    assert.equal(isOriginAllowed("https://servidor.tailnet.ts.net", { headers: { host: "servidor.tailnet.ts.net" } }), true);
    assert.equal(isOriginAllowed("http://localhost:5173", { headers: { host: "127.0.0.1:3001" } }), true);
    assert.equal(isOriginAllowed("capacitor://localhost", { headers: { host: "100.64.0.10:3001" } }), true);
    assert.equal(isOriginAllowed("https://painel.minhaempresa.com.br", { headers: { host: "127.0.0.1:3001" } }), true);

    assert.equal(isOriginAllowed("https://evil.example.com", { headers: { host: "100.64.0.10:3001" } }), false);
    assert.equal(isOriginAllowed("not-a-valid-url", { headers: { host: "127.0.0.1:3001" } }), false);
  } finally {
    if (prevCors === undefined) delete process.env.CORS_ORIGIN;
    else process.env.CORS_ORIGIN = prevCors;
    if (prevMobile === undefined) delete process.env.ALLOW_MOBILE_ORIGINS;
    else process.env.ALLOW_MOBILE_ORIGINS = prevMobile;
  }
});

test("anti brute-force permite 9 falhas, bloqueia na 10ª e reseta no sucesso", () => {
  _resetLockoutsForTest();
  const user = "OperadorTeste";

  for (let i = 1; i <= 9; i++) {
    const r = recordLoginFailure(user);
    assert.equal(r.locked, false);
    assert.equal(r.justLocked, false);
    assert.equal(checkAccountLockout(user).locked, false);
  }

  const r10 = recordLoginFailure(user);
  assert.equal(r10.justLocked, true);
  assert.equal(r10.locked, true);
  assert.equal(checkAccountLockout("operadorteste").locked, true);

  clearLoginFailures(user);
  assert.equal(checkAccountLockout(user).locked, false);
});

test("validateLogoBase64 valida PNG/JPEG reais e rejeita SVG, MZ falsificado e >1.5MB", () => {
  assert.equal(validateLogoBase64(""), "");

  const validPng = Buffer.concat([Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), Buffer.alloc(16)]);
  const pngDataUrl = `data:image/png;base64,${validPng.toString("base64")}`;
  assert.equal(validateLogoBase64(pngDataUrl), pngDataUrl);

  const validJpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(16)]);
  const jpegDataUrl = `data:image/jpeg;base64,${validJpeg.toString("base64")}`;
  assert.equal(validateLogoBase64(jpegDataUrl), jpegDataUrl);

  // Rejeita SVG
  const svg = `data:image/svg+xml;base64,${Buffer.from("<svg></svg>").toString("base64")}`;
  assert.throws(() => validateLogoBase64(svg), (err) => err.statusCode === 400);

  // Rejeita executável MZ disfarçado de PNG
  const fakePng = Buffer.concat([Buffer.from("MZ"), Buffer.alloc(32)]);
  assert.throws(() => validateLogoBase64(`data:image/png;base64,${fakePng.toString("base64")}`), (err) => err.statusCode === 400);

  // Rejeita > 1.5 MB
  const bigPng = Buffer.concat([
    Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
    Buffer.alloc(Math.floor(1.6 * 1024 * 1024)),
  ]);
  assert.throws(() => validateLogoBase64(`data:image/png;base64,${bigPng.toString("base64")}`), (err) => err.statusCode === 400);
});

test("safeErrorMessage oculta caminhos de disco, SQLite e stack traces", () => {
  assert.equal(safeErrorMessage(new Error("C:\\Users\\admin\\idpulse.db failed"), "Falha"), "Falha");
  assert.equal(safeErrorMessage(new Error("/home/user/app/db.sqlite ENOENT"), "Falha"), "Falha");
  assert.equal(safeErrorMessage(new Error("SQLITE_CONSTRAINT: UNIQUE failed"), "Falha"), "Falha");
  assert.equal(safeErrorMessage(new Error("Erro at Object.<anonymous> (server.js:10:5)"), "Falha"), "Falha");
  assert.equal(safeErrorMessage(new Error("Conta SIP não encontrada."), "Falha"), "Conta SIP não encontrada.");
});

test("registerUserSocket e closeUserWebSockets encerram apenas sockets do usuário alvo", () => {
  let closedA1 = 0;
  let closedA2 = 0;
  let closedB1 = 0;

  const unregA1 = registerUserSocket(101, () => { closedA1++; });
  registerUserSocket(101, () => { closedA2++; });
  registerUserSocket(202, () => { closedB1++; });

  // Unregister de um socket antes de fechar
  unregA1();
  const count = closeUserWebSockets(101);
  assert.equal(count, 1);
  assert.equal(closedA1, 0);
  assert.equal(closedA2, 1);
  assert.equal(closedB1, 0);

  closeUserWebSockets(202);
  assert.equal(closedB1, 1);
});

test("localBackup cria .db.enc recuperável e mantém no mínimo 3 arquivos na retenção", async () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "idpulse-sec-"));
  const fakeDbPath = path.join(tmpDir, "idpulse.db");
  const fakeContent = Buffer.from("SQLite format 3\0conteudo-de-teste-backup");
  fs.writeFileSync(fakeDbPath, fakeContent);

  const mockDb = { driver: "sqlite", dbPath: fakeDbPath, flush() {} };
  const backupDir = path.join(tmpDir, "backups");
  fs.mkdirSync(backupDir, { recursive: true });

  // Cria 4 backups antigos simulando >30 dias atrás
  const oldTime = new Date(Date.now() - 40 * 86400 * 1000);
  for (let i = 1; i <= 4; i++) {
    const f = path.join(backupDir, `idpulse_auto_2025-01-0${i}_00-00-00.db.enc`);
    fs.writeFileSync(f, Buffer.from("old"));
    fs.utimesSync(f, oldTime, oldTime);
  }

  try {
    const res = await runLocalBackup(mockDb, { force: true });
    assert.equal(res.created, true);
    assert.equal(res.encrypted, true);

    // Descriptografa e confirma igualdade byte a byte
    const encData = fs.readFileSync(res.path);
    const dec = decryptBuffer(encData);
    assert.equal(dec.encrypted, true);
    assert.deepEqual(dec.data, fakeContent);

    // Dos 5 arquivos (1 novo + 4 antigos), manteve os 3 mais recentes (1 novo + 2 antigos)
    const remaining = listLocalBackups(mockDb);
    assert.equal(remaining.length, 3);
    assert.equal(res.pruned, 2);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test("buildXlsxBuffer gera ZIP/OOXML válido com merge, escape XML e sem fórmulas", () => {
  const buf = buildXlsxBuffer({
    sheetName: "Relatório: <Teste>?",
    title: "ID Pulse — Relatório & <Status>",
    headers: ["Condomínio", "Ramal", "Total"],
    rows: [["Edifício Sol & Mar", "=1+1", 42]],
    colWidths: [25, 12, 10],
  });

  // Assinatura ZIP PK\x03\x04
  assert.equal(buf.readUInt32LE(0), 0x04034b50);

  const sheetXml = readZipEntry(buf, "xl/worksheets/sheet1.xml");
  assert.ok(sheetXml);
  assert.match(sheetXml, /<mergeCell ref="A1:C1"\/>/);
  assert.match(sheetXml, /ID Pulse — Relatório &amp; &lt;Status&gt;/);
  assert.match(sheetXml, /Edifício Sol &amp; Mar/);
  // Não gera tag de fórmula <f>, apenas inlineStr
  assert.match(sheetXml, /t="inlineStr"><is><t>=1\+1<\/t><\/is>/);
  assert.equal(sheetXml.includes("<f>"), false);
  // Número gravado corretamente
  assert.match(sheetXml, /t="n"><v>42<\/v>/);
});
