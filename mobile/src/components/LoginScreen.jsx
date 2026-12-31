import React, { useState, useEffect } from "react";
import { Activity, Server, ShieldCheck, KeyRound, Eye, EyeOff, RefreshCw } from "lucide-react";
import { apiRequest, fetchRelayBases, pingServer } from "../lib/api";
import {
  buildRelayBaseUrl,
  DEFAULT_CLOUD_RELAY_ORIGIN,
  getRelayOrigin,
  isCloudRelayDefault,
  isNativeApp,
  isRelayUrl,
  setSavedRelaySlug,
} from "../lib/storage";

export default function LoginScreen({
  serverUrl,
  serverProfile,
  onSelectRelayBase,
  onOpenServerModal,
  onLoginSuccess,
  showToast,
}) {
  const relayDefault = isCloudRelayDefault();
  const relayMode = relayDefault || isRelayUrl(serverUrl);
  const relayHostLabel = (() => {
    try {
      return new URL(getRelayOrigin() || DEFAULT_CLOUD_RELAY_ORIGIN).host;
    } catch {
      return "painel.taild919a9.ts.net";
    }
  })();
  const [relayBases, setRelayBases] = useState([]);
  const [loadingBases, setLoadingBases] = useState(false);
  const [username, setUsername] = useState("");
  const [password, setPassword] = useState("");
  const [showPass, setShowPass] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [health, setHealth] = useState({ checked: false, ok: false, baseOnline: true, latencyMs: null });

  // Troca obrigatória de senha
  const [pendingAuth, setPendingAuth] = useState(null);
  const [newPassword, setNewPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");

  async function checkHealth(url) {
    if (!url) {
      setHealth({ checked: true, ok: false, baseOnline: false, latencyMs: null });
      return;
    }
    const res = await pingServer(url);
    setHealth({
      checked: true,
      ok: res.ok,
      baseOnline: res.baseOnline !== false,
      latencyMs: res.latencyMs,
      error: res.error,
    });
  }

  async function loadBases() {
    setLoadingBases(true);
    try {
      const bases = await fetchRelayBases();
      setRelayBases(bases);
      if (bases.length > 0) {
        const matchesCurrent = bases.some((b) => buildRelayBaseUrl(b.slug) === serverUrl);
        if (!serverUrl || !matchesCurrent) {
          const preferred = bases.find((b) => b.online) || bases[0];
          const url = buildRelayBaseUrl(preferred.slug);
          setSavedRelaySlug(preferred.slug);
          onSelectRelayBase?.(url, preferred);
        }
      }
    } finally {
      setLoadingBases(false);
    }
  }

  useEffect(() => {
    if (!relayDefault) return;
    loadBases();
  }, []); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    checkHealth(serverUrl);
  }, [serverUrl]);

  async function handleLogin(e) {
    e.preventDefault();
    setError("");
    if (!username.trim() || !password) {
      setError("Informe usuário e senha.");
      return;
    }
    setLoading(true);
    try {
      const { data } = await apiRequest("/api/login", {
        method: "POST",
        body: { username: username.trim(), password },
        baseUrl: serverUrl,
        token: "",
        skipAuthRedirect: true,
      });
      if (data?.user?.mustChangePassword) {
        setPendingAuth({ token: data.token, user: data.user, currentPassword: password });
        setLoading(false);
        return;
      }
      onLoginSuccess(data.token, data.user);
    } catch (err) {
      setError(err.message || "Falha ao autenticar.");
    } finally {
      setLoading(false);
    }
  }

  async function handleChangePassword(e) {
    e.preventDefault();
    setError("");
    if (newPassword.length < 8) {
      setError("A nova senha deve ter pelo menos 8 caracteres.");
      return;
    }
    if (newPassword !== confirmPassword) {
      setError("As senhas não conferem.");
      return;
    }
    setLoading(true);
    try {
      const { data } = await apiRequest("/api/me/password", {
        method: "POST",
        baseUrl: serverUrl,
        token: pendingAuth.token,
        skipAuthRedirect: true,
        body: {
          currentPassword: pendingAuth.currentPassword,
          newPassword,
        },
      });
      showToast?.("Senha atualizada com sucesso", "success");
      onLoginSuccess(data.token, data.user);
    } catch (err) {
      setError(err.message || "Não foi possível alterar a senha.");
    } finally {
      setLoading(false);
    }
  }

  const badgeClass = !health.checked
    ? "badge-muted"
    : !health.ok
      ? "badge-danger"
      : !health.baseOnline
        ? "badge-warning"
        : "badge-success";

  return (
    <div className="login-wrap">
      <div style={{ display: "flex", alignItems: "center", gap: 12 }}>
        <div className="brand-mark brand-mark-full" aria-hidden="true">
          <svg width="28" height="28" viewBox="0 0 128 128" fill="none">
            <path d="M18 68h20l12-34 16 62 14-40 10 12h20" stroke="#ffffff" strokeWidth="11" strokeLinecap="round" strokeLinejoin="round" />
          </svg>
        </div>
        <div>
          <h1 className="screen-title">ID Pulse Mobile</h1>
          <p className="screen-subtitle">
            {relayMode ? "Login Zero-Config • Cloud Relay WSS" : "Operação em campo via Tailscale"}
          </p>
        </div>
      </div>

      {relayDefault ? (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Bases disponíveis (HTTPS)</div>
              <div className="mono muted truncate" style={{ fontSize: 12 }}>
                {relayHostLabel}
              </div>
            </div>
            <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
              <span className={`badge ${badgeClass}`}>
                <span
                  className={`dot ${
                    !health.checked ? "dot-primary" : !health.ok ? "dot-danger" : !health.baseOnline ? "dot-warning" : "dot-success dot-live"
                  }`}
                />
                {!health.checked ? "..." : !health.ok ? "Offline" : !health.baseOnline ? "Base OFF" : `${health.latencyMs}ms`}
              </span>
              <button
                type="button"
                className="btn btn-sm"
                onClick={loadBases}
                disabled={loadingBases}
                aria-label="Atualizar bases"
                style={{ padding: "5px 8px" }}
              >
                <RefreshCw size={13} className={loadingBases ? "spin" : ""} />
              </button>
            </div>
          </div>

          {loadingBases && relayBases.length === 0 ? (
            <div className="muted" style={{ fontSize: 12, padding: "6px 0" }}>
              Buscando bases liberadas no Relay...
            </div>
          ) : relayBases.length === 0 ? (
            <div className="muted" style={{ fontSize: 12, padding: "6px 0" }}>
              Nenhuma base com Cloud Relay liberado.
            </div>
          ) : (
            <div className="base-card-list">
              {relayBases.map((b) => {
                const url = buildRelayBaseUrl(b.slug);
                const selected = url === serverUrl;
                return (
                  <button
                    key={b.slug}
                    type="button"
                    className={`base-card ${selected ? "active" : ""}`}
                    onClick={() => {
                      setSavedRelaySlug(b.slug);
                      onSelectRelayBase?.(url, b);
                    }}
                  >
                    <div style={{ minWidth: 0, textAlign: "left" }}>
                      <div className="truncate" style={{ fontSize: 13, fontWeight: 600 }}>
                        {b.name}
                      </div>
                      <div className="mono muted truncate" style={{ fontSize: 11.5 }}>
                        {b.hostname || "Aguardando ativação"}
                      </div>
                    </div>
                    <span className={`badge ${b.online ? "badge-success" : "badge-warning"}`} style={{ flexShrink: 0 }}>
                      <span className={`dot ${b.online ? "dot-success dot-live" : "dot-warning"}`} />
                      {b.online ? "Online" : "Base OFF"}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
          {isNativeApp() && (
            <button
              type="button"
              onClick={onOpenServerModal}
              style={{
                background: "transparent",
                border: 0,
                color: "var(--muted-foreground, var(--text-muted))",
                fontSize: 12,
                textDecoration: "underline",
                padding: 0,
                cursor: "pointer",
                alignSelf: "flex-end",
              }}
            >
              Usar servidor local / LAN
            </button>
          )}
        </div>
      ) : (
        <button
          type="button"
          className="card"
          onClick={onOpenServerModal}
          style={{
            textAlign: "left",
            cursor: "pointer",
            display: "flex",
            alignItems: "center",
            justifyContent: "space-between",
            gap: 10,
            color: "inherit",
            fontFamily: "inherit",
          }}
        >
          <div style={{ display: "flex", alignItems: "center", gap: 10, minWidth: 0 }}>
            <Server size={18} style={{ color: "var(--primary)", flexShrink: 0 }} />
            <div style={{ minWidth: 0 }}>
              <div style={{ fontSize: 13, fontWeight: 600 }} className="truncate">
                {serverProfile?.name || "Servidor ID Pulse"}
              </div>
              <div className="mono muted truncate" style={{ fontSize: 12 }}>
                {serverUrl || "Não configurado"}
              </div>
            </div>
          </div>
          <span className={`badge ${badgeClass}`}>
            <span
              className={`dot ${
                !health.checked ? "dot-primary" : health.ok ? "dot-success dot-live" : "dot-danger"
              }`}
            />
            {!health.checked ? "..." : health.ok ? `${health.latencyMs}ms` : "Offline"}
          </span>
        </button>
      )}

      {!pendingAuth ? (
        <form className="card" onSubmit={handleLogin} style={{ display: "flex", flexDirection: "column", gap: 13 }}>
          <div className="field">
            <label htmlFor="login-user">Usuário</label>
            <input
              id="login-user"
              className="input"
              autoComplete="username"
              value={username}
              onChange={(e) => setUsername(e.target.value)}
              placeholder="admin ou seu usuário"
            />
          </div>

          <div className="field">
            <label htmlFor="login-pass">Senha</label>
            <div style={{ position: "relative" }}>
              <input
                id="login-pass"
                className="input"
                type={showPass ? "text" : "password"}
                autoComplete="current-password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Digite sua senha"
                style={{ paddingRight: 42 }}
              />
              <button
                type="button"
                onClick={() => setShowPass((v) => !v)}
                aria-label="Mostrar senha"
                style={{
                  position: "absolute",
                  right: 6,
                  top: "50%",
                  transform: "translateY(-50%)",
                  background: "transparent",
                  border: 0,
                  color: "var(--text-muted)",
                  padding: 6,
                  cursor: "pointer",
                }}
              >
                {showPass ? <EyeOff size={18} /> : <Eye size={18} />}
              </button>
            </div>
          </div>

          {error && (
            <div className="badge badge-danger" style={{ borderRadius: 10, padding: "8px 10px", whiteSpace: "normal" }}>
              {error}
            </div>
          )}

          <button className="btn btn-primary btn-full" type="submit" disabled={loading}>
            <ShieldCheck size={17} />
            {loading ? "Conectando..." : "Entrar no ID Pulse"}
          </button>

          <button
            type="button"
            className="btn btn-sm btn-full"
            onClick={() => checkHealth(serverUrl)}
          >
            <RefreshCw size={14} />
            Testar conexão com o servidor
          </button>
        </form>
      ) : (
        <form className="card" onSubmit={handleChangePassword} style={{ display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
            <KeyRound size={18} style={{ color: "var(--warning)" }} />
            <div style={{ fontWeight: 700, fontSize: 14 }}>Troca obrigatória de senha</div>
          </div>
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            Sua conta está usando a senha padrão. Crie uma nova senha forte (mínimo 8 caracteres).
          </p>
          <div className="field">
            <label htmlFor="new-pass">Nova senha</label>
            <input
              id="new-pass"
              className="input"
              type="password"
              value={newPassword}
              onChange={(e) => setNewPassword(e.target.value)}
            />
          </div>
          <div className="field">
            <label htmlFor="conf-pass">Confirmar nova senha</label>
            <input
              id="conf-pass"
              className="input"
              type="password"
              value={confirmPassword}
              onChange={(e) => setConfirmPassword(e.target.value)}
            />
          </div>
          {error && (
            <div className="badge badge-danger" style={{ borderRadius: 10, padding: "8px 10px", whiteSpace: "normal" }}>
              {error}
            </div>
          )}
          <button className="btn btn-primary btn-full" type="submit" disabled={loading}>
            {loading ? "Salvando..." : "Atualizar senha e entrar"}
          </button>
        </form>
      )}

      <p className="muted" style={{ textAlign: "center", fontSize: 12, margin: 0 }}>
        {relayMode
          ? "Sem IP, sem porta e sem VPN • Túnel WSS autenticado por licença"
          : "Sessão protegida por JWT 24h • Zero portas abertas via Tailscale ACL"}
      </p>
    </div>
  );
}
