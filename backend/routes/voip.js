const express = require("express");
const { WebSocketServer } = require("ws");
const db = require("../db");
const { authRequired, verifyJwtUser } = require("../middleware/auth");
const { encryptSecret } = require("../services/secrets");
const { isLicenseActive, hasFeature } = require("../services/license");
const { voipEngine } = require("../services/voipEngine");
const { testGroqApiKey } = require("../services/voipAiAgent");
const { getAppSettings } = require("../services/appSettings");
const { generateVoipReportPdf } = require("../services/pdfReport");
const { logAudit } = require("../services/audit");
const { slugifyFilename } = require("../services/telegram");
const {
  isOriginAllowed,
  safeErrorMessage,
  registerUserSocket,
  logSecurityEvent,
} = require("../services/security");

const router = express.Router();

// Status atual em memória (contas SIP + fila tocando + chamada ativa + em espera)
router.get("/state", authRequired("operator"), (_req, res) => {
  res.json(voipEngine.getSnapshot());
});

router.post("/operator-status", authRequired("operator"), (req, res) => {
  const status = String(req.body?.status || "available");
  if (!["available", "break", "dnd"].includes(status)) {
    return res.status(400).json({ error: "Status inválido. Use available, break ou dnd." });
  }
  const snap = voipEngine.setOperatorStatus(status, req.user?.username || "Operador");
  res.json(snap);
});

router.post("/callers/mute", authRequired("operator"), (req, res) => {
  try {
    const callerId = String(req.body?.callerId || "").trim();
    const minutes = Math.min(60, Math.max(1, Number(req.body?.minutes) || 5));
    const label = String(req.body?.label || "").trim().slice(0, 80);
    if (!callerId) return res.status(400).json({ error: "Informe o ramal para silenciar." });
    res.json(voipEngine.muteCaller(callerId, minutes, label));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/callers/unmute", authRequired("operator"), (req, res) => {
  const callerId = String(req.body?.callerId || "").trim();
  if (!callerId) return res.status(400).json({ error: "Informe o ramal para liberar." });
  res.json(voipEngine.unmuteCaller(callerId));
});

// CRUD Contas SIP (sempre sem expor senha em texto puro)
router.get("/accounts", authRequired("operator"), async (_req, res) => {
  try {
    const r = await db.query(
      "SELECT id, label, partner, server, port, transport, username, auth_user, display_name, color, enabled, created_at FROM voip_accounts ORDER BY id ASC"
    );
    const runtimeById = new Map(voipEngine.getSnapshot().accounts.map((a) => [a.id, a]));
    const accounts = (r.rows || []).map((row) => {
      const rt = runtimeById.get(row.id);
      return {
        ...row,
        enabled: Boolean(row.enabled),
        regState: rt?.regState || (row.enabled ? "unregistered" : "disabled"),
        lastError: rt?.lastError || "",
        registeredAt: rt?.registeredAt || null,
      };
    });
    res.json({ accounts });
  } catch (err) {
    console.error("[VoIP] GET /accounts erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao listar contas SIP.") });
  }
});

router.post("/accounts", authRequired("admin"), async (req, res) => {
  const label = String(req.body?.label || "").trim().slice(0, 100);
  const partner = String(req.body?.partner || "").trim().slice(0, 100);
  const server = String(req.body?.server || "").trim().slice(0, 150);
  const port = Math.min(65535, Math.max(1, Number(req.body?.port) || 5060));
  const transport = ["UDP", "TCP"].includes(String(req.body?.transport || "UDP").toUpperCase())
    ? String(req.body?.transport || "UDP").toUpperCase()
    : "UDP";
  const username = String(req.body?.username || "").trim().slice(0, 100);
  const authUser = String(req.body?.auth_user || username).trim().slice(0, 100);
  const password = String(req.body?.password || "");
  const displayName = String(req.body?.display_name || label || username).trim().slice(0, 100);
  const color = /^#[0-9a-fA-F]{6}$/.test(String(req.body?.color || "")) ? req.body.color : "#10b981";
  const enabled = req.body?.enabled !== false;

  if (!label || !server || !username || !password) {
    return res.status(400).json({ error: "Informe nome/rótulo, servidor SIP, ramal/usuário e senha." });
  }

  try {
    const encPass = encryptSecret(password);
    const result = await db.query(
      `INSERT INTO voip_accounts (label, partner, server, port, transport, username, auth_user, password, display_name, color, enabled)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) RETURNING id`,
      [label, partner, server, port, transport, username, authUser, encPass, displayName, color, enabled]
    );
    await voipEngine.reloadAccountsFromDb();
    res.status(201).json({ id: result.rows[0]?.id, state: voipEngine.getSnapshot() });
  } catch (err) {
    console.error("[VoIP] POST /accounts erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao cadastrar conta SIP.") });
  }
});

router.put("/accounts/:id", authRequired("admin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "ID inválido." });

  try {
    const curRes = await db.query("SELECT * FROM voip_accounts WHERE id = $1", [id]);
    if (!curRes.rows?.length) return res.status(404).json({ error: "Conta SIP não encontrada." });
    const cur = curRes.rows[0];

    const label = req.body?.label !== undefined ? String(req.body.label).trim().slice(0, 100) : cur.label;
    const partner = req.body?.partner !== undefined ? String(req.body.partner).trim().slice(0, 100) : cur.partner;
    const server = req.body?.server !== undefined ? String(req.body.server).trim().slice(0, 150) : cur.server;
    const port = req.body?.port !== undefined ? Math.min(65535, Math.max(1, Number(req.body.port) || 5060)) : cur.port;
    const transport = req.body?.transport !== undefined && ["UDP", "TCP"].includes(String(req.body.transport).toUpperCase())
      ? String(req.body.transport).toUpperCase()
      : cur.transport;
    const username = req.body?.username !== undefined ? String(req.body.username).trim().slice(0, 100) : cur.username;
    const authUser = req.body?.auth_user !== undefined ? String(req.body.auth_user).trim().slice(0, 100) : cur.auth_user;
    const password = req.body?.password ? encryptSecret(String(req.body.password)) : cur.password;
    const displayName = req.body?.display_name !== undefined ? String(req.body.display_name).trim().slice(0, 100) : cur.display_name;
    const color = req.body?.color !== undefined && /^#[0-9a-fA-F]{6}$/.test(req.body.color) ? req.body.color : cur.color;
    const enabled = req.body?.enabled !== undefined ? Boolean(req.body.enabled) : Boolean(cur.enabled);

    await db.query(
      `UPDATE voip_accounts
       SET label=$1, partner=$2, server=$3, port=$4, transport=$5, username=$6, auth_user=$7, password=$8, display_name=$9, color=$10, enabled=$11
       WHERE id=$12`,
      [label, partner, server, port, transport, username, authUser, password, displayName, color, enabled, id]
    );
    await voipEngine.reloadAccountsFromDb();
    res.json({ ok: true, state: voipEngine.getSnapshot() });
  } catch (err) {
    console.error("[VoIP] PUT /accounts/:id erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao atualizar conta SIP.") });
  }
});

router.delete("/accounts/:id", authRequired("admin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "ID inválido." });
  try {
    await db.query("DELETE FROM voip_accounts WHERE id = $1", [id]);
    await voipEngine.reloadAccountsFromDb();
    res.json({ ok: true, state: voipEngine.getSnapshot() });
  } catch (err) {
    console.error("[VoIP] DELETE /accounts/:id erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao remover conta SIP.") });
  }
});

// Controles de Chamada
router.post("/dial", authRequired("operator"), async (req, res) => {
  try {
    const snap = await voipEngine.dialOut(req.body?.accountId, req.body?.target, req.user?.username);
    res.json(snap);
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/answer", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.answerCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/reject", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.rejectCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/hold", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.holdCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/resume", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.resumeCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/mute", authRequired("operator"), (req, res) => {
  try {
    res.json(voipEngine.setMute(decodeURIComponent(req.params.callId), Boolean(req.body?.muted)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/dtmf", authRequired("operator"), (req, res) => {
  try {
    res.json(voipEngine.sendDtmf(decodeURIComponent(req.params.callId), req.body?.digit));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/transfer", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.transferCall(decodeURIComponent(req.params.callId), req.body?.target));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/attended-transfer", authRequired("operator"), async (req, res) => {
  try {
    res.json(
      await voipEngine.attendedTransfer(
        decodeURIComponent(req.params.callId),
        String(req.body?.targetCallId || "")
      )
    );
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/note", authRequired("operator"), (req, res) => {
  voipEngine.setNote(decodeURIComponent(req.params.callId), req.body?.note);
  res.json({ ok: true });
});

router.post("/calls/:callId/disposition", authRequired("operator"), (req, res) => {
  try {
    res.json(voipEngine.setDisposition(decodeURIComponent(req.params.callId), req.body?.disposition));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/calls/:callId/assume", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.assumeAiCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.post("/auto-answer", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.setAutoAnswer(Boolean(req.body?.enabled)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

router.get("/ai-config", authRequired("operator"), (_req, res) => {
  const snap = voipEngine.getSnapshot();
  res.json({
    aiConfig: snap.aiConfig,
    autoAnswer: snap.autoAnswer,
    quickDirectory: snap.quickDirectory,
    voiceName: snap.aiVoiceName || "",
    voiceFallback: Boolean(snap.aiVoiceFallback),
    hasAudio: Boolean(voipEngine.aiGreetingPcm),
  });
});

router.put("/ai-config", authRequired("operator"), async (req, res) => {
  try {
    const snap = await voipEngine.updateAiConfig(req.body || {});
    res.json(snap);
  } catch (err) {
    res.status(400).json({ error: err.message || "Erro ao salvar configuração da IA." });
  }
});

router.post("/ai-config/audio", express.json({ limit: "8mb" }), authRequired("admin"), async (req, res) => {
  try {
    const raw = String(req.body?.wavBase64 || "").replace(/^data:audio\/[^;]+;base64,/, "").trim();
    if (!raw) return res.status(400).json({ error: "Envie um arquivo .WAV em base64." });
    const wavBuf = Buffer.from(raw, "base64");
    const snap = await voipEngine.setCustomAiWav(wavBuf);
    res.json(snap);
  } catch (err) {
    res.status(400).json({ error: err.message || "Arquivo .WAV inválido." });
  }
});

router.get("/ai-config/preview", authRequired("operator"), async (_req, res) => {
  try {
    const wavBuf = await voipEngine.getAiPreviewWav();
    res.setHeader("Content-Type", "audio/wav");
    res.setHeader("Cache-Control", "no-store");
    res.send(wavBuf);
  } catch (err) {
    console.error("[VoIP] GET /ai-config/preview erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao gerar prévia de áudio.") });
  }
});

router.post("/ai-config/test-groq", authRequired("operator"), async (req, res) => {
  try {
    const rawKey = String(req.body?.apiKey || "").trim();
    const keyToTest = rawKey || voipEngine.aiGroqApiKey;
    if (!keyToTest) {
      return res.status(400).json({ ok: false, error: "Informe ou salve uma chave API Groq primeiro." });
    }
    const result = await testGroqApiKey(keyToTest);
    return res.json(result);
  } catch (err) {
    return res.status(500).json({ ok: false, error: safeErrorMessage(err, "Erro ao testar chave Groq.") });
  }
});

router.put("/directory", authRequired("admin"), async (req, res) => {
  try {
    const snap = await voipEngine.updateQuickDirectory(req.body?.directory || []);
    res.json(snap);
  } catch (err) {
    res.status(400).json({ error: err.message || "Erro ao atualizar diretório rápido." });
  }
});

router.post("/calls/:callId/hangup", authRequired("operator"), async (req, res) => {
  try {
    res.json(await voipEngine.hangupCall(decodeURIComponent(req.params.callId)));
  } catch (err) {
    res.status(400).json({ error: err.message });
  }
});

// Histórico e Métricas
router.get("/history", authRequired("operator"), async (req, res) => {
  const limit = Math.min(300, Math.max(10, Number(req.query.limit) || 120));
  const days = Number(req.query.days) || 0;
  const condo = String(req.query.condo || "").trim();
  try {
    const where = [];
    const params = [];
    if (days > 0 && days <= 90) {
      params.push(new Date(Date.now() - days * 86400 * 1000));
      where.push(`ended_at >= $${params.length}`);
    }
    if (condo) {
      params.push(condo);
      where.push(`condo_name = $${params.length}`);
    }
    params.push(limit);
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const r = await db.query(
      `SELECT * FROM voip_call_logs ${whereSql} ORDER BY ended_at DESC LIMIT $${params.length}`,
      params
    );
    const logs = r.rows || [];
    const total = logs.length;
    const answeredList = logs.filter((l) => l.status === "answered" || l.status === "transferred");
    const answered = answeredList.length;
    const missed = total - answered;
    const viaAiCount = logs.filter((l) => Boolean(l.via_ai)).length;
    const slaOkCount = answeredList.filter((l) => Number(l.wait_seconds) <= 15).length;
    const slaPct = answered ? Math.round((slaOkCount / answered) * 100) : 100;
    const avgWaitSec = total ? Math.round(logs.reduce((s, l) => s + (Number(l.wait_seconds) || 0), 0) / total) : 0;
    const answeredLogs = logs.filter((l) => Number(l.duration_seconds) > 0);
    const avgDurationSec = answeredLogs.length
      ? Math.round(answeredLogs.reduce((s, l) => s + Number(l.duration_seconds), 0) / answeredLogs.length)
      : 0;
    const dispositions = {};
    for (const l of answeredList) {
      const k = l.disposition || "nao_tabulado";
      dispositions[k] = (dispositions[k] || 0) + 1;
    }

    const condosRes = await db.query(
      "SELECT DISTINCT condo_name FROM voip_call_logs WHERE condo_name <> '' ORDER BY condo_name ASC"
    ).catch(() => ({ rows: [] }));
    const condos = (condosRes.rows || []).map((row) => row.condo_name).filter(Boolean);

    res.json({
      logs,
      condos,
      metrics: { total, answered, missed, avgWaitSec, avgDurationSec, slaPct, viaAiCount, dispositions },
    });
  } catch (err) {
    console.error("[VoIP] GET /history erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao carregar histórico VoIP.") });
  }
});

// Exclusão individual de registro do histórico VoIP (apenas Admin)
router.delete("/history/:id", authRequired("admin"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) return res.status(400).json({ error: "ID inválido." });
  try {
    const r = await db.query("DELETE FROM voip_call_logs WHERE id = $1", [id]);
    await logAudit(req, "EXCLUIR_LOG_VOIP", `Chamada #${id}`, `Removidos: ${r.rowCount || 0}`);
    res.json({ ok: true, deleted: r.rowCount || 0 });
  } catch (err) {
    console.error("[VoIP] DELETE /history/:id erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao excluir registro do histórico.") });
  }
});

// Limpeza em lote do histórico VoIP (apenas Admin: all | missed | older)
router.delete("/history", authRequired("admin"), async (req, res) => {
  const scope = String(req.query.scope || req.body?.scope || "all").trim().toLowerCase();
  const days = Math.max(1, Math.min(365, Number(req.query.days || req.body?.days) || 30));
  const condo = String(req.query.condo || req.body?.condo || "").trim();

  if (!["all", "missed", "older"].includes(scope)) {
    return res.status(400).json({ error: "Escopo inválido. Use all, missed ou older." });
  }

  try {
    const where = [];
    const params = [];
    if (scope === "missed") {
      where.push("status NOT IN ('answered', 'transferred')");
    } else if (scope === "older") {
      params.push(new Date(Date.now() - days * 86400 * 1000));
      where.push(`ended_at < $${params.length}`);
    }
    if (condo) {
      params.push(condo);
      where.push(`condo_name = $${params.length}`);
    }
    const whereSql = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const r = await db.query(`DELETE FROM voip_call_logs ${whereSql}`, params);
    const deleted = r.rowCount || 0;
    await logAudit(
      req,
      "LIMPAR_HISTORICO_VOIP",
      condo || "Todos os condomínios",
      `Escopo: ${scope}${scope === "older" ? ` (>${days}d)` : ""} • ${deleted} apagado(s)`
    );
    res.json({ ok: true, deleted });
  } catch (err) {
    console.error("[VoIP] DELETE /history erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao limpar histórico VoIP.") });
  }
});

// Relatório PDF executivo para o síndico (SLA + IA + Tabulações)
router.get("/report/pdf", authRequired("operator"), async (req, res) => {
  const days = Math.min(90, Math.max(1, Number(req.query.days) || 7));
  const condo = String(req.query.condo || "").trim();
  try {
    const since = new Date(Date.now() - days * 86400 * 1000);
    const params = [since];
    let sql = "SELECT * FROM voip_call_logs WHERE ended_at >= $1";
    if (condo) {
      params.push(condo);
      sql += ` AND condo_name = $${params.length}`;
    }
    sql += " ORDER BY ended_at DESC LIMIT 500";
    const r = await db.query(sql, params);
    const appCfg = await getAppSettings(db);
    const pdfBuffer = await generateVoipReportPdf({
      logs: r.rows || [],
      periodLabel: days === 1 ? "Últimas 24h" : `Últimos ${days} dias`,
      scopeLabel: condo || "Todos os condomínios",
      companyName: appCfg.companyName,
      customLogoBase64: appCfg.companyLogoBase64 || "",
    });
    const slug = condo ? `-${slugifyFilename(condo)}` : "";
    res.setHeader("Content-Type", "application/pdf");
    res.setHeader("Content-Disposition", `attachment; filename="relatorio-voip${slug}.pdf"`);
    res.send(pdfBuffer);
  } catch (err) {
    console.error("[VoIP] GET /report/pdf erro:", err.message);
    res.status(500).json({ error: safeErrorMessage(err, "Erro ao gerar relatório PDF VoIP.") });
  }
});

// WebSocket local (/ws/voip) para eventos em tempo real + bridge de áudio PCM16 <-> RTP
function attachVoipWebSocket(httpServer) {
  const wss = new WebSocketServer({ noServer: true });
  const wsClients = new Set();

  const broadcastState = (snap) => {
    const payload = JSON.stringify({ type: "state", data: snap });
    for (const ws of wsClients) {
      if (ws.readyState === 1) {
        try {
          ws.send(payload);
        } catch { /* ignora */ }
      }
    }
  };

  voipEngine.on("state", broadcastState);

  httpServer.on("upgrade", async (req, socket, head) => {
    if (!req.url || !req.url.startsWith("/ws/voip")) return;
    let authUser = null;
    try {
      if (!isOriginAllowed(req.headers.origin, req)) {
        logSecurityEvent(
          db,
          null,
          "WS_ORIGEM_BLOQUEADA",
          "/ws/voip",
          `Origin rejeitada: ${String(req.headers.origin || "").slice(0, 120)}`,
          { notifyTelegram: true }
        ).catch(() => {});
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }

      const urlObj = new URL(req.url, "http://127.0.0.1");
      const token = (urlObj.searchParams.get("token") || "").trim();
      if (!token) {
        socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        socket.destroy();
        return;
      }

      const auth = await verifyJwtUser(token, "operator");
      if (!auth.ok) {
        const statusLine = auth.status === 403 ? "403 Forbidden" : "401 Unauthorized";
        socket.write(`HTTP/1.1 ${statusLine}\r\n\r\n`);
        socket.destroy();
        return;
      }
      if (!isLicenseActive() || !hasFeature("voip_center")) {
        socket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        socket.destroy();
        return;
      }
      authUser = auth.user;
    } catch {
      socket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
      socket.destroy();
      return;
    }

    wss.handleUpgrade(req, socket, head, (ws) => {
      ws._idpulseUserId = authUser?.id;
      wss.emit("connection", ws, req);
    });
  });

  wss.on("connection", (ws) => {
    ws._wantAudio = true;
    wsClients.add(ws);
    voipEngine.audioClients.add(ws);
    const unregister = ws._idpulseUserId != null
      ? registerUserSocket(ws._idpulseUserId, () => {
          try {
            ws.close(4001, "Sessão encerrada");
          } catch { /* ignora */ }
        })
      : () => {};

    ws.send(JSON.stringify({ type: "state", data: voipEngine.getSnapshot() }));

    ws.on("message", (data, isBinary) => {
      if (isBinary) {
        voipEngine.feedMicPcm(Buffer.isBuffer(data) ? data : Buffer.from(data));
      } else {
        try {
          const msg = JSON.parse(String(data));
          if (msg.type === "ping") ws.send(JSON.stringify({ type: "pong" }));
          else if (msg.type === "audio_role") ws._wantAudio = Boolean(msg.wantAudio);
        } catch { /* ignora */ }
      }
    });

    ws.on("close", () => {
      unregister();
      wsClients.delete(ws);
      voipEngine.audioClients.delete(ws);
    });
  });

  httpServer.on("close", () => {
    voipEngine.off("state", broadcastState);
    wss.close();
  });
}

router.attachVoipWebSocket = attachVoipWebSocket;

module.exports = router;
