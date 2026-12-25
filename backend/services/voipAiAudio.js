const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFile } = require("child_process");

const TARGET_SAMPLE_RATE = 8000;
const FRAME_SAMPLES = 160; // 20ms @ 8kHz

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
    const wave = (Math.sin(2 * Math.PI * 440 * t) * 0.55 + Math.sin(2 * Math.PI * 554.37 * t) * 0.45);
    const val = Math.round(wave * env * 3200);
    buf.writeInt16LE(Math.max(-32768, Math.min(32767, val)), i * 2);
  }
  return buf;
}

/**
 * Sintetiza texto em PT-BR usando System.Speech do Windows (zero API paga / zero custo mensal).
 * O texto é passado exclusivamente por variável de ambiente para evitar injeção de comando.
 */
function synthesizePtBrTtsToPcm8k(text) {
  const cleanText = String(text || "").trim().slice(0, 600);
  if (!cleanText || process.platform !== "win32") {
    return Promise.resolve({
      pcm: generateComfortChimePcm8k(),
      voiceName: "Tom de Espera (fallback)",
      fallback: true,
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
    const child = execFile(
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
            });
            return;
          }
          const wavBuf = fs.readFileSync(tmpPath);
          const pcm = parseWavToPcm8k(wavBuf);
          const voiceName = String(stdout || "").trim() || "Voz PT-BR (Windows)";
          resolve({ pcm, voiceName, fallback: false });
        } catch {
          resolve({
            pcm: generateComfortChimePcm8k(),
            voiceName: "Tom de Espera (fallback)",
            fallback: true,
          });
        } finally {
          try {
            if (fs.existsSync(tmpPath)) fs.unlinkSync(tmpPath);
          } catch { /* ignora */ }
        }
      }
    );
    if (child && typeof child.unref === "function") {
      // mantém referência limpa se o processo fechar antes do timeout
    }
  });
}

/**
 * Monta o ciclo completo de frames G.711 (160B / 20ms) para reprodução em espera pela IA:
 * [saudação] -> silêncio com chime suave a cada ~5s -> repete após repeatSec.
 */
function buildAiLoopFrames(greetingPcm, repeatSec, payloadType, pcm16ToG711Fn) {
  const safePcm = Buffer.isBuffer(greetingPcm) && greetingPcm.length >= 2
    ? greetingPcm
    : generateComfortChimePcm8k();

  const sampleCount = Math.floor(safePcm.length / 2);
  const paddedSamples = Math.ceil(sampleCount / FRAME_SAMPLES) * FRAME_SAMPLES;
  const paddedGreeting = Buffer.alloc(paddedSamples * 2);
  safePcm.copy(paddedGreeting, 0, 0, sampleCount * 2);

  const frames = [];
  for (let i = 0; i < paddedSamples; i += FRAME_SAMPLES) {
    const chunk = paddedGreeting.subarray(i * 2, (i + FRAME_SAMPLES) * 2);
    frames.push(pcm16ToG711Fn(chunk, payloadType));
  }
  const greetingFrameCount = frames.length;

  const targetTotalSec = Math.max(10, Math.min(60, Number(repeatSec) || 25));
  const minTotalFrames = targetTotalSec * 50; // 50 frames por segundo (20ms cada)
  const silenceFrame = pcm16ToG711Fn(Buffer.alloc(FRAME_SAMPLES * 2), payloadType);

  const chimePcm = generateComfortChimePcm8k();
  const chimeSamples = Math.floor(chimePcm.length / 2);
  const chimeFrames = [];
  for (let i = 0; i < chimeSamples; i += FRAME_SAMPLES) {
    const slice = Buffer.alloc(FRAME_SAMPLES * 2);
    const copyBytes = Math.min(FRAME_SAMPLES * 2, (chimeSamples - i) * 2);
    chimePcm.copy(slice, 0, i * 2, i * 2 + copyBytes);
    chimeFrames.push(pcm16ToG711Fn(slice, payloadType));
  }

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
  parseWavToPcm8k,
  pcm8kToWavBuffer,
  generateComfortChimePcm8k,
  synthesizePtBrTtsToPcm8k,
  buildAiLoopFrames,
};
