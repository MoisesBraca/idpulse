const KEYS = {
  profiles: "idpulse_m_profiles",
  activeUrl: "idpulse_m_active_url",
  token: "idpulse_m_token",
  user: "idpulse_m_user",
  theme: "idpulse_m_theme",
  confirmDoor: "idpulse_m_confirm_door",
  adminPanelUrl: "idpulse_m_admin_panel_url",
  relaySlug: "idpulse_m_relay_slug",
  snapshot: "idpulse_m_cached_snapshot",
  digifortCache: "idpulse_m_digifort_cache",
};

const DEFAULT_ADMIN_PANEL = "http://100.71.40.46:4000";
export const DEFAULT_CLOUD_RELAY_ORIGIN = "https://painel.taild919a9.ts.net";

function safeReadJson(key, fallback) {
  try {
    const raw = localStorage.getItem(key);
    return raw ? JSON.parse(raw) : fallback;
  } catch {
    return fallback;
  }
}

export function normalizeBaseUrl(raw) {
  if (!raw || typeof raw !== "string") return "";
  let s = raw.trim().replace(/\/+$/, "");
  if (!s) return "";
  if (!/^https?:\/\//i.test(s)) {
    s = `http://${s}`;
  }
  s = s.replace(/\/mobile(\/.*)?$/i, "");
  try {
    const parsed = new URL(s);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return "";
    // Preserva prefixo do Cloud Relay (/api/license/relay/<slug>) quando presente
    const relayMatch = parsed.pathname.match(/^(\/api\/license\/relay\/[^/]+)/i);
    if (relayMatch) {
      return `${parsed.protocol}//${parsed.host}${relayMatch[1].replace(/\/+$/, "")}`;
    }
    return `${parsed.protocol}//${parsed.host}`;
  } catch {
    return "";
  }
}

export function isNativeApp() {
  if (typeof window === "undefined") return false;
  if (window?.Capacitor?.isNativePlatform?.()) return true;
  if (window.location.protocol === "capacitor:") return true;
  if (
    window.location.hostname === "localhost" &&
    !window.location.pathname.startsWith("/mobile") &&
    !window.location.pathname.startsWith("/api/license/app") &&
    window.location.port === ""
  ) {
    return true;
  }
  return false;
}

export function isCloudRelayHosted() {
  if (typeof window === "undefined") return false;
  return window.location.pathname.startsWith("/api/license/app");
}

export function isCloudRelayDefault() {
  return isCloudRelayHosted() || isNativeApp();
}

export function isRelayUrl(url) {
  return /\/api\/license\/relay\/[^/]+/i.test(String(url || ""));
}

export function getRelayOrigin() {
  if (typeof window !== "undefined" && isCloudRelayHosted()) {
    return window.location.origin;
  }
  if (isNativeApp()) {
    return DEFAULT_CLOUD_RELAY_ORIGIN;
  }
  const saved = localStorage.getItem(KEYS.activeUrl) || "";
  const m = saved.match(/^(https?:\/\/[^/]+)/i);
  return m ? m[1] : DEFAULT_CLOUD_RELAY_ORIGIN;
}

export function getSavedRelaySlug() {
  return localStorage.getItem(KEYS.relaySlug) || "";
}

export function setSavedRelaySlug(slug) {
  const clean = String(slug || "").trim().toLowerCase();
  if (clean) localStorage.setItem(KEYS.relaySlug, clean);
  else localStorage.removeItem(KEYS.relaySlug);
  return clean;
}

export function buildRelayBaseUrl(slug, originOverride) {
  const origin = originOverride || getRelayOrigin();
  const cleanSlug = String(slug || "").trim().toLowerCase();
  if (!origin || !cleanSlug) return "";
  return `${origin}/api/license/relay/${cleanSlug}`;
}

export function isWebHostedOrigin() {
  if (typeof window === "undefined") return false;
  const proto = window.location.protocol;
  const host = window.location.hostname;
  if (proto !== "http:" && proto !== "https:") return false;
  if (host === "localhost" || host === "127.0.0.1") {
    return window.location.pathname.startsWith("/mobile");
  }
  return true;
}

export function getInitialProfiles() {
  const saved = safeReadJson(KEYS.profiles, null);
  if (Array.isArray(saved) && saved.length > 0) return saved;

  const list = [];
  if (isWebHostedOrigin()) {
    const origin = normalizeBaseUrl(window.location.origin);
    if (origin) {
      const isTs = origin.includes("100.") || origin.includes(".ts.net");
      list.push({
        id: "srv-origin",
        name: isTs ? "Tailscale (Atual)" : "Servidor Atual",
        url: origin,
        kind: isTs ? "tailscale" : "lan",
      });
    }
  }
  if (list.length === 0) {
    list.push({
      id: "srv-local",
      name: "Wi-Fi Local / Dev",
      url: "http://127.0.0.1:3001",
      kind: "lan",
    });
  }
  return list;
}

export function getProfiles() {
  return getInitialProfiles();
}

export function saveProfiles(profiles) {
  localStorage.setItem(KEYS.profiles, JSON.stringify(profiles));
}

export function getActiveServerUrl() {
  if (isCloudRelayDefault()) {
    const saved = normalizeBaseUrl(localStorage.getItem(KEYS.activeUrl) || "");
    if (saved && !isRelayUrl(saved) && isNativeApp()) {
      return saved;
    }
    const slug = getSavedRelaySlug();
    if (slug) return buildRelayBaseUrl(slug);
    if (saved && isRelayUrl(saved)) return saved;
    return "";
  }
  const saved = normalizeBaseUrl(localStorage.getItem(KEYS.activeUrl) || "");
  if (saved) return saved;
  const profiles = getInitialProfiles();
  return profiles[0]?.url || "";
}

export function setActiveServerUrl(url) {
  const clean = normalizeBaseUrl(url);
  if (clean) localStorage.setItem(KEYS.activeUrl, clean);
  return clean;
}

export function getToken() {
  return localStorage.getItem(KEYS.token) || "";
}

export function setToken(token) {
  if (token) localStorage.setItem(KEYS.token, token);
  else localStorage.removeItem(KEYS.token);
}

export function getCachedUser() {
  return safeReadJson(KEYS.user, null);
}

export function setCachedUser(user) {
  if (user) localStorage.setItem(KEYS.user, JSON.stringify(user));
  else localStorage.removeItem(KEYS.user);
}

export function clearSession() {
  localStorage.removeItem(KEYS.token);
  localStorage.removeItem(KEYS.user);
}

export function getTheme() {
  const t = localStorage.getItem(KEYS.theme);
  return t === "light" ? "light" : "dark";
}

export function setTheme(theme) {
  const valid = theme === "light" ? "light" : "dark";
  localStorage.setItem(KEYS.theme, valid);
  document.documentElement.dataset.theme = valid;
  return valid;
}

export function getConfirmDoor() {
  const raw = localStorage.getItem(KEYS.confirmDoor);
  return raw !== "false";
}

export function setConfirmDoor(enabled) {
  localStorage.setItem(KEYS.confirmDoor, enabled ? "true" : "false");
}

export function getAdminPanelUrl() {
  return normalizeBaseUrl(localStorage.getItem(KEYS.adminPanelUrl) || "") || DEFAULT_ADMIN_PANEL;
}

export function setAdminPanelUrl(url) {
  const clean = normalizeBaseUrl(url) || DEFAULT_ADMIN_PANEL;
  localStorage.setItem(KEYS.adminPanelUrl, clean);
  return clean;
}

export function getCachedSnapshot() {
  return safeReadJson(KEYS.snapshot, null);
}

export function setCachedSnapshot(data) {
  try {
    localStorage.setItem(
      KEYS.snapshot,
      JSON.stringify({ ...data, _cachedAt: new Date().toISOString() })
    );
  } catch {
    // quota full
  }
}

export function getDigifortCache() {
  return safeReadJson(KEYS.digifortCache, null);
}

export function setDigifortCache(data) {
  try {
    localStorage.setItem(KEYS.digifortCache, JSON.stringify(data));
  } catch {
    // quota full
  }
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = "";
  for (let i = 0; i < bytes.length; i++) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function fromBase64Url(b64u) {
  let b64 = b64u.replace(/-/g, "+").replace(/_/g, "/");
  while (b64.length % 4) b64 += "=";
  const bin = atob(b64);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

export function encodePairingCode(profile) {
  const payload = {
    name: String(profile.name || "ID Pulse").slice(0, 40),
    url: normalizeBaseUrl(profile.url),
    kind: profile.kind === "tailscale" || profile.kind === "tunnel" ? profile.kind : "lan",
  };
  return `idpulse-pair:${toBase64Url(JSON.stringify(payload))}`;
}

export function buildPairingLink(profile) {
  const url = normalizeBaseUrl(profile.url);
  if (!url) return "";
  const code = encodePairingCode(profile).replace(/^idpulse-pair:/, "");
  return `${url}/mobile/?pair=${encodeURIComponent(code)}`;
}

export function decodePairingInput(raw) {
  if (!raw || typeof raw !== "string") return null;
  let code = raw.trim();
  if (!code) return null;

  if (code.includes("pair=")) {
    try {
      const parsedUrl = new URL(code);
      code = parsedUrl.searchParams.get("pair") || "";
    } catch {
      const m = code.match(/[?&]pair=([^&#]+)/i);
      code = m ? decodeURIComponent(m[1]) : "";
    }
  } else if (code.startsWith("idpulse-pair:")) {
    code = code.slice("idpulse-pair:".length);
  } else if (/^https?:\/\//i.test(code)) {
    const clean = normalizeBaseUrl(code);
    if (!clean) return null;
    const isTs = clean.includes("100.") || clean.includes(".ts.net");
    return {
      name: isTs ? "Tailscale" : "Servidor",
      url: clean,
      kind: isTs ? "tailscale" : clean.startsWith("https://") ? "tunnel" : "lan",
    };
  }

  if (!code) return null;
  try {
    const json = JSON.parse(fromBase64Url(code));
    const clean = normalizeBaseUrl(json.url);
    if (!clean) return null;
    return {
      name: String(json.name || "ID Pulse").slice(0, 40),
      url: clean,
      kind: json.kind === "tailscale" || json.kind === "tunnel" ? json.kind : "lan",
    };
  } catch {
    return null;
  }
}

export function applyPairingFromLocation() {
  if (typeof window === "undefined") return null;
  const params = new URLSearchParams(window.location.search);
  const raw = params.get("pair");
  if (!raw) return null;
  const decoded = decodePairingInput(`idpulse-pair:${raw}`);
  if (!decoded) return null;

  const profiles = getProfiles();
  const existing = profiles.find((p) => normalizeBaseUrl(p.url) === decoded.url);
  if (!existing) {
    profiles.unshift({
      id: `srv-${Date.now()}`,
      name: decoded.name,
      url: decoded.url,
      kind: decoded.kind,
    });
    saveProfiles(profiles);
  }
  setActiveServerUrl(decoded.url);

  // Limpa o parâmetro da barra de endereço
  try {
    const cleanUrl = `${window.location.pathname}${window.location.hash}`;
    window.history.replaceState({}, "", cleanUrl);
  } catch {
    // ignore
  }
  return decoded;
}
