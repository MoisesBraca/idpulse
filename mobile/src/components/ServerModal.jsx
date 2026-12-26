import React, { useState, useRef, useEffect } from "react";
import { X, Plus, Trash2, Check, Copy, Link2, QrCode, RefreshCw } from "lucide-react";
import {
  normalizeBaseUrl,
  encodePairingCode,
  buildPairingLink,
  decodePairingInput,
} from "../lib/storage";
import { pingServer } from "../lib/api";

export default function ServerModal({
  open,
  onClose,
  profiles,
  activeUrl,
  onSelectProfile,
  onSaveProfiles,
  showToast,
}) {
  const [name, setName] = useState("");
  const [url, setUrl] = useState("");
  const [kind, setKind] = useState("tailscale");
  const [pairInput, setPairInput] = useState("");
  const [pingMap, setPingMap] = useState({});
  const [scanning, setScanning] = useState(false);
  const videoRef = useRef(null);
  const streamRef = useRef(null);

  useEffect(() => {
    if (!open) stopScanner();
    return () => stopScanner();
  }, [open]);

  if (!open) return null;

  const activeProfile = profiles.find((p) => normalizeBaseUrl(p.url) === normalizeBaseUrl(activeUrl)) || {
    name: "ID Pulse",
    url: activeUrl,
    kind: "tailscale",
  };
  const pairingCode = encodePairingCode(activeProfile);
  const pairingLink = buildPairingLink(activeProfile);

  async function handleTest(targetUrl) {
    const key = normalizeBaseUrl(targetUrl);
    setPingMap((m) => ({ ...m, [key]: { loading: true } }));
    const res = await pingServer(key);
    setPingMap((m) => ({ ...m, [key]: { loading: false, ...res } }));
    if (res.ok) {
      showToast(`Conexão OK (${res.latencyMs}ms)`, "success");
    } else {
      showToast(res.error || "Sem resposta do servidor", "danger");
    }
  }

  function handleAdd(e) {
    e.preventDefault();
    const clean = normalizeBaseUrl(url);
    if (!clean) {
      showToast("Informe um endereço válido (ex.: 100.84.12.5:3001)", "danger");
      return;
    }
    const next = [
      ...profiles.filter((p) => normalizeBaseUrl(p.url) !== clean),
      {
        id: `srv-${Date.now()}`,
        name: name.trim() || (kind === "tailscale" ? "Tailscale" : kind === "tunnel" ? "Tunnel HTTPS" : "Wi-Fi Local"),
        url: clean,
        kind,
      },
    ];
    onSaveProfiles(next);
    onSelectProfile(clean);
    setName("");
    setUrl("");
    showToast("Servidor salvo e selecionado", "success");
  }

  function handleRemove(id) {
    if (profiles.length <= 1) {
      showToast("Mantenha ao menos um servidor cadastrado.", "warning");
      return;
    }
    const removed = profiles.find((p) => p.id === id);
    const next = profiles.filter((p) => p.id !== id);
    onSaveProfiles(next);
    if (removed && normalizeBaseUrl(removed.url) === normalizeBaseUrl(activeUrl)) {
      onSelectProfile(next[0].url);
    }
  }

  function applyPairingString(raw) {
    const decoded = decodePairingInput(raw);
    if (!decoded) {
      showToast("Código ou link de pareamento inválido.", "danger");
      return;
    }
    const next = [
      { id: `srv-${Date.now()}`, ...decoded },
      ...profiles.filter((p) => normalizeBaseUrl(p.url) !== decoded.url),
    ];
    onSaveProfiles(next);
    onSelectProfile(decoded.url);
    setPairInput("");
    showToast(`Pareado com ${decoded.name}`, "success");
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      showToast(`${label} copiado!`, "success");
    } catch {
      showToast("Não foi possível copiar automaticamente.", "warning");
    }
  }

  function stopScanner() {
    if (streamRef.current) {
      streamRef.current.getTracks().forEach((t) => t.stop());
      streamRef.current = null;
    }
    setScanning(false);
  }

  async function startQrScan() {
    if (!("BarcodeDetector" in window) || !navigator.mediaDevices?.getUserMedia) {
      showToast("Scanner de QR não suportado neste navegador. Cole o link abaixo.", "warning");
      return;
    }
    try {
      const detector = new window.BarcodeDetector({ formats: ["qr_code"] });
      const stream = await navigator.mediaDevices.getUserMedia({ video: { facingMode: "environment" } });
      streamRef.current = stream;
      setScanning(true);
      setTimeout(() => {
        if (videoRef.current) {
          videoRef.current.srcObject = stream;
          videoRef.current.play().catch(() => {});
        }
      }, 60);

      const tick = async () => {
        if (!streamRef.current || !videoRef.current) return;
        try {
          const codes = await detector.detect(videoRef.current);
          if (codes.length > 0 && codes[0].rawValue) {
            stopScanner();
            applyPairingString(codes[0].rawValue);
            return;
          }
        } catch {
          // frame skip
        }
        requestAnimationFrame(tick);
      };
      requestAnimationFrame(tick);
    } catch {
      stopScanner();
      showToast("Permissão de câmera negada.", "danger");
    }
  }

  return (
    <div className="sheet-overlay" onClick={onClose}>
      <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
        <div className="sheet-head">
          <div>
            <h3 className="sheet-title">Perfis de Servidor & Tailscale</h3>
            <p className="screen-subtitle">Alterne entre Tailscale, Wi-Fi local ou Tunnel</p>
          </div>
          <button type="button" className="sheet-close" onClick={onClose} aria-label="Fechar">
            <X size={16} />
          </button>
        </div>

        {/* Lista de Perfis */}
        <div style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          {profiles.map((p) => {
            const clean = normalizeBaseUrl(p.url);
            const active = clean === normalizeBaseUrl(activeUrl);
            const st = pingMap[clean];
            return (
              <div
                key={p.id}
                style={{
                  border: `1px solid ${active ? "var(--primary)" : "var(--border)"}`,
                  background: active ? "color-mix(in srgb, var(--primary) 10%, var(--surface-2))" : "var(--surface-2)",
                  borderRadius: 14,
                  padding: "10px 12px",
                  display: "flex",
                  flexDirection: "column",
                  gap: 8,
                }}
              >
                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => {
                      onSelectProfile(clean);
                      showToast(`Servidor ativo: ${p.name}`, "primary");
                    }}
                    style={{
                      background: "transparent",
                      border: 0,
                      color: "inherit",
                      textAlign: "left",
                      padding: 0,
                      cursor: "pointer",
                      minWidth: 0,
                      flex: 1,
                    }}
                  >
                    <div style={{ fontSize: 13, fontWeight: 600, display: "flex", alignItems: "center", gap: 6 }}>
                      <span>{p.name}</span>
                      {active && <Check size={14} style={{ color: "var(--primary)" }} />}
                    </div>
                    <div className="mono muted truncate" style={{ fontSize: 12 }}>
                      {clean}
                    </div>
                  </button>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    {st && !st.loading && (
                      <span className={`badge ${st.ok ? "badge-success" : "badge-danger"}`}>
                        {st.ok ? `${st.latencyMs}ms` : "OFF"}
                      </span>
                    )}
                    <button type="button" className="btn btn-sm" onClick={() => handleTest(clean)} aria-label="Testar">
                      <RefreshCw size={13} className={st?.loading ? "spin" : ""} />
                    </button>
                    {profiles.length > 1 && (
                      <button type="button" className="btn btn-sm btn-danger" onClick={() => handleRemove(p.id)} aria-label="Remover">
                        <Trash2 size={13} />
                      </button>
                    )}
                  </div>
                </div>
              </div>
            );
          })}
        </div>

        {/* Adicionar Novo Servidor */}
        <form onSubmit={handleAdd} className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 9 }}>
          <div style={{ fontSize: 12, fontWeight: 700 }}>Adicionar perfil de servidor</div>
          <div className="grid-2">
            <input
              className="input"
              placeholder="Nome (ex.: Base Tailscale)"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
            <select className="select" value={kind} onChange={(e) => setKind(e.target.value)}>
              <option value="tailscale">Tailscale</option>
              <option value="lan">Wi-Fi Local</option>
              <option value="tunnel">Tunnel HTTPS</option>
            </select>
          </div>
          <input
            className="input mono"
            placeholder="http://100.84.12.5:3001"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
          <button type="submit" className="btn btn-primary btn-sm btn-full">
            <Plus size={14} />
            Salvar e ativar servidor
          </button>
        </form>

        {/* Pareamento de Técnicos */}
        <div className="card" style={{ padding: 12, display: "flex", flexDirection: "column", gap: 9 }}>
          <div style={{ fontSize: 12, fontWeight: 700 }}>Pareamento rápido (novos técnicos)</div>
          <div style={{ display: "flex", gap: 8 }}>
            <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={() => copyText(pairingLink, "Link de pareamento")}>
              <Link2 size={14} />
              Copiar link
            </button>
            <button type="button" className="btn btn-sm" style={{ flex: 1 }} onClick={() => copyText(pairingCode, "Código")}>
              <Copy size={14} />
              Copiar código
            </button>
          </div>

          <div style={{ display: "flex", gap: 6 }}>
            <input
              className="input mono"
              placeholder="Colar código ou link ?pair=..."
              value={pairInput}
              onChange={(e) => setPairInput(e.target.value)}
              style={{ fontSize: 12 }}
            />
            <button type="button" className="btn btn-sm btn-primary" onClick={() => applyPairingString(pairInput)}>
              Usar
            </button>
          </div>

          <button type="button" className="btn btn-sm btn-full" onClick={scanning ? stopScanner : startQrScan}>
            <QrCode size={14} />
            {scanning ? "Parar scanner" : "Escanear QR Code"}
          </button>

          {scanning && (
            <video
              ref={videoRef}
              playsInline
              muted
              style={{ width: "100%", borderRadius: 12, maxHeight: 200, objectFit: "cover", border: "1px solid var(--border)" }}
            />
          )}
        </div>
      </div>
    </div>
  );
}
