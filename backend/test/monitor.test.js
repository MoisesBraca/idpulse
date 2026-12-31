const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("dgram");
const http = require("http");

const {
  testDeviceVoip,
  checkDevice,
  openDeviceDoor,
  clearDeviceSession,
  resetDeviceFailureCounters,
  closeVoipSocket,
} = require("../services/monitor");
const { getAppSettings, saveAppSettings } = require("../services/appSettings");

function createMockUdpSipServer(handler) {
  return new Promise((resolve) => {
    const server = dgram.createSocket("udp4");
    server.on("message", (msg, rinfo) => handler(server, msg, rinfo));
    server.bind(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

function buildSip200(requestText) {
  const via = requestText.match(/^Via:.*$/m)?.[0] || "";
  const from = requestText.match(/^From:.*$/m)?.[0] || "";
  const to = requestText.match(/^To:.*$/m)?.[0] || "";
  const callId = requestText.match(/^Call-ID:.*$/m)?.[0] || "";
  const cseq = requestText.match(/^CSeq:.*$/m)?.[0] || "";
  return Buffer.from(
    [
      "SIP/2.0 200 OK",
      via,
      from,
      to,
      callId,
      cseq,
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n"),
    "utf8"
  );
}

function createFakeMonitorDb(initialDevice) {
  const device = { ...initialDevice };
  const events = [];
  const updates = [];

  return {
    device,
    events,
    updates,
    async query(sql, params = []) {
      if (sql.includes("SELECT name FROM condos")) {
        return { rows: [{ name: "Condomínio Teste" }] };
      }
      if (sql.includes("SELECT key, value FROM settings")) {
        return { rows: [] };
      }
      if (sql.includes("INSERT INTO events")) {
        events.push({
          condo_id: params[0],
          condo_name: params[1],
          device_id: params[2],
          device_name: params[3],
          ip: params[4],
          port: params[5],
          event_type: params[6],
          status: params[7],
          details: params[8],
          sip_ramal: params[9],
          duration_seconds: params[10],
        });
        return { rows: [] };
      }
      if (sql.includes("SELECT COUNT(*) AS cnt FROM events")) {
        return { rows: [{ cnt: events.length }] };
      }
      if (sql.includes("UPDATE devices SET last_checked = NOW()")) {
        updates.push({ type: "touch" });
        device.last_checked = new Date().toISOString();
        return { rows: [{ ...device }] };
      }
      if (sql.includes("UPDATE devices") && sql.includes("SET status = $1")) {
        updates.push({ type: "full", status: params[0], latency: params[1] });
        device.status = params[0];
        device.latency = params[1];
        device.sip_registered = params[2];
        device.sip_status = params[3];
        device.offline_since = params[4];
        device.last_checked = new Date().toISOString();
        return { rows: [{ ...device }] };
      }
      return { rows: [] };
    },
  };
}

function createFakeSettingsDb() {
  const store = new Map();
  return {
    store,
    async query(sql, params = []) {
      if (sql.startsWith("SELECT key, value FROM settings")) {
        const rows = [];
        for (const k of params) {
          if (store.has(k)) rows.push({ key: k, value: store.get(k) });
        }
        return { rows };
      }
      if (sql.startsWith("SELECT key FROM settings WHERE key = $1")) {
        return { rows: store.has(params[0]) ? [{ key: params[0] }] : [] };
      }
      if (sql.startsWith("UPDATE settings SET value = $1 WHERE key = $2")) {
        store.set(params[1], params[0]);
        return { rows: [] };
      }
      if (sql.startsWith("INSERT INTO settings (key, value) VALUES ($1, $2)")) {
        store.set(params[0], params[1]);
        return { rows: [] };
      }
      return { rows: [] };
    },
  };
}

test.after(() => {
  closeVoipSocket();
  resetDeviceFailureCounters();
});

test("testDeviceVoip retransmite UDP após perda do 1º pacote e reutiliza a mesma porta de origem", async () => {
  const seen = [];
  const { server, port } = await createMockUdpSipServer((sock, msg, rinfo) => {
    const text = msg.toString("utf8");
    seen.push({ text, srcPort: rinfo.port });
    // Descarta o 1º pacote para simular perda transitória / NAT MikroTik
    if (seen.length === 1) return;
    sock.send(buildSip200(text), rinfo.port, rinfo.address);
  });

  try {
    const res1 = await testDeviceVoip(
      { ip: "127.0.0.1", port: String(port) },
      { timeoutMs: 1200, retryDelaysMs: [120, 400], skipTcpFallback: true }
    );
    assert.equal(res1.online, true);
    assert.equal(typeof res1.latency, "number");
    assert.ok(seen.length >= 2, "Deveria ter retransmitido o SIP OPTIONS");
    assert.match(seen[0].text, /^OPTIONS sip:127\.0\.0\.1:\d+ SIP\/2\.0/m);
    assert.match(seen[0].text, /Via: SIP\/2\.0\/UDP [^:]+:\d+;branch=z9hG4bK.*;rport/m);
    assert.match(seen[0].text, /Call-ID: .+@idpulse/m);
    assert.match(seen[0].text, /Contact: <sip:monitor@[^:]+:\d+>/m);

    // Mesma porta de origem na retransmissão e mesmo Call-ID
    assert.equal(seen[0].srcPort, seen[1].srcPort);
    const callId1 = seen[0].text.match(/^Call-ID:\s*(.+)$/m)?.[1];
    const callId2 = seen[1].text.match(/^Call-ID:\s*(.+)$/m)?.[1];
    assert.equal(callId1, callId2);

    // 2ª sonda consecutiva reutiliza o mesmo socket/porta UDP
    const res2 = await testDeviceVoip(
      { ip: "127.0.0.1", port: String(port) },
      { timeoutMs: 1200, retryDelaysMs: [120, 400], skipTcpFallback: true }
    );
    assert.equal(res2.online, true);
    assert.equal(seen[seen.length - 1].srcPort, seen[0].srcPort);
  } finally {
    server.close();
  }
});

test("checkDevice aplica histerese multi-ciclo para VoIP e zera contador ao recuperar", async () => {
  const { server, port } = await createMockUdpSipServer((sock, msg, rinfo) => {
    sock.send(buildSip200(msg.toString("utf8")), rinfo.port, rinfo.address);
  });

  try {
    resetDeviceFailureCounters(901);
    const fakeDb = createFakeMonitorDb({
      id: 901,
      condo_id: 1,
      condo_name: "Condomínio Teste",
      name: "PABX Principal",
      type: "voip",
      ip: "",
      port: String(port),
      sip_enabled: false,
      status: "online",
      latency: 18,
      sip_registered: null,
      sip_status: null,
      offline_since: null,
    });

    const opts = { voipFailureThreshold: 3, deviceFailureThreshold: 2, retryDelayMs: 0 };

    // 1ª falha: mantém online, sem evento
    const r1 = await checkDevice(fakeDb, { ...fakeDb.device }, opts);
    assert.equal(r1.status, "online");
    assert.equal(r1.latency, 18);
    assert.equal(fakeDb.events.length, 0);

    // 2ª falha: ainda mantém online, sem evento
    const r2 = await checkDevice(fakeDb, { ...fakeDb.device }, opts);
    assert.equal(r2.status, "online");
    assert.equal(r2.latency, 18);
    assert.equal(fakeDb.events.length, 0);

    // Recupera no meio: deve zerar o contador
    const rOk = await checkDevice(fakeDb, { ...fakeDb.device, ip: "127.0.0.1" }, opts);
    assert.equal(rOk.status, "online");
    assert.equal(fakeDb.events.length, 0);

    // Mais 2 falhas após recuperar: NÃO deve disparar (contador reiniciou)
    await checkDevice(fakeDb, { ...fakeDb.device, ip: "" }, opts);
    const rAfterReset2 = await checkDevice(fakeDb, { ...fakeDb.device, ip: "" }, opts);
    assert.equal(rAfterReset2.status, "online");
    assert.equal(fakeDb.events.length, 0);

    // 3ª falha consecutiva: confirma OFFLINE e gera exatamente 1 evento VOIP OFF
    const r3 = await checkDevice(fakeDb, { ...fakeDb.device, ip: "" }, opts);
    assert.equal(r3.status, "offline");
    assert.equal(fakeDb.events.length, 1);
    assert.equal(fakeDb.events[0].event_type, "VOIP");
    assert.equal(fakeDb.events[0].status, "VOIP OFF");

    // Teste manual deve reportar offline imediatamente na 1ª tentativa
    resetDeviceFailureCounters(902);
    const manualDb = createFakeMonitorDb({
      id: 902,
      condo_id: 1,
      condo_name: "Condomínio Teste",
      name: "PABX Manual",
      type: "voip",
      ip: "",
      port: String(port),
      sip_enabled: false,
      status: "online",
      latency: 15,
      sip_registered: null,
      sip_status: null,
      offline_since: null,
    });
    const rManual = await checkDevice(manualDb, { ...manualDb.device }, { manual: true, voipFailureThreshold: 3, retryDelayMs: 0 });
    assert.equal(rManual.status, "offline");
    assert.equal(manualDb.events.length, 1);
    assert.equal(manualDb.events[0].status, "VOIP OFF");
  } finally {
    server.close();
  }
});

test("appSettings aplica defaults e limites 1..10 para voipFailureThreshold e deviceFailureThreshold", async () => {
  const fakeDb = createFakeSettingsDb();

  const defaults = await getAppSettings(fakeDb);
  assert.equal(defaults.voipFailureThreshold, 3);
  assert.equal(defaults.deviceFailureThreshold, 2);

  const clampedHigh = await saveAppSettings(fakeDb, {
    voipFailureThreshold: 99,
    deviceFailureThreshold: 20,
  });
  assert.equal(clampedHigh.voipFailureThreshold, 10);
  assert.equal(clampedHigh.deviceFailureThreshold, 10);

  const valid = await saveAppSettings(fakeDb, {
    voipFailureThreshold: 4,
    deviceFailureThreshold: 3,
  });
  assert.equal(valid.voipFailureThreshold, 4);
  assert.equal(valid.deviceFailureThreshold, 3);

  const clampedLow = await saveAppSettings(fakeDb, {
    voipFailureThreshold: -5,
    deviceFailureThreshold: -1,
  });
  // parseInt(-5) é truthy em JS, clamp aplica mínimo 1
  assert.equal(clampedLow.voipFailureThreshold, 1);
  assert.equal(clampedLow.deviceFailureThreshold, 1);
});

function createMockControlIdServer(handler) {
  return new Promise((resolve) => {
    const server = http.createServer((req, res) => {
      const chunks = [];
      req.on("data", (c) => chunks.push(c));
      req.on("end", () => {
        const raw = Buffer.concat(chunks).toString("utf8");
        let body = {};
        try { body = raw ? JSON.parse(raw) : {}; } catch { /* ignore */ }
        handler(req, res, body);
      });
    });
    server.listen(0, "127.0.0.1", () => {
      resolve({ server, port: server.address().port });
    });
  });
}

test("openDeviceDoor usa doors_state.fcgi preservando ID 64-bit e faz cache", async () => {
  const calls = [];
  const { server, port } = await createMockControlIdServer((req, res, body) => {
    calls.push({ url: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/login.fcgi")) {
      res.end(JSON.stringify({ session: "sess-secbox-1" }));
      return;
    }
    if (req.url.startsWith("/doors_state.fcgi")) {
      // Raw JSON para preservar todos os dígitos do ID 64-bit sem arredondamento do JS
      res.end('{"sec_boxes":[{"id":122641794705017745,"open":false},{"id":65793,"open":false}]}');
      return;
    }
    if (req.url.startsWith("/execute_actions.fcgi")) {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  try {
    clearDeviceSession(950);
    const dev = { id: 950, ip: "127.0.0.1", port: String(port), login: "admin", senha: "123" };

    const r1 = await openDeviceDoor(dev, 1);
    assert.equal(r1.success, true);
    assert.equal(r1.method, "sec_box");
    assert.equal(r1.targetId, "122641794705017745");
    assert.equal(r1.targetName, "SecBox #122641794705017745");
    const exec1 = calls.find((c) => c.url.startsWith("/execute_actions.fcgi"));
    assert.deepEqual(exec1.body, { actions: [{ action: "sec_box", parameters: "id=122641794705017745, reason=3" }] });

    // 2ª chamada usa cache de doors_state.fcgi (não chama de novo) e door=2 aciona 65793
    const stateCountBefore = calls.filter((c) => c.url.startsWith("/doors_state.fcgi")).length;
    const r2 = await openDeviceDoor(dev, 2);
    const stateCountAfter = calls.filter((c) => c.url.startsWith("/doors_state.fcgi")).length;
    assert.equal(stateCountAfter, stateCountBefore);
    assert.equal(r2.success, true);
    assert.equal(r2.method, "sec_box");
    assert.equal(r2.targetId, 65793);
    assert.equal(r2.targetName, "SecBox #65793");
    const execCalls = calls.filter((c) => c.url.startsWith("/execute_actions.fcgi"));
    assert.deepEqual(execCalls[1].body, { actions: [{ action: "sec_box", parameters: "id=65793, reason=3" }] });
  } finally {
    clearDeviceSession(950);
    server.close();
  }
});

test("openDeviceDoor faz fallback para load_objects.fcgi com object=sec_boxs quando doors_state retorna 404", async () => {
  const calls = [];
  const { server, port } = await createMockControlIdServer((req, res, body) => {
    calls.push({ url: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/login.fcgi")) {
      res.end(JSON.stringify({ session: "sess-secboxs-1" }));
      return;
    }
    if (req.url.startsWith("/doors_state.fcgi")) {
      res.statusCode = 404;
      res.end(JSON.stringify({ error: "not found" }));
      return;
    }
    if (req.url.startsWith("/load_objects.fcgi")) {
      res.end(JSON.stringify({
        sec_boxs: [
          { id: 65792, name: "Desabilitada", enabled: false },
          { id: 65793, name: "SecBox Social", enabled: true },
        ],
      }));
      return;
    }
    if (req.url.startsWith("/execute_actions.fcgi")) {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  try {
    clearDeviceSession(953);
    const dev = { id: 953, ip: "127.0.0.1", port: String(port), login: "admin", senha: "123" };
    const r = await openDeviceDoor(dev, 1);
    assert.equal(r.success, true);
    assert.equal(r.method, "sec_box");
    assert.equal(r.targetId, 65793);
    assert.equal(r.targetName, "SecBox Social");
    const loadCall = calls.find((c) => c.url.startsWith("/load_objects.fcgi"));
    assert.deepEqual(loadCall.body, { object: "sec_boxs" });
    const execCall = calls.find((c) => c.url.startsWith("/execute_actions.fcgi"));
    assert.deepEqual(execCall.body, { actions: [{ action: "sec_box", parameters: "id=65793, reason=3" }] });
  } finally {
    clearDeviceSession(953);
    server.close();
  }
});

test("openDeviceDoor usa action=door direto quando doors_state retorna doors sem consultar load_objects", async () => {
  const calls = [];
  const { server, port } = await createMockControlIdServer((req, res, body) => {
    calls.push({ url: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/login.fcgi")) {
      res.end(JSON.stringify({ session: "sess-doors-only" }));
      return;
    }
    if (req.url.startsWith("/doors_state.fcgi")) {
      res.end(JSON.stringify({ doors: [{ id: 1, open: false }] }));
      return;
    }
    if (req.url.startsWith("/execute_actions.fcgi")) {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  try {
    clearDeviceSession(954);
    const dev = { id: 954, ip: "127.0.0.1", port: String(port), login: "admin", senha: "123" };
    const r = await openDeviceDoor(dev, 1);
    assert.equal(r.success, true);
    assert.equal(r.method, "door");
    assert.equal(r.targetId, 1);
    assert.equal(r.targetName, "Relé 1");
    assert.equal(calls.filter((c) => c.url.startsWith("/load_objects.fcgi")).length, 0);
    const exec = calls.find((c) => c.url.startsWith("/execute_actions.fcgi"));
    assert.deepEqual(exec.body, { actions: [{ action: "door", parameters: "door=1" }] });
  } finally {
    clearDeviceSession(954);
    server.close();
  }
});

test("openDeviceDoor cai para action=door quando doors_state e load_objects retornam 400", async () => {
  const calls = [];
  const { server, port } = await createMockControlIdServer((req, res, body) => {
    calls.push({ url: req.url, body });
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/login.fcgi")) {
      res.end(JSON.stringify({ session: "sess-door-1" }));
      return;
    }
    if (req.url.startsWith("/doors_state.fcgi") || req.url.startsWith("/load_objects.fcgi")) {
      res.statusCode = 400;
      res.end(JSON.stringify({ error: "object not found" }));
      return;
    }
    if (req.url.startsWith("/execute_actions.fcgi")) {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  try {
    clearDeviceSession(951);
    const dev = { id: 951, ip: "127.0.0.1", port: String(port), login: "admin", senha: "123" };
    const r = await openDeviceDoor(dev, 1);
    assert.equal(r.success, true);
    assert.equal(r.method, "door");
    assert.equal(r.targetId, 1);
    assert.equal(r.targetName, "Relé 1");
    const exec = calls.find((c) => c.url.startsWith("/execute_actions.fcgi"));
    assert.deepEqual(exec.body, { actions: [{ action: "door", parameters: "door=1" }] });
  } finally {
    clearDeviceSession(951);
    server.close();
  }
});

test("openDeviceDoor refaz login em 401 durante doors_state.fcgi e abre com sucesso", async () => {
  let loginCount = 0;
  let stateAttempts = 0;
  const { server, port } = await createMockControlIdServer((req, res) => {
    res.setHeader("Content-Type", "application/json");
    if (req.url.startsWith("/login.fcgi")) {
      loginCount++;
      res.end(JSON.stringify({ session: loginCount === 1 ? "sess-old" : "sess-new" }));
      return;
    }
    if (req.url.startsWith("/doors_state.fcgi")) {
      stateAttempts++;
      if (stateAttempts === 1) {
        res.statusCode = 401;
        res.end(JSON.stringify({ error: "expired" }));
        return;
      }
      res.end(JSON.stringify({ sec_boxes: [{ id: 65799, name: "SecBox Retry" }] }));
      return;
    }
    if (req.url.startsWith("/execute_actions.fcgi")) {
      res.end(JSON.stringify({}));
      return;
    }
    res.statusCode = 404;
    res.end("{}");
  });

  try {
    clearDeviceSession(952);
    const dev = { id: 952, ip: "127.0.0.1", port: String(port), login: "admin", senha: "123" };
    const r = await openDeviceDoor(dev, 1);
    assert.equal(r.success, true);
    assert.equal(r.method, "sec_box");
    assert.equal(r.targetId, 65799);
    assert.equal(loginCount, 2);
  } finally {
    clearDeviceSession(952);
    server.close();
  }
});
