const express = require("express");
const http = require("http");
const net = require("net");
const db = require("../db");
const { authRequired, verifyJwtUser } = require("../middleware/auth");
const {
  ensureRunning,
  registerStream,
  exchangeWebRtcSdp,
  removeStream,
  getRtspStatus,
} = require("../services/rtspBridge");
const { decryptSecret } = require("../services/secrets");
const {
  isOriginAllowed,
  safeErrorMessage,
  registerUserSocket,
  logSecurityEvent,
} = require("../services/security");

const router = express.Router();
const GO2RTC_PORT = Number(process.env.GO2RTC_PORT) || 1984;

function buildRtspUrl(device) {
  const custom = typeof device.rtsp_url === "string" ? device.rtsp_url.trim() : "";
  if (custom) return custom;
  const user = encodeURIComponent(device.login || "admin");
  const pass = encodeURIComponent(decryptSecret(device.senha) || "admin");
  return `rtsp://${user}:${pass}@${device.ip}:554/main_stream`;
}

// Permite token via query string (?token=...) para tags nativas <video src> e <img src>
function acceptQueryToken(req, res, next) {
  if (!req.headers.authorization && typeof req.query.token === "string" && req.query.token.trim()) {
    req.headers.authorization = `Bearer ${req.query.token.trim()}`;
  }
  next();
}

router.get("/status", authRequired("viewer"), (req, res) => {
  res.json(getRtspStatus());
});

// Snapshot JPEG leve sob demanda (ideal para 4G / Cloud Relay sem manter MJPEG infinito)
router.get("/snapshot/:deviceId", acceptQueryToken, authRequired("viewer"), async (req, res) => {
  const deviceId = Number(req.params.deviceId);
  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    return res.status(400).json({ error: "ID do dispositivo inválido" });
  }

  try {
    const devRes = await db.query(
      "SELECT id, name, type, ip, login, senha, rtsp_url FROM devices WHERE id = $1",
      [deviceId]
    );
    if (devRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }

    const device = devRes.rows[0];
    if (device.type === "vpn") {
      return res.status(400).json({ error: "Dispositivos VPN não possuem câmera RTSP" });
    }

    const rtspUrl = buildRtspUrl(device);
    const streamName = `dev_${device.id}`;
    await ensureRunning();
    await registerStream(streamName, rtspUrl);

    const upstreamReq = http.request(
      {
        hostname: "127.0.0.1",
        port: GO2RTC_PORT,
        path: `/api/frame.jpeg?src=${encodeURIComponent(streamName)}`,
        method: "GET",
        timeout: 6000,
      },
      (upstreamRes) => {
        const chunks = [];
        upstreamRes.on("data", (c) => chunks.push(c));
        upstreamRes.on("end", () => {
          if (res.headersSent) return;
          const buf = Buffer.concat(chunks);
          if (upstreamRes.statusCode >= 400 || buf.length === 0) {
            return res.status(502).json({ error: "Não foi possível capturar snapshot RTSP agora." });
          }
          res.setHeader("Content-Type", upstreamRes.headers["content-type"] || "image/jpeg");
          res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
          res.send(buf);
        });
      }
    );

    upstreamReq.on("timeout", () => {
      upstreamReq.destroy(new Error("timeout"));
    });
    upstreamReq.on("error", (err) => {
      console.error(`[RTSP] Erro snapshot dispositivo #${deviceId}:`, err.message);
      if (!res.headersSent) {
        res.status(502).json({ error: safeErrorMessage(err, "Falha ao capturar snapshot RTSP") });
      }
    });
    upstreamReq.end();
  } catch (err) {
    console.error(`[RTSP] Erro snapshot dispositivo #${deviceId}:`, err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: safeErrorMessage(err, "Falha ao capturar snapshot RTSP") });
    }
  }
});

router.post("/webrtc/:deviceId", authRequired("viewer"), async (req, res) => {
  const deviceId = Number(req.params.deviceId);
  const sdp = typeof req.body?.sdp === "string" ? req.body.sdp : "";
  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    return res.status(400).json({ error: "ID do dispositivo inválido" });
  }
  if (!sdp) {
    return res.status(400).json({ error: "SDP offer é obrigatório" });
  }

  try {
    const devRes = await db.query(
      "SELECT id, name, type, ip, login, senha, rtsp_url FROM devices WHERE id = $1",
      [deviceId]
    );
    if (devRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }

    const device = devRes.rows[0];
    if (device.type === "vpn") {
      return res.status(400).json({ error: "Dispositivos VPN não possuem câmera RTSP" });
    }

    const rtspUrl = buildRtspUrl(device);
    const streamName = `dev_${device.id}`;

    await registerStream(streamName, rtspUrl);
    const answerSdp = await exchangeWebRtcSdp(streamName, sdp);

    res.json({ type: "answer", sdp: answerSdp });
  } catch (err) {
    console.error(`[RTSP] Erro WebRTC dispositivo #${deviceId}:`, err.message);
    res.status(502).json({ error: safeErrorMessage(err, "Falha ao conectar ao vídeo RTSP da facial") });
  }
});

// Proxy HTTP (MP4/MSE ou MJPEG) pela própria porta 3001 — funciona em toda a rede sem abrir porta extra no Firewall
router.get("/stream/:deviceId", acceptQueryToken, authRequired("viewer"), async (req, res) => {
  const deviceId = Number(req.params.deviceId);
  const format = req.query.format === "mjpeg" ? "mjpeg" : "mp4";

  if (!Number.isInteger(deviceId) || deviceId <= 0) {
    return res.status(400).json({ error: "ID do dispositivo inválido" });
  }

  try {
    const devRes = await db.query(
      "SELECT id, name, type, ip, login, senha, rtsp_url FROM devices WHERE id = $1",
      [deviceId]
    );
    if (devRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }

    const device = devRes.rows[0];
    if (device.type === "vpn") {
      return res.status(400).json({ error: "Dispositivos VPN não possuem câmera RTSP" });
    }

    const rtspUrl = buildRtspUrl(device);
    const streamName = `dev_${device.id}`;
    await ensureRunning();
    await registerStream(streamName, rtspUrl);

    const upstreamPath = format === "mjpeg"
      ? `/api/stream.mjpeg?src=${encodeURIComponent(streamName)}`
      : `/api/stream.mp4?src=${encodeURIComponent(streamName)}`;

    const upstreamReq = http.request(
      {
        hostname: "127.0.0.1",
        port: GO2RTC_PORT,
        path: upstreamPath,
        method: "GET",
      },
      (upstreamRes) => {
        if (upstreamRes.statusCode >= 400) {
          let errBody = "";
          upstreamRes.on("data", (c) => (errBody += c));
          upstreamRes.on("end", () => {
            if (!res.headersSent) {
              res.status(upstreamRes.statusCode).send(errBody || "Erro no stream RTSP");
            }
          });
          return;
        }

        res.status(upstreamRes.statusCode || 200);
        if (upstreamRes.headers["content-type"]) {
          res.setHeader("Content-Type", upstreamRes.headers["content-type"]);
        }
        res.setHeader("Cache-Control", "no-store, no-cache, must-revalidate");
        res.setHeader("Connection", "keep-alive");

        upstreamRes.pipe(res);
      }
    );

    upstreamReq.on("error", (err) => {
      console.error(`[RTSP] Erro upstream HTTP dispositivo #${deviceId}:`, err.message);
      if (!res.headersSent) {
        res.status(502).json({ error: safeErrorMessage(err, "Erro ao conectar ao stream local") });
      } else {
        res.end();
      }
    });

    const cleanupUpstream = () => {
      if (!upstreamReq.destroyed) upstreamReq.destroy();
    };
    req.on("close", cleanupUpstream);
    res.on("close", cleanupUpstream);

    upstreamReq.end();
  } catch (err) {
    console.error(`[RTSP] Erro proxy HTTP (${format}) dispositivo #${deviceId}:`, err.message);
    if (!res.headersSent) {
      res.status(502).json({ error: safeErrorMessage(err, "Falha ao abrir stream HTTP") });
    }
  }
});

router.delete("/stream/:deviceId", authRequired("viewer"), async (req, res) => {
  const deviceId = Number(req.params.deviceId);
  if (Number.isInteger(deviceId) && deviceId > 0) {
    await removeStream(`dev_${deviceId}`);
  }
  res.json({ success: true });
});

function attachRtspWebSocketProxy(httpServer) {
  httpServer.on("upgrade", async (req, clientSocket, head) => {
    try {
      const urlObj = new URL(req.url, "http://localhost");
      const match = urlObj.pathname.match(/^\/api\/rtsp\/ws\/(\d+)$/);
      if (!match) return;

      const deviceId = Number(match[1]);
      if (!isOriginAllowed(req.headers.origin, req)) {
        logSecurityEvent(
          db,
          null,
          "WS_ORIGEM_BLOQUEADA",
          urlObj.pathname,
          `Origin rejeitada: ${String(req.headers.origin || "").slice(0, 120)}`,
          { notifyTelegram: true }
        ).catch(() => {});
        clientSocket.write("HTTP/1.1 403 Forbidden\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const token = (urlObj.searchParams.get("token") || "").trim();
      if (!token) {
        clientSocket.write("HTTP/1.1 401 Unauthorized\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const auth = await verifyJwtUser(token, "viewer");
      if (!auth.ok) {
        const statusLine = auth.status === 403 ? "403 Forbidden" : "401 Unauthorized";
        clientSocket.write(`HTTP/1.1 ${statusLine}\r\n\r\n`);
        clientSocket.destroy();
        return;
      }

      const devRes = await db.query(
        "SELECT id, type, ip, login, senha, rtsp_url FROM devices WHERE id = $1",
        [deviceId]
      );
      if (devRes.rows.length === 0 || devRes.rows[0].type === "vpn") {
        clientSocket.write("HTTP/1.1 404 Not Found\r\n\r\n");
        clientSocket.destroy();
        return;
      }

      const device = devRes.rows[0];
      const streamName = `dev_${device.id}`;
      await ensureRunning();
      await registerStream(streamName, buildRtspUrl(device));

      const upstream = net.connect(GO2RTC_PORT, "127.0.0.1", () => {
        const wsHeaders = [
          `GET /api/ws?src=${encodeURIComponent(streamName)} HTTP/1.1`,
          `Host: 127.0.0.1:${GO2RTC_PORT}`,
          "Upgrade: websocket",
          "Connection: Upgrade",
          `Sec-WebSocket-Key: ${req.headers["sec-websocket-key"] || ""}`,
          `Sec-WebSocket-Version: ${req.headers["sec-websocket-version"] || "13"}`,
          "",
          "",
        ].join("\r\n");

        upstream.write(wsHeaders);
        if (head && head.length > 0) upstream.write(head);
        upstream.pipe(clientSocket);
        clientSocket.pipe(upstream);
      });

      let unregister = () => {};
      const closeBoth = () => {
        unregister();
        if (!upstream.destroyed) upstream.destroy();
        if (!clientSocket.destroyed) clientSocket.destroy();
      };
      unregister = registerUserSocket(auth.user.id, closeBoth);
      upstream.on("error", closeBoth);
      clientSocket.on("error", closeBoth);
      upstream.on("close", closeBoth);
      clientSocket.on("close", closeBoth);
    } catch {
      if (!clientSocket.destroyed) {
        clientSocket.write("HTTP/1.1 500 Internal Server Error\r\n\r\n");
        clientSocket.destroy();
      }
    }
  });
}

router.attachRtspWebSocketProxy = attachRtspWebSocketProxy;

module.exports = router;
