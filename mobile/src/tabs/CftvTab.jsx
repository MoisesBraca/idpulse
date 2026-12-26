import React, { useState, useEffect, useCallback } from "react";
import { RefreshCw, Share2, ChevronDown, ChevronUp } from "lucide-react";
import { apiRequest, downloadOrSharePdf } from "../lib/api";
import { getDigifortCache, setDigifortCache } from "../lib/storage";

export default function CftvTab({ onSummaryUpdate, showToast }) {
  const [data, setData] = useState(() => getDigifortCache());
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [expandedKey, setExpandedKey] = useState("");
  const [exporting, setExporting] = useState(false);

  const loadScan = useCallback(async (withPing = false) => {
    setLoading(true);
    setError("");
    try {
      const { data: res } = await apiRequest(`/api/digifort/scan?ping=${withPing ? "true" : "false"}`, {
        timeoutMs: withPing ? 35000 : 18000,
      });
      setData(res);
      setDigifortCache(res);
      onSummaryUpdate?.(res?.summary || null);
    } catch (err) {
      setError(err.message || "Digifort indisponível ou não configurado.");
    } finally {
      setLoading(false);
    }
  }, [onSummaryUpdate]);

  useEffect(() => {
    loadScan(false);
  }, [loadScan]);

  async function handleSharePdf() {
    setExporting(true);
    try {
      const res = await downloadOrSharePdf({
        path: "/api/digifort/report-pdf",
        method: "POST",
        body: { ping: false },
        filename: `relatorio_cftv_digifort_${new Date().toISOString().slice(0, 10)}.pdf`,
        title: "Relatório CFTV Digifort — ID Pulse",
      });
      if (res.mode === "shared") showToast("Relatório aberto para compartilhar!", "success");
      else if (res.mode === "downloaded") showToast("PDF CFTV baixado!", "success");
    } catch (err) {
      showToast(err.message || "Erro ao gerar PDF CFTV", "danger");
    } finally {
      setExporting(false);
    }
  }

  const summary = data?.summary;
  const activeCams = summary?.activeCameras || 0;
  const workingCams = summary ? activeCams - (summary.offlineCameras || 0) : 0;
  const offCams = summary?.offlineCameras || 0;
  const pct = activeCams > 0 ? Math.round((workingCams / activeCams) * 100) : 0;
  const dvrs = Array.isArray(data?.dvrs) ? data.dvrs.filter((d) => !d.ignored) : [];

  return (
    <div className="screen-scroll">
      <div className="screen-header">
        <div>
          <h1 className="screen-title">CFTV Digifort</h1>
          <p className="screen-subtitle">
            {summary ? `${summary.totalDvrs} DVRs • ${workingCams}/${activeCams} câmeras OK` : "Status dos gravadores"}
          </p>
        </div>
        <div style={{ display: "flex", gap: 6 }}>
          <button type="button" className="btn btn-sm" onClick={() => loadScan(true)} disabled={loading} aria-label="Atualizar com ping">
            <RefreshCw size={14} className={loading ? "spin" : ""} />
          </button>
          <button type="button" className="btn btn-sm btn-success" onClick={handleSharePdf} disabled={exporting || !summary}>
            <Share2 size={14} />
            PDF
          </button>
        </div>
      </div>

      {error && (
        <div className="card" style={{ borderColor: "color-mix(in srgb, var(--warning) 45%, transparent)" }}>
          <div style={{ fontSize: 13, fontWeight: 600, color: "var(--warning)" }}>Aviso do Digifort</div>
          <p className="muted" style={{ margin: "4px 0 0", fontSize: 12 }}>{error}</p>
        </div>
      )}

      {summary && (
        <div className="card" style={{ display: "flex", flexDirection: "column", gap: 8 }}>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 13 }}>
            <span style={{ fontWeight: 600 }}>Disponibilidade Geral</span>
            <span style={{ fontWeight: 700, color: offCams > 0 ? "var(--warning)" : "var(--success)" }}>
              {pct}%
            </span>
          </div>
          <div className="progress-track">
            <div className="progress-fill" style={{ width: `${pct}%` }} />
          </div>
          <div style={{ display: "flex", justifyContent: "space-between", fontSize: 12 }} className="muted">
            <span>{workingCams} online</span>
            <span style={{ color: offCams > 0 ? "var(--danger)" : undefined, fontWeight: offCams > 0 ? 600 : 400 }}>
              {offCams} offline
            </span>
          </div>
        </div>
      )}

      {dvrs.length > 0 && (
        <div style={{ display: "flex", flexDirection: "column", gap: 9 }}>
          {dvrs.map((d) => {
            const key = d.dvrKey || d.dvrName;
            const open = expandedKey === key;
            const hasOff = (d.offlineCameras || 0) > 0;
            const badgeCls = d.status === "offline"
              ? "badge-danger"
              : hasOff
                ? "badge-warning"
                : "badge-success";
            return (
              <div key={key} className="card-flush">
                <button
                  type="button"
                  className="row-btn"
                  onClick={() => setExpandedKey(open ? "" : key)}
                >
                  <div style={{ minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }} className="truncate">{d.dvrName}</div>
                    <div className="muted truncate" style={{ fontSize: 12 }}>
                      {d.partner || "Próprios / Sem Parceiro"}
                      {d.dvrIp ? ` • ${d.dvrIp}` : ""}
                    </div>
                  </div>
                  <div style={{ display: "flex", alignItems: "center", gap: 6, flexShrink: 0 }}>
                    <span className={`badge ${badgeCls}`}>
                      {d.workingCameras}/{d.activeCameras}
                    </span>
                    {open ? <ChevronUp size={15} className="muted" /> : <ChevronDown size={15} className="muted" />}
                  </div>
                </button>

                {open && (
                  <div style={{ padding: "10px 14px 12px", borderTop: "1px solid var(--border)", background: "var(--surface-2)", display: "flex", flexDirection: "column", gap: 6 }}>
                    {Array.isArray(d.failingCameras) && d.failingCameras.length > 0 ? (
                      d.failingCameras.map((cam, idx) => (
                        <div key={idx} style={{ display: "flex", alignItems: "center", gap: 7, fontSize: 12, color: "var(--danger)" }}>
                          <span className="dot dot-danger" />
                          <span>{cam.shortLabel || cam.name || String(cam)}</span>
                        </div>
                      ))
                    ) : (
                      <div style={{ fontSize: 12, color: "var(--success)" }}>
                        Todas as câmeras ativas deste DVR estão online.
                      </div>
                    )}
                  </div>
                )}
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}
