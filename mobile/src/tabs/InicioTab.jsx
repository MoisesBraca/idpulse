import React, { useMemo, useState, useEffect } from "react";
import { RefreshCw, DoorOpen, AlertTriangle, ClipboardCheck, Phone } from "lucide-react";
import { classifyOutageReason, formatOfflineSince, isDeviceFailing } from "../lib/format";
import { apiRequest } from "../lib/api";

export default function InicioTab({
  user,
  condos,
  devices,
  partners,
  digifortSummary,
  connectionState,
  relayBases = [],
  activeBaseSlug = "",
  onSwitchRelayBase,
  onNavigateTab,
  onOpenServerModal,
  onSelectDevice,
  onRefreshData,
  refreshing,
}) {
  const [partnerFilter, setPartnerFilter] = useState("Todos");
  const [callsStats, setCallsStats] = useState(null);
  const [selectedHour, setSelectedHour] = useState(null);

  useEffect(() => {
    let active = true;
    apiRequest("/api/calls/stats?days=1")
      .then(({ data }) => {
        if (!active) return;
        setCallsStats(data);
        if (data?.peakHour?.hour != null) setSelectedHour(data.peakHour.hour);
      })
      .catch(() => {});
    return () => { active = false; };
  }, [connectionState.online]);

  const partnerOptions = useMemo(() => {
    const names = new Set();
    for (const p of partners || []) {
      if (p?.name) names.add(p.name);
    }
    for (const c of condos || []) {
      if (c?.partner && c.partner.trim()) names.add(c.partner.trim());
    }
    return ["Todos", ...Array.from(names).sort((a, b) => a.localeCompare(b, "pt-BR"))];
  }, [partners, condos]);

  const { filteredCondos, filteredDevices, vpnDownSet } = useMemo(() => {
    const fc = condos.filter(
      (c) => partnerFilter === "Todos" || String(c.partner || "").trim() === partnerFilter
    );
    const idSet = new Set(fc.map((c) => c.id));
    const fd = devices.filter((d) => idSet.has(d.condo_id));
    const downSet = new Set(
      fd.filter((d) => d.type === "vpn" && d.status === "offline").map((d) => d.condo_id)
    );
    return { filteredCondos: fc, filteredDevices: fd, vpnDownSet: downSet };
  }, [condos, devices, partnerFilter]);

  const condoMap = useMemo(() => new Map(condos.map((c) => [c.id, c])), [condos]);

  const faciais = filteredDevices.filter((d) => d.type === "facial" || d.type === "centralizadora");
  const httpOk = faciais.filter((d) => d.status !== "offline").length;
  const sipMonitored = filteredDevices.filter((d) => d.type === "facial" && d.sip_enabled);
  const sipOk = sipMonitored.filter((d) => d.sip_registered === true).length;
  const vpns = filteredDevices.filter((d) => d.type === "vpn");
  const vpnsOk = vpns.filter((d) => d.status !== "offline").length;
  const outages = filteredDevices.filter(isDeviceFailing);
  const totalMonitored = filteredDevices.length;
  const healthyCount = Math.max(0, totalMonitored - outages.length);
  const healthPct = totalMonitored > 0 ? Math.round((healthyCount / totalMonitored) * 1000) / 10 : 100;

  // Últimas 12 horas ou janela com mais movimento
  const hourBars = useMemo(() => {
    const arr = Array.isArray(callsStats?.byHour) ? callsStats.byHour : [];
    if (arr.length === 0) return [];
    const nowHr = new Date().getHours();
    const slice = [];
    for (let i = 11; i >= 0; i--) {
      const hr = (nowHr - i + 24) % 24;
      const found = arr.find((x) => Number(x.hour) === hr);
      slice.push({ hour: hr, count: Number(found?.count || 0) });
    }
    return slice;
  }, [callsStats]);

  const maxBar = Math.max(1, ...hourBars.map((b) => b.count));
  const activeBar = hourBars.find((b) => b.hour === selectedHour) || hourBars[hourBars.length - 1];

  const connBadgeClass = connectionState.relayBlocked
    ? "badge-danger"
    : connectionState.online
      ? connectionState.kind === "lan"
        ? "badge-primary"
        : "badge-success"
      : connectionState.kind === "relay"
        ? "badge-warning"
        : "badge-danger";

  return (
    <div className="screen-scroll">
      <div className="screen-header">
        <div style={{ minWidth: 0 }}>
          {relayBases.length > 1 && onSwitchRelayBase ? (
            <select
              className="quick-base-select"
              aria-label="Trocar base ativa"
              value={activeBaseSlug}
              onChange={(e) => onSwitchRelayBase(e.target.value)}
            >
              {relayBases.map((b) => (
                <option key={b.slug} value={b.slug}>
                  {b.name}{b.online ? " • ON" : " • OFF"}
                </option>
              ))}
            </select>
          ) : (
            <h1 className="screen-title">ID Pulse NOC</h1>
          )}
          <p className="screen-subtitle">
            {user?.role === "admin" ? "Admin • Visão Global" : user?.role === "operator" ? "Operador • Campo" : "Visualizador"}
          </p>
        </div>
        <div style={{ display: "flex", alignItems: "center", gap: 6 }}>
          <button type="button" className="btn btn-sm" onClick={onRefreshData} aria-label="Atualizar">
            <RefreshCw size={14} className={refreshing ? "spin" : ""} />
          </button>
          <button type="button" className={`badge badge-btn ${connBadgeClass}`} onClick={onOpenServerModal}>
            <span
              className={`dot ${
                connectionState.relayBlocked
                  ? "dot-danger"
                  : connectionState.online
                    ? connectionState.kind === "lan"
                      ? "dot-primary dot-live"
                      : "dot-success dot-live"
                    : connectionState.kind === "relay"
                      ? "dot-warning"
                      : "dot-danger"
              }`}
            />
            {connectionState.relayBlocked
              ? "Bloqueado"
              : connectionState.online
                ? connectionState.label
                : connectionState.kind === "relay"
                  ? "Base OFF"
                  : "Offline"}
            {connectionState.online && connectionState.latencyMs != null && (
              <span style={{ fontVariantNumeric: "tabular-nums" }}>{connectionState.latencyMs}ms</span>
            )}
          </button>
        </div>
      </div>

      {/* Filtro por Parceiro */}
      <div className="pill-strip">
        {partnerOptions.map((p) => (
          <button
            key={p}
            type="button"
            className={`pill-btn ${partnerFilter === p ? "active" : ""}`}
            onClick={() => setPartnerFilter(p)}
          >
            {p}
          </button>
        ))}
      </div>

      {/* Hero Saúde Geral */}
      <div className="hero-health">
        <div className="hero-health-top">
          <div>
            <div className="muted" style={{ fontSize: 12 }}>Saúde Geral da Operação</div>
            <div className="hero-pct">{healthPct.toFixed(1)}%</div>
          </div>
          <button
            type="button"
            className={`badge badge-btn ${outages.length > 0 ? "badge-danger" : "badge-success"}`}
            onClick={() => onNavigateTab?.("acessos", outages.length > 0 ? "offline" : "all")}
          >
            {outages.length > 0 ? `${outages.length} queda(s) →` : "Operação OK"}
          </button>
        </div>
        <div className="progress-track">
          <div
            className="progress-fill"
            style={{
              width: `${Math.max(4, healthPct)}%`,
              background: healthPct >= 95 ? "var(--success)" : healthPct >= 85 ? "var(--warning)" : "var(--danger)",
            }}
          />
        </div>
        <div className="muted" style={{ fontSize: 12 }}>
          {healthyCount}/{totalMonitored} dispositivo(s) estáveis em {filteredCondos.length} condomínio(s)
        </div>
      </div>

      {/* 4 Ações Rápidas */}
      <div className="qa-grid">
        <button type="button" className="qa-btn" onClick={() => onNavigateTab?.("acessos", "online")}>
          <span className="qa-ico qa-pri"><DoorOpen size={16} /></span>
          <span>Portas</span>
        </button>
        <button type="button" className="qa-btn" onClick={() => onNavigateTab?.("acessos", "offline")}>
          <span className="qa-ico qa-err"><AlertTriangle size={16} /></span>
          <span>Quedas</span>
        </button>
        <button type="button" className="qa-btn" onClick={() => onNavigateTab?.("plantao")}>
          <span className="qa-ico qa-ok"><ClipboardCheck size={16} /></span>
          <span>Plantão</span>
        </button>
        <button type="button" className="qa-btn" onClick={() => onNavigateTab?.("voip")}>
          <span className="qa-ico qa-warn"><Phone size={16} /></span>
          <span>VoIP</span>
        </button>
      </div>

      {/* 4 KPIs */}
      <div className="kpi-grid">
        <div className="kpi-card">
          <div className="kpi-top">
            <span>Faciais HTTP</span>
            <span className={`dot ${httpOk === faciais.length ? "dot-success" : "dot-danger"}`} />
          </div>
          <div className="kpi-val">{httpOk}/{faciais.length}</div>
          <div className="kpi-foot">
            {faciais.length - httpOk === 0 ? "Todos acessíveis" : `${faciais.length - httpOk} offline`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>Ramais SIP</span>
            <span className={`dot ${sipOk === sipMonitored.length ? "dot-success" : "dot-warning"}`} />
          </div>
          <div className="kpi-val">{sipOk}/{sipMonitored.length}</div>
          <div className="kpi-foot">
            {sipMonitored.length - sipOk === 0 ? "100% registrados" : `${sipMonitored.length - sipOk} sem reg.`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>VPNs</span>
            <span className={`dot ${vpnsOk === vpns.length ? "dot-success" : "dot-danger"}`} />
          </div>
          <div className="kpi-val">{vpnsOk}/{vpns.length}</div>
          <div className="kpi-foot">
            {vpns.length === 0 ? `${filteredCondos.length} condomínios` : vpns.length - vpnsOk === 0 ? "Links estáveis" : `${vpns.length - vpnsOk} túnel fora`}
          </div>
        </div>

        <div className="kpi-card">
          <div className="kpi-top">
            <span>CFTV Digifort</span>
            <span className="dot dot-primary" />
          </div>
          <div className="kpi-val">
            {digifortSummary ? `${digifortSummary.activeCameras - digifortSummary.offlineCameras}/${digifortSummary.activeCameras}` : "—"}
          </div>
          <div className="kpi-foot">
            {digifortSummary ? `${digifortSummary.totalDvrs} DVRs monitorados` : "Abra a aba CFTV"}
          </div>
        </div>
      </div>

      {/* Quedas Ativas */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 10 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between" }}>
          <span className="card-title">Quedas Ativas</span>
          <span className={`badge ${outages.length > 0 ? "badge-danger" : "badge-success"}`}>
            {outages.length}
          </span>
        </div>

        {outages.length === 0 ? (
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Nenhuma queda ativa para {partnerFilter === "Todos" ? "a operação" : partnerFilter}.
          </p>
        ) : (
          <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
            {outages.slice(0, 12).map((d) => {
              const c = condoMap.get(d.condo_id);
              const reason = classifyOutageReason(d, vpnDownSet.has(d.condo_id));
              const downText = d.offline_since ? formatOfflineSince(d.offline_since) : "";
              return (
                <button
                  key={d.id}
                  type="button"
                  className="outage-item"
                  onClick={() => onSelectDevice(d)}
                >
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                    <span style={{ fontSize: 13, fontWeight: 600 }} className="truncate">
                      {c?.name || "Sem condomínio"}
                    </span>
                    <span className={`badge ${d.status === "offline" ? "badge-danger" : "badge-warning"}`}>
                      {downText ? `fora ${downText}` : reason}
                    </span>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12 }} className="muted">
                    <span className="truncate">{d.name}</span>
                    <span style={{ flexShrink: 0 }}>{reason}</span>
                  </div>
                </button>
              );
            })}
          </div>
        )}
      </div>

      {/* Picos VoIP Hoje */}
      <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
        <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
          <div>
            <div className="card-title">Picos VoIP Hoje</div>
            <div className="muted" style={{ fontSize: 12 }}>
              {callsStats
                ? `${callsStats.totalCalls} chamadas • pico máx. ${callsStats.maxConcurrent} simult.`
                : "Carregando estatísticas..."}
            </div>
          </div>
          {activeBar && (
            <span className="badge badge-primary">
              {String(activeBar.hour).padStart(2, "0")}h: {activeBar.count}
            </span>
          )}
        </div>

        {hourBars.length > 0 ? (
          <div className="bar-chart">
            {hourBars.map((b) => {
              const pct = b.count === 0 ? 6 : Math.max(14, Math.round((b.count / maxBar) * 100));
              return (
                <button
                  key={b.hour}
                  type="button"
                  className={`bar-col ${activeBar?.hour === b.hour ? "active" : ""}`}
                  onClick={() => setSelectedHour(b.hour)}
                >
                  <div className="bar-fill" style={{ height: `${pct}%` }} />
                  <span>{String(b.hour).padStart(2, "0")}</span>
                </button>
              );
            })}
          </div>
        ) : (
          <p className="muted" style={{ margin: 0, fontSize: 12 }}>
            Sem dados de chamadas disponíveis no momento.
          </p>
        )}
      </div>
    </div>
  );
}
