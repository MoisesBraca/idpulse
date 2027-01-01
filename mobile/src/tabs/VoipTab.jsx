import React, { useCallback, useEffect, useState } from "react";
import { Phone, PhoneIncoming, PhoneMissed, RefreshCw } from "lucide-react";
import { apiRequest } from "../lib/api";

const DISP_LABELS = {
  entrega: "Entrega",
  visitante: "Visitante",
  prestador: "Prestador",
  morador: "Morador",
  emergencia: "Emergência",
  outro: "Outro",
};

function fmtTime(iso) {
  if (!iso) return "";
  try {
    return new Date(iso).toLocaleTimeString("pt-BR", { hour: "2-digit", minute: "2-digit" });
  } catch {
    return "";
  }
}

function fmtDur(sec) {
  const s = Math.max(0, Math.round(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, "0")}:${String(r).padStart(2, "0")}`;
}

export default function VoipTab({ connectionState }) {
  const [stateData, setStateData] = useState(null);
  const [historyData, setHistoryData] = useState(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [sRes, hRes] = await Promise.all([
        apiRequest("/api/voip/state"),
        apiRequest("/api/voip/history?days=1"),
      ]);
      setStateData(sRes.data || null);
      setHistoryData(hRes.data || null);
    } catch (err) {
      setError(
        err?.status === 403
          ? "Módulo Central VoIP não habilitado ou restrito para este perfil."
          : err?.message || "Não foi possível carregar dados da Central VoIP."
      );
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    load();
  }, [load, connectionState.online]);

  const accounts = Array.isArray(stateData?.accounts) ? stateData.accounts : [];
  const logs = Array.isArray(historyData?.logs) ? historyData.logs : [];
  const metrics = historyData?.metrics || {};
  const calls = Array.isArray(stateData?.calls) ? stateData.calls : [];
  const activeCall = calls.find((c) => c.callId === stateData?.activeCallId) || null;
  const ringingCalls = calls.filter((c) => c.state === "ringing");
  const aiHeldCalls = calls.filter((c) => c.state === "ai_held");
  const activeCount = activeCall ? 1 : 0;
  const ringingCount = ringingCalls.length;
  const liveCalls = [
    ...(activeCall ? [{ ...activeCall, _liveLabel: "Ativa", _liveCls: "badge-success" }] : []),
    ...aiHeldCalls.map((c) => ({ ...c, _liveLabel: c.aiPhase === "listening" ? "IA ouvindo" : c.aiPhase === "processing" ? "IA analisando" : "Retida IA", _liveCls: "badge-primary" })),
    ...ringingCalls.map((c) => ({ ...c, _liveLabel: "Tocando", _liveCls: "badge-warning" })),
  ];

  return (
    <div className="screen-scroll">
      <div className="screen-header">
        <div>
          <h1 className="screen-title">Central VoIP</h1>
          <p className="screen-subtitle">Contas SIP, SLA do dia e chamadas recentes</p>
        </div>
        <button type="button" className="btn btn-sm" onClick={load} disabled={loading} aria-label="Atualizar VoIP">
          <RefreshCw size={14} className={loading ? "spin" : ""} />
        </button>
      </div>

      {error ? (
        <div className="card">
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>{error}</p>
        </div>
      ) : (
        <>
          {/* Contas SIP */}
          <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
              <span className="card-title">Contas SIP</span>
              <span className="badge badge-primary">
                {accounts.filter((a) => a.regState === "registered").length}/{accounts.length} reg.
              </span>
            </div>
            {accounts.length === 0 ? (
              <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                Nenhuma conta SIP cadastrada nesta estação.
              </p>
            ) : (
              <div className="grid-2">
                {accounts.map((acc) => {
                  const ok = acc.regState === "registered";
                  return (
                    <div key={acc.id} className="stat-mini" style={{ display: "flex", flexDirection: "column", gap: 5 }}>
                      <div className="truncate" style={{ fontSize: 12.5, fontWeight: 600 }}>
                        {acc.label || acc.username}
                      </div>
                      <div className="mono muted truncate" style={{ fontSize: 11.5 }}>
                        {acc.username}
                      </div>
                      <span
                        className={`badge ${ok ? "badge-success" : "badge-danger"}`}
                        style={{ alignSelf: "flex-start" }}
                      >
                        <span className={`dot ${ok ? "dot-success dot-live" : "dot-danger"}`} />
                        {ok ? "Registrada" : "Offline"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>

          {/* Chamadas em Andamento / Retidas IA */}
          {liveCalls.length > 0 && (
            <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
                <span className="card-title">Em Andamento agora</span>
                <span className="badge badge-primary">{liveCalls.length}</span>
              </div>
              {liveCalls.map((c) => (
                <div key={c.callId} className="stat-mini" style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span className="truncate" style={{ fontSize: 13, fontWeight: 600 }}>
                      {c.condoName || c.callerId || "Chamada"}
                    </span>
                    <span className={`badge ${c._liveCls}`}>{c._liveLabel}</span>
                  </div>
                  <div className="muted" style={{ fontSize: 11.5 }}>
                    {c.deviceName || "Ramal"} • R.{c.callerId || "—"}
                  </div>
                  {c.aiSummary && (
                    <div style={{ display: "flex", flexDirection: "column", gap: 4 }}>
                      <div style={{ display: "flex", flexWrap: "wrap", gap: 4 }}>
                        {c.aiSummary.intent && <span className="badge badge-success">{c.aiSummary.intent}</span>}
                        {c.aiSummary.bloco && <span className="badge badge-primary">Bl. {c.aiSummary.bloco}</span>}
                        {c.aiSummary.apto && <span className="badge badge-primary">Ap. {c.aiSummary.apto}</span>}
                      </div>
                      {c.aiSummary.transcript && (
                        <div style={{ fontSize: 12, color: "var(--text)", fontStyle: "italic" }}>
                          “{c.aiSummary.transcript}”
                        </div>
                      )}
                    </div>
                  )}
                </div>
              ))}
            </div>
          )}

          {/* SLA & KPIs do dia */}
          <div className="kpi-grid">
            <div className="kpi-card">
              <div className="kpi-top">
                <span>SLA Hoje</span>
                <span className={`dot ${(metrics.slaPct ?? 100) >= 90 ? "dot-success" : "dot-warning"}`} />
              </div>
              <div className="kpi-val">{metrics.total ? `${Math.round(metrics.slaPct ?? 0)}%` : "—"}</div>
              <div className="kpi-foot">{metrics.total || 0} chamada(s) hoje</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span>Espera Média</span>
                <PhoneIncoming size={14} style={{ color: "var(--primary)" }} />
              </div>
              <div className="kpi-val">{metrics.total ? `${Math.round(metrics.avgWaitSec ?? 0)}s` : "—"}</div>
              <div className="kpi-foot">
                {activeCount > 0 || ringingCount > 0 || aiHeldCalls.length > 0
                  ? `${activeCount} ativa • ${ringingCount} tocando${aiHeldCalls.length ? ` • ${aiHeldCalls.length} IA` : ""}`
                  : "Fila livre agora"}
              </div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span>Atendidas</span>
                <Phone size={14} style={{ color: "var(--success)" }} />
              </div>
              <div className="kpi-val">{metrics.answered ?? 0}</div>
              <div className="kpi-foot">Duração média {fmtDur(metrics.avgDurationSec)}</div>
            </div>

            <div className="kpi-card">
              <div className="kpi-top">
                <span>Perdidas</span>
                <PhoneMissed size={14} style={{ color: "var(--danger)" }} />
              </div>
              <div className="kpi-val">{metrics.missed ?? 0}</div>
              <div className="kpi-foot">
                {metrics.viaAiCount ? `${metrics.viaAiCount} pré-atend. IA` : "Sem pré-atend. IA"}
              </div>
            </div>
          </div>

          {/* Últimas Chamadas */}
          <div className="card-flush">
            <div className="card-head">
              <span className="card-title">Últimas Chamadas (24h)</span>
              <span className="badge badge-muted">{logs.length}</span>
            </div>
            {logs.length === 0 ? (
              <div style={{ padding: 14 }}>
                <p className="muted" style={{ margin: 0, fontSize: 12 }}>
                  Nenhuma chamada registrada nas últimas 24 horas.
                </p>
              </div>
            ) : (
              <div>
                {logs.slice(0, 15).map((l) => {
                  const answered = l.status === "answered" || l.status === "transferred";
                  const disp = DISP_LABELS[l.disposition] || l.disposition || "";
                  return (
                    <div key={l.id} className="row-btn" style={{ cursor: "default" }}>
                      <div style={{ minWidth: 0 }}>
                        <div className="truncate" style={{ fontSize: 13, fontWeight: 600 }}>
                          {l.via_ai && (
                            <span className="badge badge-primary" style={{ marginRight: 6, fontSize: 10, padding: "1px 5px" }}>
                              IA
                            </span>
                          )}
                          {l.condo_name || l.caller_name || l.caller_id || "Desconhecido"}
                        </div>
                        <div className="muted truncate" style={{ fontSize: 12 }}>
                          {fmtTime(l.ended_at || l.started_at)}
                          {l.operator_name ? ` • ${l.operator_name}` : ""}
                          {disp ? ` • ${disp}` : ""}
                        </div>
                      </div>
                      <span className={`badge ${answered ? "badge-success" : "badge-danger"}`}>
                        {answered ? fmtDur(l.duration_seconds ?? l.duration_sec) : "Perdida"}
                      </span>
                    </div>
                  );
                })}
              </div>
            )}
          </div>
        </>
      )}
    </div>
  );
}
