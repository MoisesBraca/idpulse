import React, { useState, useEffect, useCallback, useRef } from "react";
import { Plus, Camera, CheckCircle2, X, RefreshCw } from "lucide-react";
import { apiRequest } from "../lib/api";
import { compressImageFile } from "../lib/imageCompress";
import { formatDateTimeBr } from "../lib/format";

export default function PlantaoTab({ user, showToast }) {
  const [handovers, setHandovers] = useState([]);
  const [loading, setLoading] = useState(false);
  const [showNew, setShowNew] = useState(false);
  const [shiftLabel, setShiftLabel] = useState("Ocorrência de Campo");
  const [notes, setNotes] = useState("");
  const [notifyTelegram, setNotifyTelegram] = useState(true);
  const [photoBase64, setPhotoBase64] = useState("");
  const [saving, setSaving] = useState(false);
  const [previewImg, setPreviewImg] = useState("");
  const fileRef = useRef(null);

  const canWrite = user?.role === "operator" || user?.role === "admin";

  const loadHandovers = useCallback(async () => {
    setLoading(true);
    try {
      const { data } = await apiRequest("/api/handovers");
      setHandovers(Array.isArray(data?.handovers) ? data.handovers : []);
    } catch (err) {
      showToast(err.message || "Erro ao carregar ocorrências", "danger");
    } finally {
      setLoading(false);
    }
  }, [showToast]);

  useEffect(() => {
    loadHandovers();
  }, [loadHandovers]);

  async function handleFileChange(e) {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const compressed = await compressImageFile(file);
      setPhotoBase64(compressed);
      showToast("Foto anexada e comprimida!", "success");
    } catch (err) {
      showToast(err.message || "Falha ao processar imagem", "danger");
    }
  }

  async function handleCreate(e) {
    e.preventDefault();
    if (!notes.trim()) {
      showToast("Descreva a ocorrência ou observação.", "warning");
      return;
    }
    setSaving(true);
    try {
      await apiRequest("/api/handovers", {
        method: "POST",
        body: {
          shift_label: shiftLabel.trim() || "Ocorrência de Campo",
          notes: notes.trim(),
          notify_telegram: notifyTelegram,
          photo_base64: photoBase64 || "",
        },
      });
      setNotes("");
      setPhotoBase64("");
      setShowNew(false);
      showToast("Ocorrência registrada!", "success");
      loadHandovers();
    } catch (err) {
      showToast(err.message || "Erro ao salvar ocorrência", "danger");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggleResolve(h) {
    const nextResolved = !Boolean(h.resolved);
    try {
      const { data } = await apiRequest(`/api/handovers/${h.id}/resolve`, {
        method: "PATCH",
        body: { resolved: nextResolved },
      });
      setHandovers((list) =>
        list.map((item) => (item.id === h.id ? data.handover : item))
      );
      showToast(nextResolved ? "Pendência marcada como resolvida!" : "Ocorrência reaberta.", "success");
    } catch (err) {
      showToast(err.message || "Falha ao atualizar ocorrência", "danger");
    }
  }

  const openCount = handovers.filter((h) => !h.resolved).length;

  return (
    <div className="screen-scroll">
      <div className="screen-header">
        <div>
          <h1 className="screen-title">Passagem de Plantão</h1>
          <p className="screen-subtitle">{openCount} pendência(s) aberta(s)</p>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" className="btn btn-sm" onClick={loadHandovers} disabled={loading} aria-label="Atualizar">
            <RefreshCw size={14} className={loading ? "spin" : ""} />
          </button>
          {canWrite && (
            <button type="button" className="btn btn-primary btn-sm" onClick={() => setShowNew(true)}>
              <Plus size={15} />
              Nova
            </button>
          )}
        </div>
      </div>

      {handovers.length === 0 ? (
        <div className="card">
          <p className="muted" style={{ margin: 0, fontSize: 13 }}>
            Nenhuma ocorrência registrada ainda.
          </p>
        </div>
      ) : (
        <div style={{ display: "flex", flexDirection: "column", gap: 10 }}>
          {handovers.map((h) => {
            const isResolved = Boolean(h.resolved);
            return (
              <div key={h.id} className="card" style={{ display: "flex", flexDirection: "column", gap: 9 }}>
                <div style={{ display: "flex", alignItems: "flex-start", justifyContent: "space-between", gap: 8 }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 700 }} className="truncate">
                      {h.shift_label || "Troca de Turno"}
                    </div>
                    <div className="muted" style={{ fontSize: 12 }}>
                      {h.username} • {formatDateTimeBr(h.created_at)}
                    </div>
                  </div>
                  <span className={`badge ${isResolved ? "badge-success" : "badge-warning"}`}>
                    {isResolved ? "Resolvida" : "Aberta"}
                  </span>
                </div>

                {h.notes && (
                  <p style={{ margin: 0, fontSize: 13, whiteSpace: "pre-wrap" }}>
                    {h.notes}
                  </p>
                )}

                {h.photo_base64 && (
                  <img
                    src={h.photo_base64}
                    alt="Anexo da ocorrência"
                    className="photo-thumb"
                    onClick={() => setPreviewImg(h.photo_base64)}
                  />
                )}

                <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", gap: 8, fontSize: 12 }}>
                  <span className="muted">
                    {h.online_count} OK • {h.offline_count} falha(s)
                    {isResolved && h.resolved_by ? ` • baixa: ${h.resolved_by}` : ""}
                  </span>
                  {canWrite && (
                    <button
                      type="button"
                      className={`btn btn-sm ${isResolved ? "" : "btn-success"}`}
                      onClick={() => handleToggleResolve(h)}
                    >
                      <CheckCircle2 size={14} />
                      {isResolved ? "Reabrir" : "Dar baixa"}
                    </button>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Modal Nova Ocorrência */}
      {showNew && (
        <div className="sheet-overlay" onClick={() => setShowNew(false)}>
          <div className="sheet-panel" onClick={(e) => e.stopPropagation()}>
            <div className="sheet-head">
              <div>
                <h3 className="sheet-title">Nova Ocorrência</h3>
                <p className="screen-subtitle">Com anexo de foto direto da câmera</p>
              </div>
              <button type="button" className="sheet-close" onClick={() => setShowNew(false)}>
                <X size={16} />
              </button>
            </div>

            <form onSubmit={handleCreate} style={{ display: "flex", flexDirection: "column", gap: 11 }}>
              <div className="field">
                <label>Título / Turno</label>
                <input
                  className="input"
                  value={shiftLabel}
                  onChange={(e) => setShiftLabel(e.target.value)}
                  placeholder="Ex.: Manutenção Portal Santa Cruz"
                />
              </div>

              <div className="field">
                <label>Descrição</label>
                <textarea
                  className="textarea"
                  rows={4}
                  value={notes}
                  onChange={(e) => setNotes(e.target.value)}
                  placeholder="Ex.: Trocado fonte 12V do facial da garagem e testado SIP..."
                />
              </div>

              <input
                ref={fileRef}
                type="file"
                accept="image/*"
                capture="environment"
                style={{ display: "none" }}
                onChange={handleFileChange}
              />

              {photoBase64 ? (
                <div style={{ display: "flex", flexDirection: "column", gap: 6 }}>
                  <img src={photoBase64} alt="Prévia" className="photo-thumb" />
                  <button type="button" className="btn btn-sm btn-danger" onClick={() => setPhotoBase64("")}>
                    Remover foto
                  </button>
                </div>
              ) : (
                <button type="button" className="btn btn-full" onClick={() => fileRef.current?.click()}>
                  <Camera size={16} />
                  Anexar Foto da Câmera / Galeria
                </button>
              )}

              <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", padding: "2px 0" }}>
                <span style={{ fontSize: 13 }}>Notificar no Telegram</span>
                <button
                  type="button"
                  className={`toggle ${notifyTelegram ? "on" : ""}`}
                  onClick={() => setNotifyTelegram((v) => !v)}
                >
                  <span className="toggle-knob" />
                </button>
              </div>

              <button type="submit" className="btn btn-primary btn-full" disabled={saving}>
                {saving ? "Registrando..." : "Registrar Ocorrência"}
              </button>
            </form>
          </div>
        </div>
      )}

      {/* Zoom da Foto */}
      {previewImg && (
        <div className="sheet-overlay" style={{ alignItems: "center" }} onClick={() => setPreviewImg("")}>
          <img
            src={previewImg}
            alt="Foto ampliada"
            style={{ maxWidth: "100%", maxHeight: "88dvh", borderRadius: 16, border: "1px solid var(--border-strong)" }}
          />
        </div>
      )}
    </div>
  );
}
