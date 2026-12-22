const { spawn } = require("child_process");
const path = require("path");
const fs = require("fs");
const os = require("os");
const http = require("http");

const GO2RTC_PORT = Number(process.env.GO2RTC_PORT) || 1984;
const GO2RTC_HOST = "127.0.0.1";

let proc = null;
let startPromise = null;

function resolveGo2rtcBinary() {
  const customBin = process.env.GO2RTC_BIN;
  if (customBin && fs.existsSync(customBin)) return customBin;

  const binName = process.platform === "win32" ? "go2rtc.exe" : "go2rtc";
  const rawPath = path.join(__dirname, "..", "bin", binName);
  const unpackedPath = rawPath.includes("app.asar") && !rawPath.includes("app.asar.unpacked")
    ? rawPath.replace("app.asar", "app.asar.unpacked")
    : null;

  // IMPORTANTE: No Electron empacotado, fs.existsSync() retorna true para app.asar,
  // mas o Windows só consegue executar binários em app.asar.unpacked!
  if (unpackedPath && fs.existsSync(unpackedPath)) {
    return unpackedPath;
  }
  if (!rawPath.includes("app.asar") && fs.existsSync(rawPath)) {
    return rawPath;
  }
  return null;
}

function httpRequest(method, urlPath, body = null, contentType = "text/plain") {
  return new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: GO2RTC_HOST,
        port: GO2RTC_PORT,
        path: urlPath,
        method,
        timeout: 8000,
        headers: body
          ? {
              "Content-Type": contentType,
              "Content-Length": Buffer.byteLength(body),
            }
          : {},
      },
      (res) => {
        let data = "";
        res.on("data", (chunk) => (data += chunk));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("error", reject);
    req.on("timeout", () => {
      req.destroy(new Error("Timeout ao comunicar com go2rtc"));
    });
    if (body) req.write(body);
    req.end();
  });
}

async function waitForApi(timeoutMs = 6000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await httpRequest("GET", "/api");
      if (res.status >= 200 && res.status < 500) return true;
    } catch {
      // still booting
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  return false;
}

async function ensureRunning() {
  if (proc && !proc.killed && proc.exitCode === null) {
    return true;
  }
  if (startPromise) return startPromise;

  startPromise = (async () => {
    // Verifica se já existe instância respondendo na porta (ex: reinício rápido)
    try {
      const ping = await httpRequest("GET", "/api");
      if (ping.status >= 200 && ping.status < 500) return true;
    } catch {
      // não está rodando ainda
    }

    const binPath = resolveGo2rtcBinary();
    if (!binPath) {
      throw new Error(
        `Binário go2rtc não encontrado em backend/bin/ para ${process.platform}. ` +
          "Defina GO2RTC_BIN com o caminho do binário do seu sistema."
      );
    }

    const cfgPath = path.join(os.tmpdir(), "idpulse-go2rtc.yaml");
    const yamlCfg = [
      "api:",
      `  listen: "${GO2RTC_HOST}:${GO2RTC_PORT}"`,
      "rtsp:",
      '  listen: ""',
      "webrtc:",
      '  listen: ":8555"',
      "log:",
      "  level: warn",
      "",
    ].join("\n");
    fs.writeFileSync(cfgPath, yamlCfg, "utf8");

    proc = spawn(binPath, ["-c", cfgPath], {
      windowsHide: true,
      stdio: ["ignore", "ignore", "pipe"],
    });

    let spawnErr = null;
    proc.on("error", (err) => {
      spawnErr = err;
      console.error("[go2rtc] Erro ao iniciar processo:", err.message);
      proc = null;
    });

    proc.stderr.on("data", (chunk) => {
      const msg = chunk.toString().trim();
      if (msg) console.warn("[go2rtc]", msg);
    });

    proc.on("exit", () => {
      proc = null;
    });

    const ready = await waitForApi(6000);
    if (!ready || spawnErr) {
      stopRtspBridge();
      throw new Error(spawnErr ? `Erro ao iniciar go2rtc: ${spawnErr.message}` : "go2rtc não respondeu a tempo na porta " + GO2RTC_PORT);
    }
    console.log(`[go2rtc] Ponte RTSP -> WebRTC ativa em http://${GO2RTC_HOST}:${GO2RTC_PORT}`);
    return true;
  })();

  try {
    return await startPromise;
  } finally {
    startPromise = null;
  }
}

async function registerStream(streamName, rtspUrl) {
  await ensureRunning();
  const q = `/api/streams?name=${encodeURIComponent(streamName)}&src=${encodeURIComponent(rtspUrl)}`;
  const res = await httpRequest("PUT", q);
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Falha ao registrar stream RTSP (${res.status}): ${res.body}`);
  }
}

async function exchangeWebRtcSdp(streamName, sdpOffer) {
  await ensureRunning();
  const q = `/api/webrtc?src=${encodeURIComponent(streamName)}`;
  const res = await httpRequest("POST", q, sdpOffer, "application/sdp");
  if (res.status < 200 || res.status >= 300) {
    throw new Error(`Falha WebRTC (${res.status}): ${res.body || "Verifique se o RTSP da facial está acessível"}`);
  }
  return res.body;
}

async function removeStream(streamName) {
  if (!proc || proc.killed || proc.exitCode !== null) return;
  try {
    await httpRequest("DELETE", `/api/streams?src=${encodeURIComponent(streamName)}`);
  } catch {
    // ignore cleanup error
  }
}

function stopRtspBridge() {
  if (proc && !proc.killed) {
    try {
      proc.kill("SIGTERM");
    } catch {
      // ignore
    }
  }
  proc = null;
}

function getRtspStatus() {
  return {
    binaryFound: Boolean(resolveGo2rtcBinary()),
    running: Boolean(proc && !proc.killed && proc.exitCode === null),
    port: GO2RTC_PORT,
  };
}

module.exports = {
  ensureRunning,
  registerStream,
  exchangeWebRtcSdp,
  removeStream,
  stopRtspBridge,
  getRtspStatus,
};
