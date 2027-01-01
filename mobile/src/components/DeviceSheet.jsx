import React, { useState, useEffect } from "react";
import { X, Video, RefreshCw, DoorOpen, ShieldAlert, RotateCw } from "lucide-react";
import { apiRequest, buildApiUrl } from "../lib/api";
import { getActiveServerUrl, getToken, isCloudRelayHosted, isRelayUrl } from "../lib/storage";
import { deviceTypeLabel, formatOfflineSince } from "../lib/format";

export default function DeviceSheet({
  device,
  condo,
  userRole,
  confirmDoor,
  onClose,
  onDeviceUpdated,
  showToast,
}) {
  const [streamKey, setStreamKey] = useState(0);
  const [streamError, setStreamError] = useState(false);
  const [autoSnap, setAutoSnap] = useState(false);
  const [testing, setTesting] = useState(false);
  const [sipDiag, setSipDiag] = useState(null);
  const [doorStep, setDoorStep] = useState(0);
  const [doorLoading, setDoorLoading] = useState(false);
  const [rebootStep, setRebootStep] = useState(0);
  const [rebootLoading, setRebootLoading] = useState(false);

  const relayMode = isCloudRelayHosted() || isRelayUrl(getActiveServerUrl());

  useEffect(() => {
    setStreamError(false);
    setStreamKey((k) => k + 1);
    setAutoSnap(false);
    setSipDiag(null);
    setDoorStep(0);
    setRebootStep(0);
  }, [device?.id]);

  useEffect(() => {
    if (!device || !relayMode || !autoSnap) return;
    const t = setInterval(() => {
      setStreamError(false);
      setStreamKey((k) => k + 1);
    }, 3000);
    return () => clearInterval(t);
  }, [device, relayMode, autoSnap]);

  if (!device) return null;

  const isAdmin = userRole === "admin";
  const canOpenDoor = (userRole === "operator" || isAdmin) && (device.type === "facial" || device.type === "centralizadora") && !device.hide_open_door;
  const canStream = device.type === "facial" || device.type === "centralizadora";
  const streamUrl = canStream
    ? relayMode
      ? buildApiUrl(`/api/rtsp/snapshot/${device.id}?token=${encodeURIComponent(getToken())}&r=${streamKey}`)
      : buildApiUrl(`/api/rtsp/stream/${device.id}?format=mjpeg&token=${encodeURIComponent(getToken())}&r=${streamKey}`)
    : "";

  async function handleTestNow() {
    setTesting(true);
    setSipDiag(null);
    try {
      const { data } = await apiRequest(`/api/devices/${device.id}/refresh`, { method: "POST" });
      if (data?.device) onDeviceUpdated?.(data.device);
      if (isAdmin && device.type === "facial" && device.sip_enabled) {
        const diagRes = await apiRequest(`/api/devices/${device.id}/sip-diag`, { method: "POST" }).catch(() => null);
        if (diagRes?.data) setSipDiag(diagRes.data);
      }
      const d = data?.device || device;
      const ok = d.status !== "offline" && (!d.sip_enabled || d.sip_registered !== false);
      showToast(
        `${d.name}: HTTP ${d.status === "offline" ? "OFF" : "OK"}${d.latency ? ` (${d.latency}ms)` : ""}${d.sip_enabled ? ` • SIP ${d.sip_registered ? "OK" : "OFF"}` : ""}`,
        ok ? "success" : "warning"
      );
    } catch (err) {
      showToast(err.message || "Falha ao testar equipamento", "danger");
    } finally {
      setTesting(false);
    }
  }

  async function handleOpenDoor() {
    if (confirmDoor && doorStep === 0) {
      setDoorStep(1);
      return;
    }
    setDoorLoading(true);
    try {
      const res = await apiRequest(`/api/devices/${device.id}/open-door`, {
        method: "POST",
        body: { reason: "Acionamento via ID Pulse Mobile" },
      });
      setDoorStep(0);
      const via = res?.data?.targetName ? ` (${res.data.targetName})` : "";
      showToast(`Porta acionada em ${device.name}${via}`, "success");
    } catch (err) {
      showToast(err.message || "Não foi possível abrir a porta", "danger");
    } finally {
      setDoorLoading(false);
    }
  }

  async function handleReboot() {
    if (rebootStep === 0) {
      setRebootStep(1);
      return;
    }
    setRebootLoading(true);
    try {
      await apiRequest(`/api/devices/${device.id}/reboot`, { method: "POST" });
      setRebootStep(0);
      showToast(`Reinicialização enviada para ${device.name}`, "warning");
    } catch (err) {
      showToast(err.message || "Falha ao reiniciar equipamento", "danger");
    } finally {
      setRebootLoading(false);
    }
  }

  const httpOk = device.status !== "offline";
  const sipOk = device.sip_registered === true;

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div style={{ minWidth: 0 }}>
            <h3 className="sheet-title truncate">{device.name}</h3>
            <p className="screen-subtitle">
              {condo?.name || "Sem condomínio"} • {deviceTypeLabel(device.type)}
            </p>
            <p className="mono muted" style={{ fontSize: 12, margin: "2px 0 0" }}>
              {device.ip}{device.port && device.port !== "0" ? `:${device.port}` : ""}
              {device.sip_ramal ? ` • Ramal ${device.sip_ramal}` : ""}
            </p>
          </div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>

        {/* RTSP ao vivo */}
        {canStream && (
          <div className="rtsp-box">
            {!streamError ? (
              <img
                src={streamUrl}
                alt={`Vídeo RTSP ${device.name}`}
                onError={() => setStreamError(true)}
              />
            ) : (
              <div style={{ textAlign: "center", padding: 20, color: "#94a3b8", display: "flex", flexDirection: "column", alignItems: "center", gap: 6 }}>
                <Video size={26} />
                <span style={{ fontSize: 12 }}>Vídeo RTSP indisponível para este dispositivo</span>
              </div>
            )}
            <div className="rtsp-overlay-top">
              <span className={`badge ${relayMode ? "badge-primary" : "badge-danger"}`} style={{ background: "rgba(10,13,20,0.78)" }}>
                <span className={`dot ${relayMode ? "dot-primary" : "dot-danger dot-live"}`} />
                {relayMode ? "SNAPSHOT 4G" : "RTSP AO VIVO"}
              </span>
              <div style={{ display: "flex", gap: 6, pointerEvents: "auto" }}>
                {relayMode && (
                  <button
                    type="button"
                    className="btn btn-sm"
                    style={{
                      background: autoSnap ? "rgba(59,130,246,0.85)" : "rgba(10,13,20,0.8)",
                      color: "#f8fafc",
                      borderColor: "rgba(255,255,255,0.2)",
                    }}
                    onClick={() => setAutoSnap((v) => !v)}
                  >
                    {autoSnap ? "Auto 3s ON" : "Auto 3s"}
                  </button>
                )}
                <button
                  type="button"
                  className="btn btn-sm"
                  style={{ background: "rgba(10,13,20,0.8)", color: "#f8fafc", borderColor: "rgba(255,255,255,0.2)" }}
                  onClick={() => {
                    setStreamError(false);
                    setStreamKey((k) => k + 1);
                  }}
                >
                  <RefreshCw size={13} />
                  {relayMode ? "Foto" : "Atualizar"}
                </button>
              </div>
            </div>
          </div>
        )}

        {/* Status cards */}
        <div className="grid-2">
          <div className="stat-mini" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
            <span className="muted">HTTP</span>
            <span style={{ fontWeight: 700, color: httpOk ? "var(--success)" : "var(--danger)" }}>
              {httpOk ? (device.latency != null ? `OK (${device.latency}ms)` : "OK") : "Offline"}
            </span>
          </div>
          <div className="stat-mini" style={{ display: "flex", alignItems: "center", justifyContent: "space-between", fontSize: 12 }}>
            <span className="muted">SIP</span>
            <span
              style={{
                fontWeight: 700,
                color: !device.sip_enabled ? "var(--text-muted)" : sipOk ? "var(--success)" : "var(--warning)",
              }}
            >
              {!device.sip_enabled ? "N/A" : sipOk ? "Registrado" : "Sem Reg."}
            </span>
          </div>
        </div>

        {device.offline_since && !httpOk && (
          <div className="badge badge-danger" style={{ borderRadius: 10, padding: "7px 10px" }}>
            Fora do ar há {formatOfflineSince(device.offline_since)}
          </div>
        )}

        {sipDiag && (
          <div className="card" style={{ padding: 10, fontSize: 12, background: "var(--surface-2)" }}>
            <div style={{ fontWeight: 700, marginBottom: 3 }}>Diagnóstico SIP</div>
            <div className="muted">
              Login HTTP: {sipDiag.session ? "OK" : "Falhou"} • Registro: {sipDiag.registered ? "Ativo" : "Offline"}
              {sipDiag.sipStatus ? ` • Código ${sipDiag.sipStatus}` : ""}
            </div>
            {sipDiag.error && <div style={{ color: "var(--danger)", marginTop: 3 }}>{sipDiag.error}</div>}
          </div>
        )}

        {/* Ações */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {canOpenDoor && (
            <button
              type="button"
              className={`btn btn-full ${doorStep === 1 ? "btn-warning" : "btn-primary"}`}
              onClick={handleOpenDoor}
              disabled={doorLoading}
            >
              {doorStep === 1 ? <ShieldAlert size={17} /> : <DoorOpen size={17} />}
              {doorLoading
                ? "Acionando..."
                : doorStep === 1
                  ? "Confirmar Abertura Auditada (2ª etapa)"
                  : "Abrir Porta / Portão"}
            </button>
          )}

          <button type="button" className="btn btn-full" onClick={handleTestNow} disabled={testing}>
            <RefreshCw size={15} className={testing ? "spin" : ""} />
            {testing ? "Testando..." : "Testar HTTP + SIP Agora"}
          </button>

          {isAdmin && device.type !== "vpn" && (
            <button
              type="button"
              className={`btn btn-sm btn-full ${rebootStep === 1 ? "btn-danger" : ""}`}
              onClick={handleReboot}
              disabled={rebootLoading}
            >
              <RotateCw size={14} className={rebootLoading ? "spin" : ""} />
              {rebootLoading
                ? "Reiniciando..."
                : rebootStep === 1
                  ? "Confirmar Reinicialização do Equipamento"
                  : "Reiniciar Equipamento"}
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
