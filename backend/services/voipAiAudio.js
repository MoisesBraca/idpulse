const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFile } = require("child_process");
const WebSocket = require("ws");

const TARGET_SAMPLE_RATE = 8000;
const FRAME_SAMPLES = 160; // 20ms @ 8kHz

const EDGE_TTS_TOKEN = "6A5AA1D4EAFF4E9FB37E23D68491D6F4";
const EDGE_TTS_CHROMIUM_VERSION = "140.0.3485.14";
const EDGE_TTS_WSS_URL = `wss://api.msedgeservices.com/tts/cognitiveservices/websocket/v1?Ocp-Apim-Subscription-Key=${EDGE_TTS_TOKEN}`;

const EDGE_PT_BR_VOICES = {
  "pt-BR-FranciscaNeural": "Francisca (Neural PT-BR)",
  "pt-BR-AntonioNeural": "Antônio (Neural PT-BR)",
  "pt-BR-ThalitaMultilingualNeural": "Thalita (Neural PT-BR)",
};

const EDGE_SSML_VOICE_MAP = {
  "pt-BR-FranciscaNeural": "Microsoft Server Speech Text to Speech Voice (pt-BR, FranciscaNeural)",
  "pt-BR-AntonioNeural": "Microsoft Server Speech Text to Speech Voice (pt-BR, AntonioNeural)",
  "pt-BR-ThalitaMultilingualNeural": "Microsoft Server Speech Text to Speech Voice (pt-BR, ThalitaMultilingualNeural)",
};

let cachedDecoderModulePromise = null;
function loadMpg123Module() {
  if (!cachedDecoderModulePromise) {
    cachedDecoderModulePromise = import("mpg123-decoder");
  }
  return cachedDecoderModulePromise;
}

function escapeXml(str) {
  return String(str || "")
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function generateSecMsGec(skewSec = 0) {
  let ticks = Math.floor(Date.now() / 1000 + skewSec) + 11644473600;
  ticks -= ticks % 300;
  const ticks100ns = BigInt(ticks) * 10000000n;
  return crypto
    .createHash("sha256")
    .update(ticks100ns.toString() + EDGE_TTS_TOKEN)
    .digest("hex")
    .toUpperCase();
}

/**
 * Converte amostras Float32 [-1, 1] mono em qualquer taxa para PCM16 mono 8 kHz (Int16LE Buffer).
 */
function resampleFloat32ToPcm8k(floatSamples, inputSampleRate) {
  const totalInput = floatSamples ? floatSamples.length : 0;
  if (totalInput <= 0 || !Number.isFinite(inputSampleRate) || inputSampleRate <= 0) {
    throw new Error("Amostras de áudio inválidas para conversão.");
  }

  if (inputSampleRate === TARGET_SAMPLE_RATE) {
    const out = Buffer.allocUnsafe(totalInput * 2);
    for (let i = 0; i < totalInput; i++) {
      const s = Math.max(-1, Math.min(1, floatSamples[i]));
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(s * 32767))), i * 2);
    }
    return out;
  }

  const outFrames = Math.max(1, Math.floor((totalInput * TARGET_SAMPLE_RATE) / inputSampleRate));
  const out = Buffer.allocUnsafe(outFrames * 2);
  const ratio = inputSampleRate / TARGET_SAMPLE_RATE;

  for (let i = 0; i < outFrames; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(totalInput - 1, i0 + 1);
    const frac = srcIdx - i0;
    const sample = floatSamples[i0] + (floatSamples[i1] - floatSamples[i0]) * frac;
    const clamped = Math.max(-1, Math.min(1, sample));
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(clamped * 32767))), i * 2);
  }
  return out;
}

/**
 * Decodifica MP3 (ex.: saída 24kHz mono do Edge Neural TTS) para PCM16 mono 8 kHz usando WASM puro.
 */
async function decodeMp3ToPcm8k(mp3Buf) {
  if (!Buffer.isBuffer(mp3Buf) || mp3Buf.length === 0) {
    throw new Error("Buffer MP3 vazio.");
  }
  const { MPEGDecoder } = await loadMpg123Module();
  const decoder = new MPEGDecoder();
  await decoder.ready;
  try {
    const decoded = decoder.decode(new Uint8Array(mp3Buf));
    const channels = decoded?.channelData || [];
    const sr = Number(decoded?.sampleRate) || 24000;
    if (!channels.length || !channels[0]?.length) {
      throw new Error("Nenhum frame de áudio decodificado do MP3.");
    }
    let mono = channels[0];
    if (channels.length > 1) {
      const len = channels[0].length;
      mono = new Float32Array(len);
      for (let i = 0; i < len; i++) {
        let sum = 0;
        for (let ch = 0; ch < channels.length; ch++) {
          sum += channels[ch][i] || 0;
        }
        mono[i] = sum / channels.length;
      }
    }
    return resampleFloat32ToPcm8k(mono, sr);
  } finally {
    try {
      decoder.free();
    } catch { /* ignora */ }
  }
}

/**
 * Converte um arquivo WAV PCM (8-bit ou 16-bit, mono ou estéreo, 8k–48kHz)
 * para PCM16 mono 8 kHz (Int16LE Buffer).
 */
function parseWavToPcm8k(wavBuf) {
  if (!Buffer.isBuffer(wavBuf) || wavBuf.length < 44) {
    throw new Error("Arquivo WAV inválido ou muito curto.");
  }
  if (wavBuf.toString("ascii", 0, 4) !== "RIFF" || wavBuf.toString("ascii", 8, 12) !== "WAVE") {
    throw new Error("Cabeçalho RIFF/WAVE não encontrado.");
  }

  let offset = 12;
  let audioFormat = 0;
  let numChannels = 0;
  let sampleRate = 0;
  let bitsPerSample = 0;
  let dataStart = -1;
  let dataLen = 0;

  while (offset + 8 <= wavBuf.length) {
    const chunkId = wavBuf.toString("ascii", offset, offset + 4);
    const chunkSize = wavBuf.readUInt32LE(offset + 4);
    const payloadStart = offset + 8;

    if (chunkId === "fmt " && chunkSize >= 16 && payloadStart + 16 <= wavBuf.length) {
      audioFormat = wavBuf.readUInt16LE(payloadStart);
      numChannels = wavBuf.readUInt16LE(payloadStart + 2);
      sampleRate = wavBuf.readUInt32LE(payloadStart + 4);
      bitsPerSample = wavBuf.readUInt16LE(payloadStart + 14);
    } else if (chunkId === "data") {
      dataStart = payloadStart;
      dataLen = Math.min(chunkSize, wavBuf.length - payloadStart);
      break;
    }

    offset = payloadStart + chunkSize + (chunkSize % 2);
  }

  if (audioFormat !== 1) {
    throw new Error("Formato WAV não suportado. Use WAV PCM (não compactado).");
  }
  if (numChannels < 1 || numChannels > 2) {
    throw new Error("WAV deve ser mono ou estéreo.");
  }
  if (bitsPerSample !== 8 && bitsPerSample !== 16) {
    throw new Error("WAV deve ser PCM 8-bit ou 16-bit.");
  }
  if (sampleRate < 4000 || sampleRate > 96000) {
    throw new Error("Taxa de amostragem do WAV inválida.");
  }
  if (dataStart < 0 || dataLen <= 0) {
    throw new Error("Bloco de áudio (data) não encontrado no WAV.");
  }

  const bytesPerSample = bitsPerSample / 8;
  const frameSize = bytesPerSample * numChannels;
  const totalInputFrames = Math.floor(dataLen / frameSize);
  if (totalInputFrames <= 0) {
    throw new Error("WAV não contém amostras de áudio.");
  }

  const mono = new Float32Array(totalInputFrames);
  for (let i = 0; i < totalInputFrames; i++) {
    let sum = 0;
    const base = dataStart + i * frameSize;
    for (let ch = 0; ch < numChannels; ch++) {
      const pos = base + ch * bytesPerSample;
      if (bitsPerSample === 16) {
        sum += wavBuf.readInt16LE(pos);
      } else {
        sum += (wavBuf[pos] - 128) * 256;
      }
    }
    mono[i] = sum / numChannels;
  }

  if (sampleRate === TARGET_SAMPLE_RATE) {
    const out = Buffer.allocUnsafe(totalInputFrames * 2);
    for (let i = 0; i < totalInputFrames; i++) {
      out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(mono[i]))), i * 2);
    }
    return out;
  }

  const outFrames = Math.max(1, Math.floor((totalInputFrames * TARGET_SAMPLE_RATE) / sampleRate));
  const out = Buffer.allocUnsafe(outFrames * 2);
  const ratio = sampleRate / TARGET_SAMPLE_RATE;

  for (let i = 0; i < outFrames; i++) {
    const srcIdx = i * ratio;
    const i0 = Math.floor(srcIdx);
    const i1 = Math.min(totalInputFrames - 1, i0 + 1);
    const frac = srcIdx - i0;
    const sample = mono[i0] + (mono[i1] - mono[i0]) * frac;
    out.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(sample))), i * 2);
  }

  return out;
}

/**
 * Empacota PCM16 mono 8 kHz em um Buffer WAV válido (44 bytes RIFF/WAVE).
 */
function pcm8kToWavBuffer(pcmBuf) {
  const safePcm = Buffer.isBuffer(pcmBuf) ? pcmBuf : Buffer.alloc(0);
  const header = Buffer.alloc(44);
  const dataSize = safePcm.length;
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(36 + dataSize, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(16, 16); // fmt chunk size
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(TARGET_SAMPLE_RATE, 24);
  header.writeUInt32LE(TARGET_SAMPLE_RATE * 2, 28); // byteRate
  header.writeUInt16LE(2, 32); // blockAlign
  header.writeUInt16LE(16, 34); // bitsPerSample
  header.write("data", 36, "ascii");
  header.writeUInt32LE(dataSize, 40);
  return Buffer.concat([header, safePcm]);
}

/**
 * Gera um sinal suave de espera (chime duplo harmônico 440Hz + 554Hz, 0.35s @ 8kHz).
 */
function generateComfortChimePcm8k() {
  const totalSamples = Math.floor(TARGET_SAMPLE_RATE * 0.35);
  const buf = Buffer.allocUnsafe(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / TARGET_SAMPLE_RATE;
    const env = Math.sin(Math.PI * (i / totalSamples));
    const wave = Math.sin(2 * Math.PI * 440 * t) * 0.55 + Math.sin(2 * Math.PI * 554.37 * t) * 0.45;
    const val = Math.round(wave * env * 3200);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
  }
  return buf;
}

/**
 * Gera um bipe discreto (110ms @ 880Hz) para indicar ao visitante que pode falar.
 */
function generateListenBeepPcm8k() {
  const totalSamples = Math.floor(TARGET_SAMPLE_RATE * 0.11);
  const buf = Buffer.allocUnsafe(totalSamples * 2);
  for (let i = 0; i < totalSamples; i++) {
    const t = i / TARGET_SAMPLE_RATE;
    const env = Math.sin(Math.PI * (i / totalSamples));
    const val = Math.round(Math.sin(2 * Math.PI * 880 * t) * env * 2600);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
  }
  return buf;
}

/**
 * Calcula a amplitude RMS de um buffer PCM16LE (usado pelo VAD da escuta conversacional).
 */
function computePcm16Rms(pcmBuf) {
  if (!Buffer.isBuffer(pcmBuf) || pcmBuf.length < 2) return 0;
  const samples = Math.floor(pcmBuf.length / 2);
  let sumSq = 0;
  for (let i = 0; i < samples; i++) {
    const s = pcmBuf.readInt16LE(i * 2);
    sumSq += s * s;
  }
  return Math.sqrt(sumSq / samples);
}

/**
 * Fatia PCM16 mono 8kHz em frames G.711 de 20ms (160 amostras).
 */
function pcm16BufferToG711Frames(pcmBuf, payloadType, pcm16ToG711Fn) {
  if (!Buffer.isBuffer(pcmBuf) || pcmBuf.length < 2) return [];
  const sampleCount = Math.floor(pcmBuf.length / 2);
  const paddedSamples = Math.ceil(sampleCount / FRAME_SAMPLES) * FRAME_SAMPLES;
  const padded = Buffer.alloc(paddedSamples * 2);
  pcmBuf.copy(padded, 0, 0, sampleCount * 2);
  const frames = [];
  for (let i = 0; i < paddedSamples; i += FRAME_SAMPLES) {
    const chunk = padded.subarray(i * 2, (i + FRAME_SAMPLES) * 2);
    frames.push(pcm16ToG711Fn(chunk, payloadType));
  }
  return frames;
}

function fetchEdgeNeuralMp3(cleanText, voiceId, skewSec = 0, allowRetry = true) {
  const ssmlVoice = EDGE_SSML_VOICE_MAP[voiceId] || EDGE_SSML_VOICE_MAP["pt-BR-FranciscaNeural"];
  const connId = crypto.randomBytes(16).toString("hex");
  const url = `${EDGE_TTS_WSS_URL}&ConnectionId=${connId}&Sec-MS-GEC=${generateSecMsGec(skewSec)}&Sec-MS-GEC-Version=1-${EDGE_TTS_CHROMIUM_VERSION}`;

  return new Promise((resolve, reject) => {
    let settled = false;
    const chunks = [];
    const finish = (err, val) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      if (err) reject(err);
      else resolve(val);
    };

    const ws = new WebSocket(url, {
      headers: {
        Pragma: "no-cache",
        "Cache-Control": "no-cache",
        Origin: "chrome-extension://jdiccldimpdaibmpdkjnbmckianbfold",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 Edg/140.0.0.0",
        "Accept-Language": "en-US,en;q=0.9",
      },
    });

    const timer = setTimeout(() => {
      try { ws.close(); } catch { /* ignora */ }
      finish(new Error("Tempo esgotado no Edge Neural TTS."));
    }, 8000);

    ws.on("open", () => {
      const ts = new Date().toString();
      ws.send(
        `X-Timestamp:${ts}\r\nContent-Type:application/json; charset=utf-8\r\nPath:speech.config\r\n\r\n` +
        JSON.stringify({
          context: {
            synthesis: {
              audio: {
                metadataoptions: {
                  sentenceBoundaryEnabled: "false",
                  wordBoundaryEnabled: "false",
                },
                outputFormat: "audio-24khz-48kbitrate-mono-mp3",
              },
            },
          },
        })
      );
      const reqId = crypto.randomBytes(16).toString("hex");
      const ssml = `<speak version='1.0' xmlns='http://www.w3.org/2001/10/synthesis' xml:lang='pt-BR'><voice name='${ssmlVoice}'><prosody pitch='+0Hz' rate='+0%' volume='+0%'>${escapeXml(cleanText)}</prosody></voice></speak>`;
      ws.send(
        `X-RequestId:${reqId}\r\nContent-Type:application/ssml+xml\r\nX-Timestamp:${ts}Z\r\nPath:ssml\r\n\r\n${ssml}`
      );
    });

    ws.on("message", (data, isBin) => {
      if (isBin) {
        const buf = Buffer.isBuffer(data) ? data : Buffer.from(data);
        if (buf.length < 2) return;
        const hdrLen = buf.readUInt16BE(0);
        if (buf.length < 2 + hdrLen) return;
        const hdr = buf.subarray(2, 2 + hdrLen).toString("utf8");
        if (hdr.includes("Path:audio")) {
          const payload = buf.subarray(2 + hdrLen);
          if (payload.length > 0) chunks.push(payload);
        }
      } else {
        const txt = data.toString("utf8");
        if (txt.includes("Path:turn.end")) {
          try { ws.close(); } catch { /* ignora */ }
          const full = Buffer.concat(chunks);
          if (!full.length) {
            finish(new Error("Áudio vazio retornado pelo Edge Neural TTS."));
            return;
          }
          finish(null, full);
        }
      }
    });

    ws.on("unexpected-response", (_req, res) => {
      try { ws.close(); } catch { /* ignora */ }
      if (allowRetry && skewSec === 0 && res?.statusCode === 403 && res.headers?.date) {
        const serverSec = Math.floor(Date.parse(res.headers.date) / 1000);
        const localSec = Math.floor(Date.now() / 1000);
        if (Number.isFinite(serverSec)) {
          clearTimeout(timer);
          settled = true;
          fetchEdgeNeuralMp3(cleanText, voiceId, serverSec - localSec, false).then(resolve, reject);
          return;
        }
      }
      finish(new Error(`Edge Neural TTS HTTP ${res?.statusCode || "erro"}`));
    });

    ws.on("error", (err) => {
      finish(err);
    });

    ws.on("close", (code) => {
      if (!settled) {
        const full = Buffer.concat(chunks);
        if (full.length > 0) finish(null, full);
        else finish(new Error(`Edge Neural TTS encerrou (código ${code}).`));
      }
    });
  });
}

/**
 * Sintetiza texto em voz neural natural PT-BR (R$ 0) via Edge Read Aloud WSS -> WASM MP3 -> PCM 8kHz.
 */
async function synthesizeEdgeNeuralTtsToPcm8k(text, voiceId = "pt-BR-FranciscaNeural") {
  const cleanText = String(text || "").trim().slice(0, 600);
  if (!cleanText) {
    throw new Error("Texto vazio para síntese de voz.");
  }
  const safeVoice = EDGE_PT_BR_VOICES[voiceId] ? voiceId : "pt-BR-FranciscaNeural";
  const mp3Buf = await fetchEdgeNeuralMp3(cleanText, safeVoice, 0, true);
  const pcm = await decodeMp3ToPcm8k(mp3Buf);
  return {
    pcm,
    voiceName: EDGE_PT_BR_VOICES[safeVoice],
    fallback: false,
    engine: "edge_neural",
  };
}

/**
 * Sintetiza texto em PT-BR usando System.Speech do Windows (fallback offline gratuito).
 * O texto é passado exclusivamente por variável de ambiente para evitar injeção de comando.
 */
function synthesizePtBrTtsToPcm8k(text) {
  const cleanText = String(text || "").trim().slice(0, 600);
  if (!cleanText || process.platform !== "win32") {
    return Promise.resolve({
      pcm: generateComfortChimePcm8k(),
      voiceName: "Tom de Espera (fallback)",
      fallback: true,
      engine: "chime",
    });
  }

  const tmpPath = path.join(os.tmpdir(), `idpulse-tts-${Date.now()}-${Math.floor(Math.random() * 1e6)}.wav`);
  const psScript = [
    "$ErrorActionPreference = 'Stop'",
    "Add-Type -AssemblyName System.Speech",
    "$synth = New-Object System.Speech.Synthesis.SpeechSynthesizer",
    "try {",
    "  $voices = $synth.GetInstalledVoices()",
    "  $pt = $voices | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -match '^pt[-_]BR$' } | Select-Object -First 1",
    "  if (-not $pt) { $pt = $voices | Where-Object { $_.Enabled -and $_.VoiceInfo.Culture.Name -match '^pt' } | Select-Object -First 1 }",
    "  if ($pt) { $synth.SelectVoice($pt.VoiceInfo.Name) }",
    "  $synth.Rate = 0",
    "  $synth.Volume = 100",
    "  $synth.SetOutputToWaveFile($env:VOIP_TTS_OUT)",
    "  $synth.Speak($env:VOIP_TTS_TEXT)",
    "  $synth.SetOutputToNull()",
    "  Write-Output $synth.Voice.Name",
    "} finally {",
    "  $synth.Dispose()",
    "}",
  ].join("; ");

  return new Promise((resolve) => {
    execFile(
      "powershell.exe",
      ["-NoProfile", "-NonInteractive", "-Command", psScript],
      {
        timeout: 10000,
        windowsHide: true,
        env: {
          ...process.env,
          VOIP_TTS_TEXT: cleanText,
          VOIP_TTS_OUT: tmpPath,
        },
      },
      (err, stdout) => {
        try {
          if (err || !fs.existsSync(tmpPath)) {
            resolve({
              pcm: generateComfortChimePcm8k(),
              voiceName: "Tom de Espera (fallback)",
              fallback: true,
              engine: "chime",
            });
            return;
          }
          const wavBuf = fs.readFileSync(tmpPath);
          const pcm = parseWavToPcm8k(wavBuf);
          const voiceName = String(stdout || "").trim() || "Voz PT-BR (Windows)";
          resolve({ pcm, voiceName, fallback: false, engine: "windows" });
        } catch {
          resolve({
            pcm: generateComfortChimePcm8k(),
            voiceName: "Tom de Espera (fallback)",
            fallback: true,
            engine: "chime",
          });
        } finally {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch { /* ignora */ }
        }
      }
    );
  });
}

/**
 * Dispatcher de síntese: prefere Voz Neural PT-BR (Edge) com fallback automático para Windows -> chime.
 */
async function synthesizeAiSpeechToPcm8k(text, { audioSource = "neural", voiceId = "pt-BR-FranciscaNeural" } = {}) {
  if (audioSource === "windows") {
    return synthesizePtBrTtsToPcm8k(text);
  }
  try {
    return await synthesizeEdgeNeuralTtsToPcm8k(text, voiceId);
  } catch (err) {
    console.warn(`[VoIP AI] Edge Neural TTS indisponível (${err.message}); usando fallback local.`);
    return synthesizePtBrTtsToPcm8k(text);
  }
}

/**
 * Monta o ciclo completo de frames G.711 (160B / 20ms) para reprodução em espera pela IA:
 * [saudação] -> silêncio com chime suave a cada ~5s -> repete após repeatSec.
 */
function buildAiLoopFrames(greetingPcm, repeatSec, payloadType, pcm16ToG711Fn) {
  const safePcm = Buffer.isBuffer(greetingPcm) && greetingPcm.length >= 2
    ? greetingPcm
    : generateComfortChimePcm8k();

  const frames = pcm16BufferToG711Frames(safePcm, payloadType, pcm16ToG711Fn);
  const greetingFrameCount = frames.length;

  const targetTotalSec = Math.max(10, Math.min(60, Number(repeatSec) || 25));
  const minTotalFrames = targetTotalSec * 50; // 50 frames por segundo (20ms cada)
  const silenceFrame = pcm16ToG711Fn(Buffer.alloc(FRAME_SAMPLES * 2), payloadType);
  const chimeFrames = pcm16BufferToG711Frames(generateComfortChimePcm8k(), payloadType, pcm16ToG711Fn);

  let waitFramesAdded = 0;
  const chimeIntervalFrames = 250; // ~5s
  while (frames.length < minTotalFrames) {
    if (waitFramesAdded > 0 && waitFramesAdded % chimeIntervalFrames === 0 && frames.length + chimeFrames.length <= minTotalFrames) {
      for (const cf of chimeFrames) {
        frames.push(cf);
        waitFramesAdded++;
      }
    } else {
      frames.push(silenceFrame);
      waitFramesAdded++;
    }
  }

  return { frames, greetingFrameCount };
}

module.exports = {
  EDGE_PT_BR_VOICES,
  parseWavToPcm8k,
  pcm8kToWavBuffer,
  resampleFloat32ToPcm8k,
  decodeMp3ToPcm8k,
  generateComfortChimePcm8k,
  generateListenBeepPcm8k,
  computePcm16Rms,
  pcm16BufferToG711Frames,
  synthesizeEdgeNeuralTtsToPcm8k,
  synthesizePtBrTtsToPcm8k,
  synthesizeAiSpeechToPcm8k,
  buildAiLoopFrames,
};
