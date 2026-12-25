process.env.DATA_ENCRYPTION_KEY = process.env.DATA_ENCRYPTION_KEY || "test-voip-encryption-key-32bytes!";

const test = require("node:test");
const assert = require("node:assert/strict");
const dgram = require("dgram");
const net = require("net");
const {
  VoipEngine,
  pcm16ToG711,
  g711ToPcm16,
  parseSipMessage,
} = require("../services/voipEngine");
const { encryptSecret } = require("../services/secrets");
const { featureRequired, resetLicenseStateForTests } = require("../services/license");

function createMockVoipDb(accounts, devices = []) {
  const logs = [];
  return {
    logs,
    async query(sql, params = []) {
      const s = String(sql);
      if (/FROM\s+voip_accounts/i.test(s)) return { rows: accounts };
      if (/FROM\s+devices/i.test(s)) return { rows: devices };
      if (/INSERT\s+INTO\s+voip_call_logs/i.test(s)) {
        logs.push({
          accountId: params[0],
          direction: params[2],
          callerId: params[3],
          condoName: params[5],
          status: params[11],
          note: params[12],
        });
        return { rows: [{ id: logs.length }] };
      }
      return { rows: [] };
    },
  };
}

test("G.711 PCMU e PCMA fazem round-trip de áudio 8kHz corretamente", () => {
  const pcm = Buffer.alloc(320); // 160 amostras (20ms)
  for (let i = 0; i < 160; i++) {
    pcm.writeInt16LE(Math.round(Math.sin((i / 160) * Math.PI * 2) * 12000), i * 2);
  }
  const ulaw = pcm16ToG711(pcm, 0);
  assert.equal(ulaw.length, 160);
  const backUlaw = g711ToPcm16(ulaw, 0);
  assert.equal(backUlaw.length, 320);

  const alaw = pcm16ToG711(pcm, 8);
  assert.equal(alaw.length, 160);
  const backAlaw = g711ToPcm16(alaw, 8);
  assert.equal(backAlaw.length, 320);
});

test("VoipEngine: REGISTER 401->200, multi-chamada com Hold automatico, DTMF, REFER e DND 486", async () => {
  const pabx = dgram.createSocket("udp4");
  const engine = new VoipEngine();
  try {
  const receivedSip = [];
  let clientRinfo = null;

  pabx.on("message", (buf, rinfo) => {
    const text = buf.toString("utf8");
    if (text === "\r\n\r\n") return;
    const msg = parseSipMessage(text);
    if (!msg) return;
    receivedSip.push(msg);
    clientRinfo = rinfo;

    if (!msg.isResponse && msg.method === "REGISTER") {
      if (!msg.headers.authorization) {
        const res401 = [
          "SIP/2.0 401 Unauthorized",
          `Via: ${msg.headers.via};received=127.0.0.1;rport=${rinfo.port}`,
          `From: ${msg.headers.from}`,
          `To: ${msg.headers.to};tag=srv1`,
          `Call-ID: ${msg.callId}`,
          `CSeq: ${msg.headers.cseq}`,
          'WWW-Authenticate: Digest realm="pxtalk.local", nonce="abc123", qop="auth"',
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        pabx.send(Buffer.from(res401), rinfo.port, rinfo.address);
      } else {
        const res200 = [
          "SIP/2.0 200 OK",
          `Via: ${msg.headers.via};received=127.0.0.1;rport=${rinfo.port}`,
          `From: ${msg.headers.from}`,
          `To: ${msg.headers.to};tag=srv2`,
          `Call-ID: ${msg.callId}`,
          `CSeq: ${msg.headers.cseq}`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        pabx.send(Buffer.from(res200), rinfo.port, rinfo.address);
      }
    } else if (!msg.isResponse && (msg.method === "INFO" || msg.method === "REFER" || msg.method === "BYE" || msg.method === "INVITE")) {
      const code = msg.method === "REFER" ? "202 Accepted" : "200 OK";
      const res = [
        `SIP/2.0 ${code}`,
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to}`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
      pabx.send(Buffer.from(res), rinfo.port, rinfo.address);
    }
  });

  await new Promise((resolve) => pabx.bind(0, "127.0.0.1", resolve));
  const pabxPort = pabx.address().port;

  const db = createMockVoipDb(
    [
      {
        id: 1,
        label: "PxTalk Posto 1",
        partner: "Próprio",
        server: "127.0.0.1",
        port: pabxPort,
        transport: "UDP",
        username: "1001",
        auth_user: "1001",
        password: encryptSecret("senha123"),
        display_name: "Posto 1",
        color: "#10b981",
        enabled: true,
      },
    ],
    [
      {
        id: 77,
        name: "Facial Pedestre",
        ip: "10.0.0.50",
        sip_ramal: "2101",
        status: "online",
        rtsp_url: "rtsp://10.0.0.50:554/main",
        condo_name: "Cond. Solar",
        condo_partner: "Parceiro Alpha",
      },
    ]
  );

    await engine.init(db);
    // Aguarda REGISTER 401 -> 200
    await new Promise((r) => setTimeout(r, 120));
    let snap = engine.getSnapshot();
    assert.equal(snap.accounts.length, 1);
    assert.equal(snap.accounts[0].regState, "registered");
    assert.ok(clientRinfo);

    const sendInvite = (callId, fromUser) => {
      const sdp = [
        "v=0",
        "o=px 1 1 IN IP4 127.0.0.1",
        "s=Call",
        "c=IN IP4 127.0.0.1",
        "t=0 0",
        "m=audio 40000 RTP/AVP 0 101",
        "a=rtpmap:0 PCMU/8000",
        "a=rtpmap:101 telephone-event/8000",
        "",
      ].join("\r\n");
      const inv = [
        `INVITE sip:1001@127.0.0.1:${clientRinfo.port} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-${callId}`,
        "Max-Forwards: 70",
        `From: "Interfone" <sip:${fromUser}@127.0.0.1>;tag=tag-${callId}`,
        "To: <sip:1001@127.0.0.1>",
        `Call-ID: ${callId}`,
        "CSeq: 1 INVITE",
        `Contact: <sip:${fromUser}@127.0.0.1:${pabxPort}>`,
        "Content-Type: application/sdp",
        `Content-Length: ${Buffer.byteLength(sdp)}`,
        "",
        sdp,
      ].join("\r\n");
      pabx.send(Buffer.from(inv), clientRinfo.port, clientRinfo.address);
    };

    // 1. Chega Chamada #1 (ramal 2101 -> deve identificar Cond. Solar / Facial Pedestre!)
    sendInvite("call-1", "2101");
    await new Promise((r) => setTimeout(r, 80));
    // Simula retransmissão de INVITE enquanto ainda está tocando: DEVE reenviar 180 Ringing e NUNCA 200 OK!
    const beforeRetrans = receivedSip.length;
    sendInvite("call-1", "2101");
    await new Promise((r) => setTimeout(r, 60));
    const retransReplies = receivedSip.slice(beforeRetrans);
    assert.ok(retransReplies.some((m) => m.isResponse && m.statusCode === 180));
    assert.ok(!retransReplies.some((m) => m.isResponse && m.statusCode === 200));

    snap = engine.getSnapshot();
    assert.equal(snap.calls.length, 1);
    assert.equal(snap.calls[0].state, "ringing");
    assert.equal(snap.calls[0].condoName, "Cond. Solar");
    assert.equal(snap.calls[0].deviceId, 77);

    // Atende Chamada #1
    snap = await engine.answerCall("call-1");
    assert.equal(snap.activeCallId, "call-1");
    assert.equal(snap.calls.find((c) => c.callId === "call-1").state, "active");

    // 2. Chega Chamada #2 enquanto Chamada #1 está ativa!
    sendInvite("call-2", "2204");
    await new Promise((r) => setTimeout(r, 80));
    snap = engine.getSnapshot();
    assert.equal(snap.calls.length, 2);
    assert.equal(snap.calls.find((c) => c.callId === "call-1").state, "active");
    assert.equal(snap.calls.find((c) => c.callId === "call-2").state, "ringing");

    // Atender Chamada #2 coloca Chamada #1 em HOLD automaticamente
    snap = await engine.answerCall("call-2");
    assert.equal(snap.activeCallId, "call-2");
    assert.equal(snap.calls.find((c) => c.callId === "call-1").state, "held");
    assert.equal(snap.calls.find((c) => c.callId === "call-2").state, "active");

    // 3. DTMF + Transferência na Chamada #2
    engine.sendDtmf("call-2", "5");
    assert.equal(engine.getSnapshot().calls.find((c) => c.callId === "call-2").dtmfHistory, "5");
    await engine.transferCall("call-2", "1002");
    await new Promise((r) => setTimeout(r, 60));
    assert.ok(receivedSip.some((m) => m.method === "REFER" && m.headers["refer-to"]?.includes("1002")));
    assert.ok(db.logs.some((l) => l.status === "transferred"));

    // 4. Retoma Chamada #1 e encerra
    snap = await engine.resumeCall("call-1");
    assert.equal(snap.activeCallId, "call-1");
    await engine.hangupCall("call-1");
    assert.equal(engine.getSnapshot().calls.length, 0);

    // 5. Modo Não Perturbe (DND) responde 486 Busy Here na hora
    engine.setOperatorStatus("dnd");
    const beforeCount = receivedSip.length;
    sendInvite("call-3", "2300");
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(engine.getSnapshot().calls.length, 0);
    const replies = receivedSip.slice(beforeCount);
    assert.ok(replies.some((m) => m.isResponse && m.statusCode === 486));

    // 6. Privilégio voip_center=false bloqueia com 403 FEATURE_DISABLED
    resetLicenseStateForTests({ enforced: true, active: true, features: { voip_center: false } });
    let blockedCode = 0;
    featureRequired("voip_center")(
      {},
      { status(c) { blockedCode = c; return this; }, json() {} },
      () => { throw new Error("não deveria liberar"); }
    );
    assert.equal(blockedCode, 403);
  } finally {
    resetLicenseStateForTests();
    await engine.stopAll();
    pabx.close();
  }
});

test("VoipEngine suporta transporte SIP TCP com rinstance e registro estavel", async () => {
  const tcpServer = net.createServer((socket) => {
    socket.on("error", () => {});
    socket.on("data", (buf) => {
      const msg = parseSipMessage(buf);
      if (!msg || msg.isResponse) return;
      if (msg.method === "REGISTER") {
        assert.match(msg.headers.via, /^SIP\/2\.0\/TCP /);
        assert.match(msg.headers.contact, /transport=tcp/i);
        assert.match(msg.headers.contact, /rinstance=/i);
        const res = [
          "SIP/2.0 200 OK",
          `Via: ${msg.headers.via}`,
          `From: ${msg.headers.from}`,
          `To: ${msg.headers.to};tag=tcp1`,
          `Call-ID: ${msg.callId}`,
          `CSeq: ${msg.headers.cseq}`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        socket.write(res);
      }
    });
  });

  const engine = new VoipEngine();
  try {
    await new Promise((r) => tcpServer.listen(0, "127.0.0.1", r));
    const tcpPort = tcpServer.address().port;
    const db = createMockVoipDb([
      {
        id: 2,
        label: "PxTalk TCP",
        partner: "Próprio",
        server: "127.0.0.1",
        port: tcpPort,
        transport: "TCP",
        username: "2001",
        auth_user: "2001",
        password: encryptSecret("senha123"),
        display_name: "Posto TCP",
        color: "#3b82f6",
        enabled: true,
      },
    ]);
    await engine.init(db);
    await new Promise((r) => setTimeout(r, 120));
    const snap = engine.getSnapshot();
    assert.equal(snap.accounts.length, 1);
    assert.equal(snap.accounts[0].regState, "registered");
    assert.equal(snap.accounts[0].transport, "TCP");
  } finally {
    await engine.stopAll();
    await new Promise((r) => tcpServer.close(r));
  }
});
