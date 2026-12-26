import React, { useState } from "react";
import { X, Plus } from "lucide-react";
import { apiRequest } from "../lib/api";

export default function NewDeviceSheet({ open, condos, onClose, onCreated, showToast }) {
  const [condoId, setCondoId] = useState(condos[0]?.id ? String(condos[0].id) : "");
  const [name, setName] = useState("");
  const [type, setType] = useState("facial");
  const [ip, setIp] = useState("");
  const [port, setPort] = useState("80");
  const [login, setLogin] = useState("admin");
  const [senha, setSenha] = useState("");
  const [sipEnabled, setSipEnabled] = useState(true);
  const [sipRamal, setSipRamal] = useState("");
  const [rtspUrl, setRtspUrl] = useState("");
  const [saving, setSaving] = useState(false);

  if (!open) return null;

  const isNoAuth = type === "vpn" || type === "nvr" || type === "voip";

  async function handleSubmit(e) {
    e.preventDefault();
    if (!condoId || !name.trim() || !ip.trim()) {
      showToast("Preencha condomínio, nome e IP.", "warning");
      return;
    }
    setSaving(true);
    try {
      const { data } = await apiRequest("/api/devices", {
        method: "POST",
        body: {
          condo_id: Number(condoId),
          name: name.trim(),
          type,
          ip: ip.trim(),
          port: type === "vpn" ? "0" : port.trim() || (type === "voip" ? "5060" : "80"),
          login: isNoAuth ? "" : login.trim() || "admin",
          senha: isNoAuth ? "" : senha,
          sip_enabled: type === "facial" ? sipEnabled : false,
          sip_ramal: type === "facial" ? sipRamal.trim() : "",
          rtsp_url: type === "facial" ? rtspUrl.trim() : "",
        },
      });
      let created = data?.device;
      if (created?.id) {
        const testRes = await apiRequest(`/api/devices/${created.id}/refresh`, { method: "POST" }).catch(() => null);
        if (testRes?.data?.device) created = testRes.data.device;
      }
      showToast(
        created?.status === "offline"
          ? `${created.name} salvo (aguardando ficar online)`
          : `${created?.name || name} salvo e validado!`,
        created?.status === "offline" ? "warning" : "success"
      );
      setName("");
      setIp("");
      setSenha("");
      setSipRamal("");
      setRtspUrl("");
      onCreated?.(created);
      onClose();
    } catch (err) {
      showToast(err.message || "Erro ao cadastrar dispositivo", "danger");
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div>
            <h3 className="sheet-title">Cadastro Rápido de Campo</h3>
            <p className="screen-subtitle">Salva e testa HTTP/SIP imediatamente</p>
          </div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>

        <form onSubmit={handleSubmit} style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          <div className="field">
            <label>Condomínio</label>
            <select className="select" value={condoId} onChange={(e) => setCondoId(e.target.value)}>
              {condos.map((c) => (
                <option key={c.id} value={c.id}>{c.name}</option>
              ))}
            </select>
          </div>

          <div className="grid-2">
            <div className="field">
              <label>Tipo</label>
              <select className="select" value={type} onChange={(e) => setType(e.target.value)}>
                <option value="facial">Facial</option>
                <option value="centralizadora">Controladora</option>
                <option value="vpn">VPN / Link</option>
                <option value="nvr">NVR / DVR</option>
                <option value="voip">Servidor VoIP</option>
              </select>
            </div>
            <div className="field">
              <label>Porta</label>
              <input
                className="input mono"
                value={type === "vpn" ? "0" : port}
                disabled={type === "vpn"}
                onChange={(e) => setPort(e.target.value)}
                placeholder="80"
              />
            </div>
          </div>

          <div className="field">
            <label>Nome do Equipamento</label>
            <input className="input" value={name} onChange={(e) => setName(e.target.value)} placeholder="Ex.: Facial Eclusa Social" />
          </div>

          <div className="field">
            <label>Endereço IP / Hostname</label>
            <input className="input mono" value={ip} onChange={(e) => setIp(e.target.value)} placeholder="172.16.10.12" />
          </div>

          {!isNoAuth && (
            <div className="grid-2">
              <div className="field">
                <label>Login</label>
                <input className="input" value={login} onChange={(e) => setLogin(e.target.value)} />
              </div>
              <div className="field">
                <label>Senha</label>
                <input className="input" type="password" value={senha} onChange={(e) => setSenha(e.target.value)} placeholder="admin" />
              </div>
            </div>
          )}

          {type === "facial" && (
            <>
              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "4px 0" }}>
                <span style={{ fontSize: 13 }}>Monitorar Ramal SIP</span>
                <button
                  type="button"
                  className={`toggle ${sipEnabled ? "on" : ""}`}
                  onClick={() => setSipEnabled((v) => !v)}
                >
                  <span className="toggle-knob" />
                </button>
              </div>
              {sipEnabled && (
                <div className="field">
                  <label>Ramal SIP</label>
                  <input className="input mono" value={sipRamal} onChange={(e) => setSipRamal(e.target.value)} placeholder="1812" />
                </div>
              )}
              <div className="field">
                <label>URL RTSP (opcional)</label>
                <input className="input mono" value={rtspUrl} onChange={(e) => setRtspUrl(e.target.value)} placeholder="rtsp://usuario:senha@ip:554/main_stream" />
              </div>
            </>
          )}

          <button type="submit" className="btn btn-primary btn-full" disabled={saving}>
            <Plus size={16} />
            {saving ? "Salvando e testando..." : "Salvar e Testar HTTP/SIP"}
          </button>
        </form>
      </div>
    </div>
  );
}
