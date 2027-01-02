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
const {
  parseWavToPcm8k,
  pcm8kToWavBuffer,
  generateComfortChimePcm8k,
  generateListenBeepPcm8k,
  computePcm16Rms,
  pcm16BufferToG711Frames,
} = require("../services/voipAiAudio");
const { extractCondoIntentRegex, maskApiKey } = require("../services/voipAiAgent");
const { generateVoipReportPdf } = require("../services/pdfReport");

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
          disposition: params[13],
          via_ai: params[14],
          sla_met: params[15],
          rtp_jitter_ms: params[16],
          rtp_loss_pct: params[17],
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

test("voipAiAudio converte WAV stereo 44.1kHz para PCM 8kHz mono e empacota de volta", () => {
  const sampleRate = 44100;
  const numChannels = 2;
  const inputFrames = 4410; // 0.1s
  const dataSize = inputFrames * numChannels * 2;
  const wav = Buffer.alloc(44 + dataSize);
  wav.write("RIFF", 0, "ascii");
  wav.writeUInt32LE(36 + dataSize, 4);
  wav.write("WAVE", 8, "ascii");
  wav.write("fmt ", 12, "ascii");
  wav.writeUInt32LE(16, 16);
  wav.writeUInt16LE(1, 20);
  wav.writeUInt16LE(numChannels, 22);
  wav.writeUInt32LE(sampleRate, 24);
  wav.writeUInt32LE(sampleRate * numChannels * 2, 28);
  wav.writeUInt16LE(numChannels * 2, 32);
  wav.writeUInt16LE(16, 34);
  wav.write("data", 36, "ascii");
  wav.writeUInt32LE(dataSize, 40);
  for (let i = 0; i < inputFrames; i++) {
    const val = Math.round(Math.sin((i / sampleRate) * 440 * Math.PI * 2) * 10000);
    wav.writeInt16LE(val, 44 + i * 4);
    wav.writeInt16LE(val, 44 + i * 4 + 2);
  }

  const pcm8k = parseWavToPcm8k(wav);
  assert.equal(pcm8k.length, 800 * 2); // 0.1s @ 8kHz mono Int16LE

  const backWav = pcm8kToWavBuffer(pcm8k);
  assert.equal(backWav.toString("ascii", 0, 4), "RIFF");
  assert.equal(backWav.toString("ascii", 8, 12), "WAVE");
  assert.equal(backWav.readUInt32LE(24), 8000);
  assert.equal(backWav.length, 44 + pcm8k.length);
});

test("VoipEngine: IA pre-atende 2a chamada ocupada, assume sem cair, tabula e registra BYE em espera IA", async () => {
  const pabx = dgram.createSocket("udp4");
  const rtpListener = dgram.createSocket("udp4");
  const engine = new VoipEngine();
  try {
    let clientRinfo = null;
    let aiRtpPackets = 0;
    rtpListener.on("message", (pkt) => {
      if (pkt.length > 12 && (pkt[1] & 0x7f) === 0) aiRtpPackets += 1;
    });
    await new Promise((r) => rtpListener.bind(0, "127.0.0.1", r));
    const rtpPort = rtpListener.address().port;

    pabx.on("message", (buf, rinfo) => {
      const text = buf.toString("utf8");
      if (text === "\r\n\r\n") return;
      const msg = parseSipMessage(text);
      if (!msg) return;
      clientRinfo = rinfo;
      if (!msg.isResponse && (msg.method === "REGISTER" || msg.method === "INVITE" || msg.method === "BYE")) {
        const res = [
          "SIP/2.0 200 OK",
          `Via: ${msg.headers.via}`,
          `From: ${msg.headers.from}`,
          `To: ${msg.headers.to};tag=srv`,
          `Call-ID: ${msg.callId}`,
          `CSeq: ${msg.headers.cseq}`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        pabx.send(Buffer.from(res), rinfo.port, rinfo.address);
      }
    });
    await new Promise((r) => pabx.bind(0, "127.0.0.1", r));
    const pabxPort = pabx.address().port;

    const db = createMockVoipDb(
      [
        {
          id: 1,
          label: "Atend. 04",
          partner: "Próprio",
          server: "127.0.0.1",
          port: pabxPort,
          transport: "UDP",
          username: "6439449417",
          auth_user: "6439449417",
          password: encryptSecret("pw"),
          display_name: "Atend. 04",
          color: "#10b981",
          enabled: true,
        },
      ],
      [
        {
          id: 10,
          name: "Base FoxProtege",
          ip: "10.0.0.10",
          sip_ramal: "111",
          status: "online",
          rtsp_url: "rtsp://10.0.0.10/main",
          condo_id: 5,
          condo_name: "Cond. FoxProtege",
          condo_partner: "Próprio",
          voip_instructions: "Confirmar apto antes de liberar.",
          voip_contacts_json: JSON.stringify([{ role: "Síndico", name: "Carlos", ext: "2001" }]),
        },
      ]
    );

    await engine.init(db);
    // Usa áudio chime direto para não depender de PowerShell TTS em testes unitários
    engine.aiGreetingPcm = generateComfortChimePcm8k();
    engine.aiConfig = { ...engine.aiConfig, enabled: true, scope: "all", mode: "busy_instant", audioSource: "custom_wav" };
    await new Promise((r) => setTimeout(r, 100));

    const sendInvite = (callId, fromUser) => {
      const sdp = [
        "v=0",
        "o=px 1 1 IN IP4 127.0.0.1",
        "s=Call",
        "c=IN IP4 127.0.0.1",
        "t=0 0",
        `m=audio ${rtpPort} RTP/AVP 0 101`,
        "a=rtpmap:0 PCMU/8000",
        "",
      ].join("\r\n");
      const inv = [
        `INVITE sip:6439449417@127.0.0.1:${clientRinfo.port} SIP/2.0`,
        `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-${callId}`,
        "Max-Forwards: 70",
        `From: "Facial" <sip:${fromUser}@127.0.0.1>;tag=t-${callId}`,
        "To: <sip:6439449417@127.0.0.1>",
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

    // Chamada #1 atendida pelo operador (verifica procedimentos/contatos carregados)
    sendInvite("ai-c1", "111");
    await new Promise((r) => setTimeout(r, 80));
    await engine.answerCall("ai-c1");
    let snap = engine.getSnapshot();
    const c1 = snap.calls.find((c) => c.callId === "ai-c1");
    assert.equal(c1.voipInstructions, "Confirmar apto antes de liberar.");
    assert.equal(c1.voipContacts.length, 1);

    // Chamada #2 chega enquanto operador está ocupado -> IA atende automaticamente!
    sendInvite("ai-c2", "112");
    await new Promise((r) => setTimeout(r, 460));
    snap = engine.getSnapshot();
    const c2 = snap.calls.find((c) => c.callId === "ai-c2");
    assert.ok(c2);
    assert.equal(c2.state, "ai_held");
    assert.equal(c2.handledByAi, true);
    assert.ok(aiRtpPackets >= 1, "IA deve transmitir pacotes RTP G.711");

    // Assume atendimento da IA -> c1 vai para held, c2 fica ativa!
    snap = await engine.assumeAiCall("ai-c2");
    assert.equal(snap.activeCallId, "ai-c2");
    assert.equal(snap.calls.find((c) => c.callId === "ai-c1").state, "held");
    assert.equal(snap.calls.find((c) => c.callId === "ai-c2").state, "active");

    // Tabulação 1-clique e encerramento
    engine.setDisposition("ai-c2", "entrega");
    await engine.hangupCall("ai-c2");
    const log2 = db.logs.find((l) => l.disposition === "entrega");
    assert.ok(log2);
    assert.equal(log2.via_ai, true);
    assert.equal(log2.status, "answered");

    // Retoma ai-c1 (operador volta a ficar ocupado) -> Chamada #3 entra em ai_held e chamador desliga (BYE) -> missed + via_ai=true
    await engine.resumeCall("ai-c1");
    sendInvite("ai-c3", "113");
    await new Promise((r) => setTimeout(r, 420));
    assert.equal(engine.getSnapshot().calls.find((c) => c.callId === "ai-c3").state, "ai_held");
    const bye = [
      `BYE sip:6439449417@127.0.0.1:${clientRinfo.port} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-bye-c3`,
      "Max-Forwards: 70",
      "From: <sip:111@127.0.0.1>;tag=t-ai-c3",
      "To: <sip:6439449417@127.0.0.1>",
      "Call-ID: ai-c3",
      "CSeq: 2 BYE",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    pabx.send(Buffer.from(bye), clientRinfo.port, clientRinfo.address);
    await new Promise((r) => setTimeout(r, 80));
    const log3 = db.logs.find((l) => l.note.includes("espera da IA"));
    assert.ok(log3);
    assert.equal(log3.status, "missed");
    assert.equal(log3.via_ai, true);
  } finally {
    await engine.stopAll();
    pabx.close();
    rtpListener.close();
  }
});

test("generateVoipReportPdf gera buffer PDF valido com SLA, IA e tabulacao", async () => {
  const buf = await generateVoipReportPdf({
    logs: [
      {
        ended_at: new Date().toISOString(),
        condo_name: "Cond. FoxProtege",
        caller_id: "111",
        wait_seconds: 8,
        duration_seconds: 65,
        via_ai: true,
        disposition: "entrega",
        status: "answered",
        note: "iFood apto 302",
      },
      {
        ended_at: new Date().toISOString(),
        condo_name: "Res. Solar",
        caller_id: "104",
        wait_seconds: 24,
        duration_seconds: 0,
        via_ai: false,
        disposition: "",
        status: "missed",
        note: "Perdida",
      },
    ],
    periodLabel: "Últimos 7 dias",
    scopeLabel: "Todos os condomínios",
    companyName: "FOX PROTEGE",
  });
  assert.ok(Buffer.isBuffer(buf));
  assert.ok(buf.length > 500);
  assert.equal(buf.subarray(0, 5).toString("ascii"), "%PDF-");
});

test("VoipEngine: attendedTransfer envia REFER com Replaces e registra status transferred", async () => {
  const pabx = dgram.createSocket("udp4");
  const engine = new VoipEngine();
  const receivedSip = [];
  let clientRinfo = null;

  pabx.on("message", (buf, rinfo) => {
    const text = buf.toString("utf8");
    if (text === "\r\n\r\n") return;
    const msg = parseSipMessage(text);
    if (!msg) return;
    receivedSip.push(msg);
    clientRinfo = rinfo;
    if (!msg.isResponse && (msg.method === "REGISTER" || msg.method === "INVITE" || msg.method === "REFER" || msg.method === "BYE")) {
      const code = msg.method === "REFER" ? "202 Accepted" : "200 OK";
      const sdp = msg.method === "INVITE"
        ? "v=0\r\no=p 1 1 IN IP4 127.0.0.1\r\ns=C\r\nc=IN IP4 127.0.0.1\r\nt=0 0\r\nm=audio 41000 RTP/AVP 0\r\n"
        : "";
      const res = [
        `SIP/2.0 ${code}`,
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=srv-${msg.cseqMethod}`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        ...(sdp ? ["Content-Type: application/sdp"] : []),
        `Content-Length: ${Buffer.byteLength(sdp)}`,
        "",
        sdp,
      ].join("\r\n");
      pabx.send(Buffer.from(res), rinfo.port, rinfo.address);
    }
  });

  try {
    await new Promise((r) => pabx.bind(0, "127.0.0.1", r));
    const pabxPort = pabx.address().port;
    const db = createMockVoipDb([
      {
        id: 1,
        label: "Atend. 04",
        partner: "Próprio",
        server: "127.0.0.1",
        port: pabxPort,
        transport: "UDP",
        username: "6439449417",
        auth_user: "6439449417",
        password: encryptSecret("pw"),
        display_name: "Atend. 04",
        color: "#10b981",
        enabled: true,
      },
    ]);

    await engine.init(db);
    await new Promise((r) => setTimeout(r, 100));

    // Chamada de entrada (origem)
    const inv = [
      `INVITE sip:6439449417@127.0.0.1:${clientRinfo.port} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-att1`,
      "Max-Forwards: 70",
      'From: "Morador" <sip:111@127.0.0.1>;tag=orig-tag',
      "To: <sip:6439449417@127.0.0.1>",
      "Call-ID: att-source",
      "CSeq: 1 INVITE",
      `Contact: <sip:111@127.0.0.1:${pabxPort}>`,
      "Content-Type: application/sdp",
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    pabx.send(Buffer.from(inv), clientRinfo.port, clientRinfo.address);
    await new Promise((r) => setTimeout(r, 80));
    await engine.answerCall("att-source");

    // Consulta (coloca att-source em held automaticamente)
    await engine.dialOut(1, "1002", "Operador");
    await new Promise((r) => setTimeout(r, 100));
    const snap = engine.getSnapshot();
    const sourceCall = snap.calls.find((c) => c.callId === "att-source");
    const targetCall = snap.calls.find((c) => c.callId !== "att-source");
    assert.ok(sourceCall && targetCall);
    assert.equal(sourceCall.state, "held");
    assert.equal(targetCall.state, "active");

    // Conclui transferência assistida
    await engine.attendedTransfer(sourceCall.callId, targetCall.callId);
    await new Promise((r) => setTimeout(r, 60));

    const refer = receivedSip.find((m) => m.method === "REFER" && m.callId === "att-source");
    assert.ok(refer, "REFER deve ser enviado na chamada de origem");
    assert.match(refer.headers["refer-to"] || "", /\?Replaces=/);
    assert.ok(decodeURIComponent(refer.headers["refer-to"]).includes(targetCall.callId));
    assert.ok(db.logs.some((l) => l.status === "transferred" && l.note.includes("assistida")));
    assert.equal(engine.getSnapshot().calls.length, 0);
  } finally {
    await engine.stopAll();
    pabx.close();
  }
});

test("VoipEngine trata 423 Min-Expires, 503 recovery e nudgeOfflineAccounts imediato", async () => {
  const pabx = dgram.createSocket("udp4");
  const expiresSeen = [];
  let mode = "too_brief"; // too_brief -> unavailable -> ok

  await new Promise((resolve) => pabx.bind(0, "127.0.0.1", resolve));
  const pabxPort = pabx.address().port;

  pabx.on("message", (buf, rinfo) => {
    const raw = buf.toString("utf8");
    const msg = parseSipMessage(raw);
    if (!msg || msg.isResponse || msg.method !== "REGISTER") return;
    expiresSeen.push(parseInt(msg.headers.expires || "0", 10));

    if (mode === "too_brief") {
      mode = "ok";
      const resp = [
        "SIP/2.0 423 Interval Too Brief",
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=srv1`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Min-Expires: 120",
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
      pabx.send(Buffer.from(resp), rinfo.port, rinfo.address);
      return;
    }

    if (mode === "unavailable") {
      const resp = [
        "SIP/2.0 503 Service Unavailable",
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=srv2`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
      pabx.send(Buffer.from(resp), rinfo.port, rinfo.address);
      return;
    }

    const ok = [
      "SIP/2.0 200 OK",
      `Via: ${msg.headers.via}`,
      `From: ${msg.headers.from}`,
      `To: ${msg.headers.to};tag=srv3`,
      `Call-ID: ${msg.callId}`,
      `CSeq: ${msg.headers.cseq}`,
      "Content-Length: 0",
      "",
      "",
    ].join("\r\n");
    pabx.send(Buffer.from(ok), rinfo.port, rinfo.address);
  });

  const db = createMockVoipDb([
    {
      id: 99,
      label: "Recuperação Rápida",
      server: "127.0.0.1",
      port: pabxPort,
      transport: "UDP",
      username: "ramal99",
      password: "secret",
      enabled: true,
    },
  ]);

  const engine = new VoipEngine();
  try {
    await engine.init(db);
    await new Promise((r) => setTimeout(r, 140));
    // Primeiro envio usa 60s, recebe 423 Min-Expires: 120 e reenvia com 120s -> 200 OK
    assert.equal(expiresSeen[0], 60);
    assert.equal(expiresSeen[1], 120);
    assert.equal(engine.getSnapshot().accounts[0].regState, "registered");

    // Simula queda 503 e acionamento imediato pelo monitorWorker
    mode = "unavailable";
    const rt = engine.accounts.get(99);
    engine._sendRegister(rt, rt.regExpires);
    await new Promise((r) => setTimeout(r, 100));
    assert.equal(engine.getSnapshot().accounts[0].regState, "error");
    assert.ok(rt.recoveryTimer, "deve agendar auto-recovery em 503");

    // Servidor voltou -> nudgeOfflineAccounts reconecta em ~500ms
    mode = "ok";
    const nudged = engine.nudgeOfflineAccounts("global_voip_recovered");
    assert.equal(nudged, 1);
    await new Promise((r) => setTimeout(r, 700));
    assert.equal(engine.getSnapshot().accounts[0].regState, "registered");
  } finally {
    await engine.stopAll();
    pabx.close();
  }
});

test("VoipEngine: fecha irmã em grupo de toque ao atender, trata CANCEL em corrida, Reason completed elsewhere e ring timeout", async () => {
  const pabx = dgram.createSocket("udp4");
  await new Promise((resolve) => pabx.bind(0, "127.0.0.1", resolve));
  const pabxPort = pabx.address().port;
  const sentToPabx = [];

  pabx.on("message", (buf, rinfo) => {
    const raw = buf.toString("utf8");
    const msg = parseSipMessage(raw);
    if (!msg) return;
    sentToPabx.push(msg);
    if (!msg.isResponse && msg.method === "REGISTER") {
      const ok = [
        "SIP/2.0 200 OK",
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=srv-sib`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
      pabx.send(Buffer.from(ok), rinfo.port, rinfo.address);
    }
  });

  const db = createMockVoipDb([
    { id: 101, label: "Conta A", server: "127.0.0.1", port: pabxPort, transport: "UDP", username: "a101", password: "secret", enabled: true },
    { id: 102, label: "Conta B", server: "127.0.0.1", port: pabxPort, transport: "UDP", username: "b102", password: "secret", enabled: true },
  ]);

  const sendSip = (port, lines) =>
    new Promise((resolve, reject) =>
      pabx.send(Buffer.from(lines.join("\r\n")), port, "127.0.0.1", (err) => (err ? reject(err) : resolve()))
    );

  const makeInvite = (callId, user, targetPort, fromTag = "t1") => [
    `INVITE sip:op@127.0.0.1:${targetPort} SIP/2.0`,
    `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-${callId}`,
    "Max-Forwards: 70",
    `From: "Facial" <sip:${user}@127.0.0.1>;tag=${fromTag}`,
    `To: <sip:op@127.0.0.1:${targetPort}>`,
    `Call-ID: ${callId}`,
    "CSeq: 1 INVITE",
    "Content-Type: application/sdp",
    "Content-Length: 0",
    "",
    "",
  ];

  const engine = new VoipEngine();
  try {
    await engine.init(db);
    await new Promise((r) => setTimeout(r, 120));

    const rtA = engine.accounts.get(101);
    const rtB = engine.accounts.get(102);
    assert.ok(rtA.localPort && rtB.localPort);

    // 1. Mesmo callerId toca nas duas contas -> atender em A dispensa B imediatamente (486, sem log missed)
    await sendSip(rtA.localPort, makeInvite("sib-call-a", "1810", rtA.localPort, "ta"));
    await sendSip(rtB.localPort, makeInvite("sib-call-b", "1810", rtB.localPort, "tb"));
    await new Promise((r) => setTimeout(r, 80));
    assert.equal(engine.getSnapshot().calls.filter((c) => c.state === "ringing").length, 2);

    await engine.answerCall("sib-call-a");
    await new Promise((r) => setTimeout(r, 60));
    const snapAfterAnswer = engine.getSnapshot();
    assert.equal(snapAfterAnswer.calls.length, 1);
    assert.equal(snapAfterAnswer.calls[0].callId, "sib-call-a");
    assert.equal(snapAfterAnswer.calls[0].state, "active");
    assert.ok(
      sentToPabx.some((m) => m.isResponse && m.callId === "sib-call-b" && m.statusCode === 486),
      "deve enviar 486 Busy Here para chamada irmã dispensada"
    );
    assert.equal(db.logs.filter((l) => l.status === "missed").length, 0);

    await engine.hangupCall("sib-call-a");
    await new Promise((r) => setTimeout(r, 40));

    // 2. CANCEL com Reason completed elsewhere remove imediatamente sem log missed
    await sendSip(rtA.localPort, makeInvite("elsewhere-1", "1811", rtA.localPort, "te"));
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(engine.getSnapshot().calls.length, 1);
    await sendSip(rtA.localPort, [
      `CANCEL sip:op@127.0.0.1:${rtA.localPort} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-elsewhere-1`,
      "Max-Forwards: 70",
      'From: "Facial" <sip:1811@127.0.0.1>;tag=te',
      `To: <sip:op@127.0.0.1:${rtA.localPort}>`,
      "Call-ID: elsewhere-1",
      "CSeq: 1 CANCEL",
      'Reason: SIP;cause=200;text="Call completed elsewhere"',
      "Content-Length: 0",
      "",
      "",
    ]);
    await new Promise((r) => setTimeout(r, 60));
    assert.equal(engine.getSnapshot().calls.length, 0);
    assert.equal(db.logs.filter((l) => l.callerId === "1811").length, 0);

    // 3. Corrida de CANCEL enquanto pendingInvites ainda aguarda lookup no banco
    const origMatch = engine._matchDeviceByCaller.bind(engine);
    engine._matchDeviceByCaller = async (caller) => {
      await new Promise((r) => setTimeout(r, 90));
      return origMatch(caller);
    };
    await sendSip(rtA.localPort, makeInvite("race-cancel-1", "1812", rtA.localPort, "tr"));
    await new Promise((r) => setTimeout(r, 20));
    await sendSip(rtA.localPort, [
      `CANCEL sip:op@127.0.0.1:${rtA.localPort} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-race-cancel-1`,
      "Max-Forwards: 70",
      'From: "Facial" <sip:1812@127.0.0.1>;tag=tr',
      `To: <sip:op@127.0.0.1:${rtA.localPort}>`,
      "Call-ID: race-cancel-1",
      "CSeq: 1 CANCEL",
      "Content-Length: 0",
      "",
      "",
    ]);
    await new Promise((r) => setTimeout(r, 150));
    engine._matchDeviceByCaller = origMatch;
    assert.equal(engine.getSnapshot().calls.length, 0);
    assert.ok(
      sentToPabx.some((m) => m.isResponse && m.callId === "race-cancel-1" && m.statusCode === 487),
      "deve responder 487 para INVITE cancelado durante lookup"
    );

    // 4. Ring timeout watchdog limpa chamada fantasma sem CANCEL
    engine.ringTimeoutMs = 120;
    await sendSip(rtA.localPort, makeInvite("timeout-1", "1813", rtA.localPort, "tt"));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(engine.getSnapshot().calls.length, 1);
    await new Promise((r) => setTimeout(r, 160));
    assert.equal(engine.getSnapshot().calls.length, 0);
    assert.ok(
      sentToPabx.some((m) => m.isResponse && m.callId === "timeout-1" && m.statusCode === 480),
      "deve enviar 480 Temporarily Unavailable ao expirar toque"
    );
  } finally {
    await engine.stopAll();
    pabx.close();
  }
});

test("VoipEngine: REFER envia BYE real, 200 OK retransmite até ACK (sem duplicar), Symmetric RTP troca porta e dialOut expira com CANCEL", async () => {
  const pabx = dgram.createSocket("udp4");
  await new Promise((resolve) => pabx.bind(0, "127.0.0.1", resolve));
  const pabxPort = pabx.address().port;
  const sentToPabx = [];

  pabx.on("message", (buf, rinfo) => {
    const msg = parseSipMessage(buf.toString("utf8"));
    if (!msg) return;
    sentToPabx.push(msg);
    if (!msg.isResponse && msg.method === "REGISTER") {
      const ok = [
        "SIP/2.0 200 OK",
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=srv-hard`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n");
      pabx.send(Buffer.from(ok), rinfo.port, rinfo.address);
    }
  });

  const db = createMockVoipDb([
    { id: 201, label: "Linha Hardening", server: "127.0.0.1", port: pabxPort, transport: "UDP", username: "h201", password: "secret", enabled: true },
  ]);

  const sendSip = (port, lines) =>
    new Promise((resolve, reject) =>
      pabx.send(Buffer.from(lines.join("\r\n")), port, "127.0.0.1", (err) => (err ? reject(err) : resolve()))
    );

  const engine = new VoipEngine();
  engine.okRetransmitDelaysMs = [40, 80, 160];
  engine.dialTimeoutMs = 120;

  try {
    await engine.init(db);
    await new Promise((r) => setTimeout(r, 120));
    const rt = engine.accounts.get(201);
    assert.ok(rt.localPort);

    // 1. Duplo clique em answerCall só envia 1 resposta inicial + retransmite 200 OK até chegar ACK
    await sendSip(rt.localPort, [
      `INVITE sip:h201@127.0.0.1:${rt.localPort} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-retrans1`,
      "Max-Forwards: 70",
      'From: "Facial" <sip:1820@127.0.0.1>;tag=tag-r1',
      `To: <sip:h201@127.0.0.1:${rt.localPort}>`,
      "Call-ID: retrans-call-1",
      "CSeq: 1 INVITE",
      "Content-Type: application/sdp",
      "Content-Length: 0",
      "",
      "",
    ]);
    await new Promise((r) => setTimeout(r, 60));

    await Promise.all([engine.answerCall("retrans-call-1"), engine.answerCall("retrans-call-1")]);
    await new Promise((r) => setTimeout(r, 70));
    const okCountBeforeAck = sentToPabx.filter((m) => m.isResponse && m.callId === "retrans-call-1" && m.statusCode === 200).length;
    assert.ok(okCountBeforeAck >= 2, `esperado >= 2 envios de 200 OK antes do ACK, obteve ${okCountBeforeAck}`);

    // Envia ACK -> interrompe retransmissões
    await sendSip(rt.localPort, [
      `ACK sip:h201@127.0.0.1:${rt.localPort} SIP/2.0`,
      `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=z9hG4bK-ack1`,
      "Max-Forwards: 70",
      'From: "Facial" <sip:1820@127.0.0.1>;tag=tag-r1',
      `To: <sip:h201@127.0.0.1:${rt.localPort}>`,
      "Call-ID: retrans-call-1",
      "CSeq: 1 ACK",
      "Content-Length: 0",
      "",
      "",
    ]);
    await new Promise((r) => setTimeout(r, 30));
    const okCountAfterAck = sentToPabx.filter((m) => m.isResponse && m.callId === "retrans-call-1" && m.statusCode === 200).length;
    await new Promise((r) => setTimeout(r, 200));
    const okCountLater = sentToPabx.filter((m) => m.isResponse && m.callId === "retrans-call-1" && m.statusCode === 200).length;
    assert.equal(okCountLater, okCountAfterAck, "retransmissão de 200 OK deve parar após ACK");

    // 2. Symmetric RTP atualiza remoteRtpPort mesmo mantendo o mesmo IP (127.0.0.1)
    const callObj = engine.calls.get("retrans-call-1");
    callObj.remoteRtpIp = "127.0.0.1";
    callObj.remoteRtpPort = 40000;
    const altRtp = dgram.createSocket("udp4");
    await new Promise((resolve) => altRtp.bind(0, "127.0.0.1", resolve));
    const altRtpPort = altRtp.address().port;
    const rtpPkt = Buffer.alloc(172);
    rtpPkt[0] = 0x80; // RTP v2
    rtpPkt[1] = 0x00; // PCMU
    await new Promise((resolve, reject) =>
      altRtp.send(rtpPkt, callObj.rtpPort, "127.0.0.1", (err) => (err ? reject(err) : resolve()))
    );
    await new Promise((r) => setTimeout(r, 40));
    assert.equal(callObj.remoteRtpPort, altRtpPort, "Symmetric RTP deve atualizar porta mesmo com IP igual");
    altRtp.close();

    // 3. transferCall envia REFER e também envia BYE real após 400ms
    await engine.transferCall("retrans-call-1", "1002");
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(sentToPabx.some((m) => !m.isResponse && m.method === "REFER" && m.callId === "retrans-call-1"));
    await new Promise((r) => setTimeout(r, 500));
    assert.ok(
      sentToPabx.some((m) => !m.isResponse && m.method === "BYE" && m.callId === "retrans-call-1"),
      "deve transmitir BYE real após REFER na transferência cega"
    );

    // 4. dialOut sem resposta expira com CANCEL e salva log failed
    await engine.dialOut(201, "9999", "Operador");
    await new Promise((r) => setTimeout(r, 220));
    assert.equal(engine.getSnapshot().calls.length, 0);
    assert.ok(
      sentToPabx.some((m) => !m.isResponse && m.method === "CANCEL"),
      "deve enviar CANCEL quando discagem de saída expira"
    );
    assert.ok(
      db.logs.some((l) => l.direction === "outbound" && l.callerId === "9999" && l.status === "failed"),
      "deve registrar chamada de saída expirada como failed"
    );
  } finally {
    await engine.stopAll();
    pabx.close();
  }
});

test("voipAiAgent regex e helpers de áudio da IA conversacional", () => {
  const res1 = extractCondoIntentRegex("Boa noite, vim fazer uma entrega do iFood para o apartamento 304 do bloco B", "Solar das Flores");
  assert.equal(res1.intent, "Entrega");
  assert.equal(res1.bloco, "B");
  assert.equal(res1.apto, "304");
  assert.ok(res1.summary.includes("Bloco B"));
  assert.ok(res1.summary.includes("Apto 304"));
  assert.ok(res1.reply.includes("entrega"));

  const res2 = extractCondoIntentRegex("Sou técnico da internet, vim fazer manutenção na casa 12");
  assert.equal(res2.intent, "Prestador");
  assert.equal(res2.apto, "12");

  assert.equal(maskApiKey(""), "");
  assert.equal(maskApiKey("short"), "****");
  assert.equal(maskApiKey("gsk_1234567890abcdef"), "gsk_...cdef");

  const beep = generateListenBeepPcm8k();
  assert.ok(beep.length > 0);
  const rmsBeep = computePcm16Rms(beep);
  assert.ok(rmsBeep > 500, `RMS esperado > 500, obtido ${rmsBeep}`);
  assert.equal(computePcm16Rms(Buffer.alloc(320)), 0);

  const frames = pcm16BufferToG711Frames(beep, 0, pcm16ToG711);
  assert.ok(frames.length >= 5);
  assert.equal(frames[0].length, 160);
});

test("VoipEngine: trava de IA por condomínio (selected vs all) bloqueia não selecionados e desconhecidos", () => {
  const engine = new VoipEngine();
  engine.aiConfig = {
    ...engine.aiConfig,
    enabled: true,
    scope: "selected",
    allowedCondoIds: [5],
  };

  assert.equal(engine._isAiAllowedForCall({ condoId: 5 }), true);
  assert.equal(engine._isAiAllowedForCall({ condoId: "5" }), true);
  assert.equal(engine._isAiAllowedForCall({ condoId: 9 }), false);
  assert.equal(engine._isAiAllowedForCall({ condoId: null }), false);

  engine.aiConfig.allowedCondoIds = [];
  assert.equal(engine._isAiAllowedForCall({ condoId: 5 }), false);

  engine.aiConfig.scope = "all";
  assert.equal(engine._isAiAllowedForCall({ condoId: 9 }), true);
  assert.equal(engine._isAiAllowedForCall({ condoId: null }), true);

  engine.aiConfig.enabled = false;
  assert.equal(engine._isAiAllowedForCall({ condoId: 5 }), false);
});

test("VoipEngine: padrao always_delay 8s agenda IA com operador livre e expoe aiSkipReason", () => {
  const engine = new VoipEngine();
  assert.equal(engine.aiConfig.mode, "always_delay");
  assert.equal(engine.aiConfig.delaySec, 8);

  engine.operatorStatus = "available";
  engine.activeCallId = null;
  engine.aiConfig = {
    ...engine.aiConfig,
    enabled: true,
    scope: "selected",
    allowedCondoIds: [5],
  };

  // 1. Condomínio selecionado + operador livre -> agenda IA em 8s
  const c1 = { callId: "c1", state: "ringing", callerId: "111", condoId: 5, condoName: "Fox", aiTriggerTimer: null };
  engine._scheduleInboundAutomation(c1);
  assert.ok(c1.aiTriggerTimer, "deve agendar timer da IA mesmo com operador livre no modo always_delay");
  assert.equal(c1.aiSkipReason, null);
  assert.ok(c1.aiScheduledAtMs > Date.now() + 6500 && c1.aiScheduledAtMs <= Date.now() + 8500);
  clearTimeout(c1.aiTriggerTimer);

  // 2. Condomínio fora da lista -> aiSkipReason condo_not_selected
  const c2 = { callId: "c2", state: "ringing", callerId: "222", condoId: 9, condoName: "Outro", aiTriggerTimer: null };
  engine._scheduleInboundAutomation(c2);
  assert.equal(c2.aiTriggerTimer, null);
  assert.equal(c2.aiSkipReason, "condo_not_selected");

  // 3. Ramal sem condomínio -> aiSkipReason no_condo_match
  const c3 = { callId: "c3", state: "ringing", callerId: "333", condoId: null, condoName: "Ramal 333", aiTriggerTimer: null };
  engine._scheduleInboundAutomation(c3);
  assert.equal(c3.aiTriggerTimer, null);
  assert.equal(c3.aiSkipReason, "no_condo_match");

  // 4. Modo busy_delay com operador livre -> aiSkipReason operator_free
  engine.aiConfig.mode = "busy_delay";
  const c4 = { callId: "c4", state: "ringing", callerId: "111", condoId: 5, condoName: "Fox", aiTriggerTimer: null };
  engine._scheduleInboundAutomation(c4);
  assert.equal(c4.aiTriggerTimer, null);
  assert.equal(c4.aiSkipReason, "operator_free");
});

test("VoipEngine: IA conversacional ouve visitante via RTP VAD, gera chat/resumo e preserva ao assumir", async () => {
  const pabx = dgram.createSocket("udp4");
  const rtpListener = dgram.createSocket("udp4");
  const engine = new VoipEngine();
  try {
    await new Promise((r) => rtpListener.bind(0, "127.0.0.1", r));
    const rtpPort = rtpListener.address().port;

    pabx.on("message", (buf, rinfo) => {
      const text = buf.toString("utf8");
      if (text === "\r\n\r\n") return;
      const msg = parseSipMessage(text);
      if (!msg) return;
      if (!msg.isResponse && (msg.method === "REGISTER" || msg.method === "BYE")) {
        const res = [
          "SIP/2.0 200 OK",
          `Via: ${msg.headers.via}`,
          `From: ${msg.headers.from}`,
          `To: ${msg.headers.to};tag=srv`,
          `Call-ID: ${msg.callId}`,
          `CSeq: ${msg.headers.cseq}`,
          "Content-Length: 0",
          "",
          "",
        ].join("\r\n");
        pabx.send(Buffer.from(res), rinfo.port, rinfo.address);
      }
    });
    await new Promise((r) => pabx.bind(0, "127.0.0.1", r));
    const pabxPort = pabx.address().port;

    const db = createMockVoipDb(
      [
        {
          id: 1,
          label: "Atend. 01",
          partner: "FoxProtege",
          server: "127.0.0.1",
          port: pabxPort,
          transport: "UDP",
          username: "6439449417",
          auth_user: "6439449417",
          password: encryptSecret("pw"),
          display_name: "Atend. 01",
          color: "#10b981",
          enabled: true,
        },
      ],
      [
        {
          id: 10,
          name: "Base FoxProtege",
          ip: "10.0.0.10",
          sip_ramal: "111",
          status: "online",
          rtsp_url: "",
          condo_id: 5,
          condo_name: "Cond. FoxProtege",
          condo_partner: "FoxProtege",
        },
      ]
    );

    await engine.init(db);
    // Saudação curta (20ms) + resposta curta para o teste finalizar em < 1s
    engine.aiGreetingPcm = Buffer.alloc(320);
    engine.aiAckPcm = Buffer.alloc(320);
    let processedCalls = 0;
    engine._aiProcessFn = async ({ pcm8k, condoName }) => {
      processedCalls += 1;
      assert.ok(pcm8k.length > 320);
      assert.equal(condoName, "Cond. FoxProtege");
      return {
        transcript: "Vim fazer entrega para o bloco B apartamento 304",
        intent: "Entrega",
        visitorName: "",
        bloco: "B",
        apto: "304",
        summary: "Entrega para Bloco B, Apto 304 (Cond. FoxProtege)",
        reply: "Entendido! Já avisei o operador sobre entrega para Bloco B, Apto 304.",
      };
    };
    engine._aiSynthesizeFn = async () => ({
      pcm: Buffer.alloc(320),
      voiceName: "Mock Neural",
      fallback: false,
      engine: "edge_neural",
    });
    engine.aiConfig = {
      ...engine.aiConfig,
      enabled: true,
      scope: "selected",
      allowedCondoIds: [5],
      mode: "always_delay",
      audioSource: "neural",
      conversationalEnabled: true,
      listenMaxSec: 6,
      silenceTimeoutMs: 1000,
      greetingText: "Olá, portaria {condominio}. Diga o que deseja.",
    };

    const sdp = [
      "v=0",
      "o=px 1 1 IN IP4 127.0.0.1",
      "s=Call",
      "c=IN IP4 127.0.0.1",
      "t=0 0",
      `m=audio ${rtpPort} RTP/AVP 0`,
      "a=rtpmap:0 PCMU/8000",
      "",
    ].join("\r\n");
    const invite = [
      `INVITE sip:6439449417@127.0.0.1 SIP/2.0`,
      "Via: SIP/2.0/UDP 127.0.0.1:5060;branch=z9hG4bKconv1",
      `From: <sip:111@127.0.0.1>;tag=tconv1`,
      "To: <sip:6439449417@127.0.0.1>",
      "Call-ID: conv-call-1",
      "CSeq: 1 INVITE",
      "Content-Type: application/sdp",
      `Content-Length: ${Buffer.byteLength(sdp)}`,
      "",
      sdp,
    ].join("\r\n");

    const rt = engine.accounts.get(1);
    await engine._handleSipRequest(rt, parseSipMessage(invite));
    await engine.answerCallByAi("conv-call-1");
    const callObj = engine.calls.get("conv-call-1");
    assert.ok(callObj && callObj.state === "ai_held");

    // Aguarda saudação curta + bipe passarem para fase "listening"
    const waitPhase = async (targetPhase, maxMs = 2000) => {
      const start = Date.now();
      while (Date.now() - start < maxMs) {
        if (callObj.aiPhase === targetPhase) return true;
        await new Promise((r) => setTimeout(r, 25));
      }
      return false;
    };
    assert.equal(await waitPhase("listening", 1500), true, "deve entrar em listening após saudação e bipe");

    // Envia 10 frames RTP com voz (senoide 400Hz amplitude ~6000) + 58 frames de silêncio (1.16s >= 1.0s)
    const voicePcm = Buffer.alloc(320);
    for (let i = 0; i < 160; i++) {
      voicePcm.writeInt16LE(Math.round(Math.sin((2 * Math.PI * 400 * i) / 8000) * 6000), i * 2);
    }
    const voiceG711 = pcm16ToG711(voicePcm, 0);
    const silentG711 = pcm16ToG711(Buffer.alloc(320), 0);
    let seq = 1;
    const sendMockRtp = (payload) => {
      const hdr = Buffer.alloc(12);
      hdr[0] = 0x80;
      hdr[1] = 0;
      hdr.writeUInt16BE(seq++, 2);
      hdr.writeUInt32BE(seq * 160, 4);
      hdr.writeUInt32BE(12345, 8);
      rtpListener.send(Buffer.concat([hdr, payload]), callObj.rtpPort, "127.0.0.1");
    };
    for (let i = 0; i < 10; i++) sendMockRtp(voiceG711);
    for (let i = 0; i < 58; i++) sendMockRtp(silentG711);

    await waitPhase("waiting", 2500);
    assert.equal(processedCalls, 1, "VAD deve disparar processamento da fala após silêncio");

    const snapAi = engine.getSnapshot();
    const aiCallSnap = snapAi.calls.find((c) => c.callId === "conv-call-1");
    assert.ok(aiCallSnap);
    assert.equal(aiCallSnap.aiSummary.intent, "Entrega");
    assert.equal(aiCallSnap.aiSummary.bloco, "B");
    assert.equal(aiCallSnap.aiSummary.apto, "304");
    assert.ok(aiCallSnap.aiChat.some((m) => m.role === "visitor" && m.text.includes("304")));
    assert.ok(aiCallSnap.aiChat.some((m) => m.role === "ai" && m.text.includes("Entendido")));
    assert.ok(aiCallSnap.note.includes("[IA]"));

    // Assumir chamada preserva aiChat e aiSummary
    await engine.assumeAiCall("conv-call-1");
    const snapActive = engine.getSnapshot();
    const activeSnap = snapActive.calls.find((c) => c.callId === "conv-call-1");
    assert.equal(activeSnap.state, "active");
    assert.equal(activeSnap.aiSummary.apto, "304");
    assert.equal(activeSnap.disposition, "entrega", "IA deve auto-tabular chamada como entrega");
    assert.equal(activeSnap.hideOpenDoor, false);
    assert.ok(activeSnap.aiChat.length >= 3);
    assert.equal(snapActive.aiConfig.hasGroqApiKey, false);
  } finally {
    await engine.stopAll();
    rtpListener.close();
    pabx.close();
  }
});

test("VoipEngine anti-loop: bloqueia duplicata na mesma conta >30s, responde 486 ao substituir toque, Storm Guard 603, mute/unmute e watchdog ACK", async () => {
  const pabx = dgram.createSocket("udp4");
  const sent = [];
  await new Promise((resolve) => pabx.bind(0, "127.0.0.1", resolve));
  const pabxPort = pabx.address().port;

  pabx.on("message", (buf, rinfo) => {
    const raw = buf.toString("utf8");
    const msg = parseSipMessage(raw);
    if (!msg) return;
    sent.push(msg);
    if (!msg.isResponse && msg.method === "REGISTER") {
      pabx.send(Buffer.from([
        "SIP/2.0 200 OK",
        `Via: ${msg.headers.via}`,
        `From: ${msg.headers.from}`,
        `To: ${msg.headers.to};tag=reg1`,
        `Call-ID: ${msg.callId}`,
        `CSeq: ${msg.headers.cseq}`,
        "Content-Length: 0",
        "",
        "",
      ].join("\r\n")), rinfo.port, rinfo.address);
    }
  });

  const makeInvite = (callId, user, branch) => parseSipMessage([
    "INVITE sip:6439449417@127.0.0.1 SIP/2.0",
    `Via: SIP/2.0/UDP 127.0.0.1:${pabxPort};branch=${branch}`,
    "Max-Forwards: 70",
    `From: "Portaria" <sip:${user}@127.0.0.1>;tag=t-${callId}`,
    "To: <sip:6439449417@127.0.0.1>",
    `Call-ID: ${callId}`,
    "CSeq: 1 INVITE",
    `Contact: <sip:${user}@127.0.0.1:${pabxPort}>`,
    "Content-Length: 0",
    "",
    "",
  ].join("\r\n"));

  const db = createMockVoipDb([
    {
      id: 1,
      label: "Conta Principal",
      server: "127.0.0.1",
      port: pabxPort,
      transport: "UDP",
      username: "6439449417",
      password: "pw",
      enabled: true,
    },
  ]);

  const engine = new VoipEngine();
  engine.okRetransmitDelaysMs = [40];
  engine.ackTimeoutMs = 120;
  engine.rtpInitialTimeoutMs = 2000;
  engine.stormThreshold = 4;
  engine.stormWindowMs = 30000;
  engine.stormQuarantineMs = 60000;
  engine.rejectCooldownMs = 3000;

  try {
    await engine.init(db);
    await new Promise((r) => setTimeout(r, 120));
    const rt = engine.accounts.get(1);

    // 1. Substituição de chamada ringing antiga do mesmo ramal envia 486 Busy Here
    await engine._handleSipRequest(rt, makeInvite("loop-1", "114", "z9hG4bKl1"));
    await engine._handleSipRequest(rt, makeInvite("loop-2", "114", "z9hG4bKl2"));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(sent.some((m) => m.isResponse && m.callId === "loop-1" && m.statusCode === 486), "stale ringing deve receber 486");
    assert.equal(engine.calls.has("loop-1"), false);
    assert.equal(engine.calls.has("loop-2"), true);

    // 2. Bloqueia duplicata na MESMA conta mesmo após >30s em atendimento ativo
    await engine.answerCall("loop-2");
    const activeObj = engine.calls.get("loop-2");
    activeObj.waitStartMs = Date.now() - 120000; // simula 2 min de chamada
    await engine._handleSipRequest(rt, makeInvite("loop-dup", "114", "z9hG4bKldup"));
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(sent.some((m) => m.isResponse && m.callId === "loop-dup" && m.statusCode === 486), "duplicata na mesma conta deve receber 486");
    assert.equal(engine.calls.has("loop-dup"), false);

    // 3. Watchdog de ACK encerra chamada zumbi que não recebeu ACK do PABX
    await new Promise((r) => setTimeout(r, 260));
    assert.equal(engine.calls.has("loop-2"), false, "chamada sem ACK deve ser limpa pelo watchdog");
    assert.ok(sent.some((m) => !m.isResponse && m.method === "BYE" && m.callId === "loop-2"), "BYE deve ser enviado ao expirar ACK");

    // 4. Storm Guard coloca ramal em quarentena automática no 4º INVITE rápido (603 Decline)
    for (let i = 1; i <= 4; i++) {
      await engine._handleSipRequest(rt, makeInvite(`storm-${i}`, "222", `z9hG4bKs${i}`));
    }
    await new Promise((r) => setTimeout(r, 40));
    assert.ok(sent.some((m) => m.isResponse && m.callId === "storm-4" && m.statusCode === 603), "4a rajada deve responder 603 Decline");
    assert.equal(engine.getSnapshot().mutedCallers.length, 1);
    assert.equal(engine.getSnapshot().mutedCallers[0].callerId, "222");
    assert.equal(engine.getSnapshot().mutedCallers[0].auto, true);

    // 5. unmuteCaller libera ramal e muteCaller manual bloqueia por 5m
    engine.unmuteCaller("222");
    assert.equal(engine.getSnapshot().mutedCallers.length, 0);
    await engine._handleSipRequest(rt, makeInvite("manual-1", "333", "z9hG4bKm1"));
    assert.equal(engine.calls.has("manual-1"), true);
    engine.muteCaller("333", 5, "Portaria Teste");
    assert.equal(engine.calls.has("manual-1"), false);
    assert.equal(engine.getSnapshot().mutedCallers[0].callerId, "333");
    assert.equal(engine.getSnapshot().mutedCallers[0].auto, false);
  } finally {
    await engine.stopAll();
    pabx.close();
  }
});
