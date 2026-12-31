import { getActiveServerUrl, getRelayOrigin, getToken, isCloudRelayDefault, isRelayUrl, normalizeBaseUrl } from "./storage";

export async function fetchRelayBases(originOverride) {
  const origin = (originOverride || getRelayOrigin() || "").replace(/\/+$/, "");
  if (!origin) return [];
  const res = await fetch(`${origin}/api/license/relay/bases`, { cache: "no-store" });
  if (!res.ok) return [];
  const data = await res.json().catch(() => ({}));
  return Array.isArray(data?.bases) ? data.bases : [];
}

let onUnauthorizedHandler = null;

export function setUnauthorizedHandler(fn) {
  onUnauthorizedHandler = typeof fn === "function" ? fn : null;
}

export function buildApiUrl(path, baseOverride) {
  const base = normalizeBaseUrl(baseOverride || getActiveServerUrl());
  const cleanPath = path.startsWith("/") ? path : `/${path}`;
  return `${base}${cleanPath}`;
}

export async function pingServer(baseOverride, timeoutMs = 4500) {
  const base = normalizeBaseUrl(baseOverride || getActiveServerUrl());
  if (!base) {
    return { ok: false, latencyMs: null, error: "Endereço inválido" };
  }
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = performance.now();
  try {
    const res = await fetch(`${base}/api/health`, {
      method: "GET",
      signal: ctrl.signal,
      cache: "no-store",
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - start));
    if (!res.ok) {
      return { ok: false, latencyMs, error: `HTTP ${res.status}` };
    }
    const data = await res.json().catch(() => ({}));
    return {
      ok: Boolean(data?.ok !== false),
      relay: Boolean(data?.relay),
      baseOnline: data?.baseOnline !== undefined ? Boolean(data.baseOnline) : true,
      lastSeenAt: data?.lastSeenAt || "",
      latencyMs,
      driver: data?.driver || "",
    };
  } catch (err) {
    const relay = isCloudRelayDefault() || isRelayUrl(base);
    return {
      ok: false,
      latencyMs: null,
      error: err?.name === "AbortError"
        ? (relay ? "Tempo esgotado (verifique sua internet)" : "Tempo esgotado (verifique Tailscale)")
        : "Servidor inacessível",
    };
  } finally {
    clearTimeout(timer);
  }
}

export async function apiRequest(path, options = {}) {
  const {
    method = "GET",
    body,
    baseUrl,
    token: tokenOverride,
    timeoutMs = 15000,
    skipAuthRedirect = false,
  } = options;

  const url = buildApiUrl(path, baseUrl);
  const token = tokenOverride !== undefined ? tokenOverride : getToken();
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  const start = performance.now();

  try {
    const res = await fetch(url, {
      method,
      headers,
      body: body !== undefined ? JSON.stringify(body) : undefined,
      signal: ctrl.signal,
      cache: "no-store",
    });
    const latencyMs = Math.max(1, Math.round(performance.now() - start));

    if (res.status === 401 && !skipAuthRedirect && onUnauthorizedHandler) {
      onUnauthorizedHandler();
    }

    const contentType = res.headers.get("content-type") || "";
    const payload = contentType.includes("application/json")
      ? await res.json().catch(() => ({}))
      : await res.text().catch(() => "");

    if (!res.ok) {
      const msg = (payload && typeof payload === "object" && payload.error)
        ? payload.error
        : `Erro HTTP ${res.status}`;
      const err = new Error(msg);
      err.status = res.status;
      err.code = (payload && typeof payload === "object" && payload.code) ? payload.code : "";
      err.data = payload;
      throw err;
    }

    return { data: payload, latencyMs };
  } catch (err) {
    const relay = isCloudRelayDefault() || isRelayUrl(url);
    if (err?.name === "AbortError") {
      const timeoutErr = new Error("Tempo esgotado ao conectar no servidor");
      timeoutErr.isNetwork = true;
      throw timeoutErr;
    }
    if (err instanceof TypeError) {
      const netErr = new Error(relay ? "Sem conexão com o servidor (verifique sua internet)" : "Sem conexão com o servidor (verifique o Tailscale)");
      netErr.isNetwork = true;
      throw netErr;
    }
    throw err;
  } finally {
    clearTimeout(timer);
  }
}

export async function downloadOrSharePdf({ path, method = "GET", body, filename, title }) {
  const url = buildApiUrl(path);
  const token = getToken();
  const headers = {};
  if (token) headers.Authorization = `Bearer ${token}`;
  if (body !== undefined) headers["Content-Type"] = "application/json";

  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  if (res.status === 401 && onUnauthorizedHandler) {
    onUnauthorizedHandler();
    throw new Error("Sessão expirada. Faça login novamente.");
  }
  if (!res.ok) {
    const errJson = await res.json().catch(() => null);
    throw new Error(errJson?.error || `Falha ao gerar PDF (HTTP ${res.status})`);
  }

  const blob = await res.blob();
  const safeName = filename || `idpulse_relatorio_${new Date().toISOString().slice(0, 10)}.pdf`;

  try {
    const file = new File([blob], safeName, { type: "application/pdf" });
    if (navigator.canShare && navigator.canShare({ files: [file] })) {
      await navigator.share({
        title: title || "Relatório ID Pulse",
        files: [file],
      });
      return { mode: "shared" };
    }
  } catch (err) {
    if (err?.name === "AbortError") return { mode: "cancelled" };
  }

  const objectUrl = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = objectUrl;
  a.download = safeName;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objectUrl), 1000);
  return { mode: "downloaded" };
}
