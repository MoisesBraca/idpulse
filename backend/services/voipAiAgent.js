const { pcm8kToWavBuffer } = require("./voipAiAudio");

const GROQ_BASE_URL = "https://api.groq.com/openai/v1";
const GROQ_WHISPER_MODEL = "whisper-large-v3-turbo";
const GROQ_CHAT_MODEL = "llama-3.1-8b-instant";

function maskApiKey(key) {
  const clean = String(key || "").trim();
  if (!clean) return "";
  if (clean.length < 10) return "****";
  return `${clean.slice(0, 4)}...${clean.slice(-4)}`;
}

function normalizeForMatch(text) {
  return String(text || "")
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase();
}

/**
 * Extração local de intenção, bloco e apartamento via regex (usada como fallback imediato se o LLM falhar).
 */
function extractCondoIntentRegex(transcript, condoName = "") {
  const raw = String(transcript || "").trim();
  const norm = normalizeForMatch(raw);

  let intent = "Solicitação";
  if (/\b(entrega|ifood|rappi|mercado livre|shopee|amazon|correios|encomenda|motoboy|pizza|lanche|farmacia|pedido|pacote|delivery|uber eats|99food)\b/.test(norm)) {
    intent = "Entrega";
  } else if (/\b(tecnico|manutencao|elevador|internet|fibra|eletricista|encanador|obra|pintura|prestador|servico|limpeza|ar condicionado|dedetizacao|conserto|instalacao)\b/.test(norm)) {
    intent = "Prestador";
  } else if (/\b(visita|visitar|visitante|amigo|parente|convidado|buscar|pegar|ver o|ver a)\b/.test(norm)) {
    intent = "Visitante";
  } else if (/\b(morador|esqueci|tag|controle|chave|sou do|sou da|moro no|moro na|fiquei trancado)\b/.test(norm)) {
    intent = "Morador";
  }

  const blocoMatch = raw.match(/\b(?:bloco|torre|edif[ií]cio)\s*([a-z0-9]{1,6})\b/i);
  const aptoMatch = raw.match(/\b(?:apartamento|apto\.?|ap\.?|casa|unidade|sala|lote)\s*(?:n[º°o.]?\s*)?([0-9]{1,5}[a-z]?)\b/i);

  const bloco = blocoMatch ? blocoMatch[1].toUpperCase() : "";
  const apto = aptoMatch ? aptoMatch[1].toUpperCase() : "";

  const destParts = [];
  if (bloco) destParts.push(`Bloco ${bloco}`);
  if (apto) destParts.push(`Apto ${apto}`);
  const dest = destParts.join(", ");

  const summary = dest
    ? `${intent} para ${dest}${condoName ? ` (${condoName})` : ""}`
    : `${intent}: ${raw.slice(0, 90)}`;

  const reply = dest
    ? `Entendido! Já avisei o operador sobre ${intent.toLowerCase()} para ${dest}. Por favor, aguarde um instante.`
    : "Entendido! Já passei sua solicitação para o operador. Por favor, aguarde um instante.";

  return {
    intent,
    visitorName: "",
    bloco,
    apto,
    summary: summary.slice(0, 180),
    reply: reply.slice(0, 240),
  };
}

/**
 * Transcreve áudio WAV 8kHz mono em PT-BR via Groq Whisper (cota gratuita).
 */
async function transcribeWavWithGroq(wavBuf, apiKey, { timeoutMs = 10000 } = {}) {
  const key = String(apiKey || "").trim();
  if (!key) throw new Error("Chave API Groq não configurada.");
  if (!Buffer.isBuffer(wavBuf) || wavBuf.length <= 44) {
    throw new Error("Áudio do visitante vazio.");
  }

  const form = new FormData();
  form.append("file", new Blob([wavBuf], { type: "audio/wav" }), "visitor.wav");
  form.append("model", GROQ_WHISPER_MODEL);
  form.append("language", "pt");
  form.append("temperature", "0");
  form.append(
    "prompt",
    "Portaria remota de condomínio no Brasil. Entrega, iFood, Mercado Livre, Shopee, visitante, prestador de serviço, morador, apartamento, bloco, torre, casa."
  );

  const res = await fetch(`${GROQ_BASE_URL}/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${key}` },
    body: form,
    signal: AbortSignal.timeout(timeoutMs),
  });

  if (!res.ok) {
    const errText = await res.text().catch(() => "");
    throw new Error(`Groq Whisper HTTP ${res.status}: ${errText.slice(0, 120)}`);
  }

  const data = await res.json();
  return String(data?.text || "").trim();
}

/**
 * Extrai campos estruturados (motivo, nome, bloco, apto, resumo e resposta educada) via Groq Llama.
 */
async function analyzeVisitorTranscriptWithGroq(transcript, condoName, apiKey, { timeoutMs = 8000 } = {}) {
  const fallback = extractCondoIntentRegex(transcript, condoName);
  const key = String(apiKey || "").trim();
  if (!key || !transcript) return fallback;

  const systemPrompt = [
    "Você é um assistente de portaria remota de condomínio brasileiro.",
    "Analise a fala do visitante e responda APENAS com um JSON válido no formato:",
    '{"intent":"Entrega|Visitante|Prestador|Morador|Outro","visitorName":"","bloco":"","apto":"","summary":"","reply":""}',
    "Regras:",
    "- intent: escolha a categoria mais precisa.",
    "- visitorName: primeiro nome se citado, senão vazio.",
    "- bloco: apenas código do bloco/torre (ex: B, 2), senão vazio.",
    "- apto: apenas número/letra do apto ou casa (ex: 304, 12A), senão vazio.",
    "- summary: resumo curto em português em 1 frase para o operador.",
    "- reply: resposta natural, curta e educada em português (máx. 2 frases) confirmando que já avisou o operador e pedindo para aguardar. Nunca diga que abriu o portão.",
  ].join("\n");

  try {
    const res = await fetch(`${GROQ_BASE_URL}/chat/completions`, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${key}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: GROQ_CHAT_MODEL,
        temperature: 0.1,
        max_tokens: 220,
        response_format: { type: "json_object" },
        messages: [
          { role: "system", content: systemPrompt },
          {
            role: "user",
            content: `Condomínio: ${condoName || "Portaria"}\nFala do visitante: "${transcript}"`,
          },
        ],
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });

    if (!res.ok) {
      return fallback;
    }
    const data = await res.json();
    const content = data?.choices?.[0]?.message?.content;
    if (!content) return fallback;
    const parsed = JSON.parse(content);

    const allowedIntents = new Set(["Entrega", "Visitante", "Prestador", "Morador", "Outro"]);
    const intent = allowedIntents.has(parsed.intent) ? parsed.intent : fallback.intent;
    const visitorName = String(parsed.visitorName || "").trim().slice(0, 60);
    const bloco = String(parsed.bloco || fallback.bloco || "").trim().toUpperCase().slice(0, 12);
    const apto = String(parsed.apto || fallback.apto || "").trim().toUpperCase().slice(0, 12);
    const summary = String(parsed.summary || fallback.summary || "").trim().slice(0, 180) || fallback.summary;
    const reply = String(parsed.reply || fallback.reply || "").trim().slice(0, 260) || fallback.reply;

    return { intent, visitorName, bloco, apto, summary, reply };
  } catch {
    return fallback;
  }
}

/**
 * Pipeline completo: PCM8k mono -> WAV -> Whisper -> Llama (fallback regex).
 */
async function processVisitorUtterance({ pcm8k, condoName = "", apiKey = "", ackFallbackText = "" }) {
  const wavBuf = pcm8kToWavBuffer(pcm8k);
  const transcript = await transcribeWavWithGroq(wavBuf, apiKey);
  if (!transcript) {
    throw new Error("Nenhuma fala compreendida no áudio.");
  }
  const analyzed = await analyzeVisitorTranscriptWithGroq(transcript, condoName, apiKey);
  return {
    transcript,
    intent: analyzed.intent || "Solicitação",
    visitorName: analyzed.visitorName || "",
    bloco: analyzed.bloco || "",
    apto: analyzed.apto || "",
    summary: analyzed.summary || transcript.slice(0, 120),
    reply: analyzed.reply || ackFallbackText || "Entendido! Já passei sua solicitação para o operador. Por favor, aguarde um instante.",
  };
}

/**
 * Testa uma chave API Groq listando modelos disponíveis (sem consumir cota de áudio/tokens).
 */
async function testGroqApiKey(apiKey) {
  const key = String(apiKey || "").trim();
  if (!key) return { ok: false, error: "Informe uma chave API Groq." };
  try {
    const res = await fetch(`${GROQ_BASE_URL}/models`, {
      method: "GET",
      headers: { Authorization: `Bearer ${key}` },
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) {
      return { ok: false, error: res.status === 401 ? "Chave API Groq inválida ou expirada." : `HTTP ${res.status}` };
    }
    const data = await res.json();
    const ids = new Set((data?.data || []).map((m) => String(m?.id || "")));
    return {
      ok: true,
      hasWhisper: ids.has(GROQ_WHISPER_MODEL),
      hasLlama: ids.has(GROQ_CHAT_MODEL),
    };
  } catch (err) {
    return { ok: false, error: err.message || "Falha ao conectar na API Groq." };
  }
}

module.exports = {
  GROQ_WHISPER_MODEL,
  GROQ_CHAT_MODEL,
  maskApiKey,
  extractCondoIntentRegex,
  transcribeWavWithGroq,
  analyzeVisitorTranscriptWithGroq,
  processVisitorUtterance,
  testGroqApiKey,
};
