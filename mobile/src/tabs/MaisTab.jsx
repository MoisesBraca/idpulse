import React, { useState } from "react";
import { ChevronRight, LogOut, Shield, Server, ExternalLink, Moon, Sun, Lock, ClipboardCheck } from "lucide-react";
import { downloadOrSharePdf, pingServer } from "../lib/api";
import { getAdminPanelUrl, isCloudRelayDefault, isRelayUrl, setAdminPanelUrl } from "../lib/storage";

export default function MaisTab({
  user,
  license,
  devicesCount,
  serverUrl,
  theme,
  onToggleTheme,
  confirmDoor,
  onToggleConfirmDoor,
  onOpenServerModal,
  onOpenPlantao,
  onLogout,
  showToast,
}) {
  const [busyReport, setBusyReport] = useState("");
  const [adminUrl, setAdminUrl] = useState(() => getAdminPanelUrl());
  const [editingAdminUrl, setEditingAdminUrl] = useState(false);
  const isAdmin = user?.role === "admin";
  const relayHosted = isCloudRelayDefault() || isRelayUrl(serverUrl);

  async function runReport(key, opts) {
    setBusyReport(key);
    try {
      const res = await downloadOrSharePdf(opts);
      if (res.mode === "shared") showToast("Relatório aberto para compartilhar!", "success");
      else if (res.mode === "downloaded") showToast("PDF baixado com sucesso!", "success");
    } catch (err) {
      showToast(err.message || "Falha ao gerar relatório", "danger");
    } finally {
      setBusyReport("");
    }
  }

  async function handlePing() {
    const res = await pingServer(serverUrl);
    if (!res.ok) {
      showToast(res.error || "Sem conexão com o servidor", "danger");
      return;
    }
    if (res.relay && !res.baseOnline) {
      showToast("Relay online, mas o PC da base está com WSS offline.", "warning");
      return;
    }
    showToast(`Túnel WSS / Backend OK (${res.latencyMs}ms)`, "success");
  }

  function handleSaveAdminUrl() {
    const saved = setAdminPanelUrl(adminUrl);
    setAdminUrl(saved);
    setEditingAdminUrl(false);
    showToast("URL da Central de Licenças salva", "success");
  }

  return (
    <div className="screen-scroll">
      <div>
        <h1 className="screen-title">Mais Opções</h1>
        <p className="screen-subtitle">
          {user?.name || user?.username} • Perfil {user?.role}
        </p>
      </div>

      {/* Operação */}
      {onOpenPlantao && (
        <div className="card-flush">
          <button
            type="button"
            className="row-btn"
            style={{ borderTop: 0 }}
            onClick={onOpenPlantao}
          >
            <div style={{ display: "flex", alignItems: "center", gap: 10 }}>
              <ClipboardCheck size={18} style={{ color: "var(--primary)" }} />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Troca de Plantão</div>
                <div className="muted" style={{ fontSize: 12 }}>Ocorrências, fotos e repasses</div>
              </div>
            </div>
            <ChevronRight size={17} className="muted" />
          </button>
        </div>
      )}

      {/* Relatórios 1-Toque */}
      <div className="card-flush">
        <div className="card-head">
          <span className="card-title">Relatórios 1-Toque (WhatsApp / PDF)</span>
        </div>
        <div>
          <button
            type="button"
            className="row-btn"
            disabled={busyReport === "final"}
            onClick={() =>
              runReport("final", {
                path: "/api/digifort/final-report-pdf",
                method: "POST",
                body: { liveCheck: false, includeDigifort: true, pingDvrs: false },
                filename: `relatorio_final_${new Date().toISOString().slice(0, 10)}.pdf`,
                title: "Relatório Final Acesso + CFTV",
              })
            }
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Relatório Final (Acesso + CFTV)</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {busyReport === "final" ? "Gerando PDF..." : "Unificado por condomínio"}
              </div>
            </div>
            <ChevronRight size={17} style={{ color: "var(--success)" }} />
          </button>

          <button
            type="button"
            className="row-btn"
            disabled={busyReport === "status"}
            onClick={() =>
              runReport("status", {
                path: "/api/events/status-report-pdf?liveCheck=false",
                method: "GET",
                filename: `equipamentos_status_${new Date().toISOString().slice(0, 10)}.pdf`,
                title: "Equipamentos & Status — ID Pulse",
              })
            }
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Equipamentos & Status</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {busyReport === "status" ? "Gerando PDF..." : "Lista rápida para técnico"}
              </div>
            </div>
            <ChevronRight size={17} style={{ color: "var(--success)" }} />
          </button>

          <button
            type="button"
            className="row-btn"
            disabled={busyReport === "peaks"}
            onClick={() =>
              runReport("peaks", {
                path: "/api/calls/report-pdf?days=7",
                method: "GET",
                filename: `picos_voip_7d_${new Date().toISOString().slice(0, 10)}.pdf`,
                title: "Picos VoIP (7 dias) — ID Pulse",
              })
            }
          >
            <div>
              <div style={{ fontSize: 13, fontWeight: 600 }}>Picos de Atendimento (7 dias)</div>
              <div className="muted" style={{ fontSize: 12 }}>
                {busyReport === "peaks" ? "Gerando PDF..." : "Resumo da Central VoIP"}
              </div>
            </div>
            <ChevronRight size={17} style={{ color: "var(--success)" }} />
          </button>
        </div>
      </div>

      {/* Segurança & Conexão */}
      <div className="card-flush">
        <div className="card-head">
          <span className="card-title">Segurança & Conexão</span>
        </div>
        <div style={{ padding: 14, display: "flex", flexDirection: "column", gap: 12 }}>
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              <Lock size={16} className="muted" />
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Trava 2ª etapa (Portas)</div>
                <div className="muted" style={{ fontSize: 12 }}>Evita abertura acidental</div>
              </div>
            </div>
            <button type="button" className={`toggle ${confirmDoor ? "on" : ""}`} onClick={onToggleConfirmDoor}>
              <span className="toggle-knob" />
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8 }}>
              {theme === "dark" ? <Moon size={16} className="muted" /> : <Sun size={16} className="muted" />}
              <div>
                <div style={{ fontSize: 13, fontWeight: 600 }}>Tema Visual</div>
                <div className="muted" style={{ fontSize: 12 }}>{theme === "dark" ? "Obsidian Dark" : "Claro"}</div>
              </div>
            </div>
            <button type="button" className="btn btn-sm" onClick={onToggleTheme}>
              Alternar
            </button>
          </div>

          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, paddingTop: 10, borderTop: "1px solid var(--border)" }}>
            <div style={{ minWidth: 0, display: "flex", alignItems: "center", gap: 8 }}>
              <Server size={16} className="muted" style={{ flexShrink: 0 }} />
              <div style={{ minWidth: 0 }}>
                <div style={{ fontSize: 13, fontWeight: 600 }}>
                  {relayHosted ? "Ponte Cloud Relay" : "Servidor Ativo"}
                </div>
                <div className="mono muted truncate" style={{ fontSize: 12 }}>{serverUrl}</div>
              </div>
            </div>
            {!relayHosted && (
              <button type="button" className="btn btn-sm" onClick={onOpenServerModal}>
                Trocar
              </button>
            )}
          </div>

          <button type="button" className="btn btn-full btn-sm" onClick={handlePing}>
            Testar Túnel WSS / Backend
          </button>
        </div>
      </div>

      {/* Modo Dono (somente Admin) */}
      {isAdmin ? (
        <div className="owner-card">
          <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
            <span style={{ fontSize: 13, fontWeight: 700, display: "flex", alignItems: "center", gap: 6 }}>
              <Shield size={16} style={{ color: "var(--primary)" }} />
              Modo Dono — Central de Licenças
            </span>
            <span className="badge badge-primary">Admin</span>
          </div>

          <div className="grid-2">
            <div className="stat-mini">
              <div className="muted" style={{ fontSize: 12 }}>Licença</div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>
                {license?.status === "active" ? "Ativa" : license?.status || "Local"}
              </div>
            </div>
            <div className="stat-mini">
              <div className="muted" style={{ fontSize: 12 }}>Dispositivos</div>
              <div style={{ fontSize: 15, fontWeight: 700 }}>{devicesCount}</div>
            </div>
          </div>

          {relayHosted ? (
            <p className="muted" style={{ margin: 0, fontSize: 12, lineHeight: 1.45 }}>
              O Painel Admin de Licenças (<code className="mono">:4000</code>) continua <strong>100% privado</strong> e inacessível pela internet pública. Use Tailscale apenas quando quiser gerir licenças.
            </p>
          ) : editingAdminUrl ? (
            <div style={{ display: "flex", gap: 6 }}>
              <input
                className="input mono"
                value={adminUrl}
                onChange={(e) => setAdminUrl(e.target.value)}
                style={{ fontSize: 12 }}
              />
              <button type="button" className="btn btn-sm btn-primary" onClick={handleSaveAdminUrl}>
                Salvar
              </button>
            </div>
          ) : (
            <div style={{ display: "flex", gap: 8 }}>
              <a
                href={adminUrl}
                target="_blank"
                rel="noreferrer"
                className="btn btn-primary btn-sm"
                style={{ flex: 1, textDecoration: "none" }}
              >
                <ExternalLink size={14} />
                Abrir Painel Privado
              </a>
              <button type="button" className="btn btn-sm" onClick={() => setEditingAdminUrl(true)}>
                URL
              </button>
            </div>
          )}
        </div>
      ) : (
        <div className="card" style={{ display: "flex", alignItems: "center", gap: 8, fontSize: 12 }} >
          <Lock size={15} className="muted" />
          <span className="muted">Modo Dono restrito ao administrador.</span>
        </div>
      )}

      <button type="button" className="btn btn-danger btn-full" onClick={onLogout}>
        <LogOut size={16} />
        Sair da Conta
      </button>
    </div>
  );
}
