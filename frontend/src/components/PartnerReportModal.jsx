import { useState, useMemo } from 'react';
import {
  FileText, RefreshCw, MessageCircle, CheckCircle2, AlertTriangle, X, Building2,
  Users, Plus, Pencil, Trash2, Phone,
} from 'lucide-react';
import api from '../api/client';

const TYPE_LABEL = {
  vpn: 'VPN',
  voip: 'VoIP',
  nvr: 'NVR/DVR',
  facial: 'Facial',
  centralizadora: 'Controladora',
};

function normalizePartner(val) {
  return String(val || '').trim().replace(/\s+/g, ' ');
}

function formatWhatsapp(digits) {
  const clean = String(digits || '').replace(/[^\d]/g, '');
  if (!clean) return '';
  if (clean.length === 13 && clean.startsWith('55')) {
    return `+55 (${clean.slice(2, 4)}) ${clean.slice(4, 9)}-${clean.slice(9)}`;
  }
  if (clean.length === 12 && clean.startsWith('55')) {
    return `+55 (${clean.slice(2, 4)}) ${clean.slice(4, 8)}-${clean.slice(8)}`;
  }
  return `+${clean}`;
}

export default function PartnerReportModal({
  condos = [],
  partnersList = [],
  role,
  companyName,
  onSavePartner,
  onDeletePartner,
  onClose,
}) {
  const [tab, setTab] = useState('report'); // report | partners
  const [partner, setPartner] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => condos.map((c) => c.id));
  const [liveCheck, setLiveCheck] = useState(true);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [loadingWa, setLoadingWa] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // Formulário de cadastro/edição de parceiro com WhatsApp
  const [editingPartnerId, setEditingPartnerId] = useState(null);
  const [pName, setPName] = useState('');
  const [pWhatsapp, setPWhatsapp] = useState('');
  const [savingPartner, setSavingPartner] = useState(false);

  // Mapa de parceiros cadastrados (chave lowercase -> registro { id, name, whatsapp })
  const partnerRecordByKey = useMemo(() => {
    const map = new Map();
    partnersList.forEach((p) => {
      const clean = normalizePartner(p.name);
      if (clean) map.set(clean.toLowerCase(), p);
    });
    return map;
  }, [partnersList]);

  // Lista única de parceiros (união da tabela partners + campo partner dos condomínios)
  const partners = useMemo(() => {
    const map = new Map();
    partnersList.forEach((p) => {
      const clean = normalizePartner(p.name);
      if (clean) map.set(clean.toLowerCase(), clean);
    });
    condos.forEach((c) => {
      const clean = normalizePartner(c.partner);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!map.has(key)) map.set(key, clean);
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [condos, partnersList]);

  const selectedPartnerRecord = partner ? partnerRecordByKey.get(partner.toLowerCase()) || null : null;
  const selectedPartnerWa = selectedPartnerRecord?.whatsapp || '';

  const visibleCondos = useMemo(() => {
    const list = !partner
      ? condos
      : condos.filter((c) => normalizePartner(c.partner).toLowerCase() === partner.toLowerCase());
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
  }, [condos, partner]);

  const visibleIdSet = useMemo(() => new Set(visibleCondos.map((c) => c.id)), [visibleCondos]);
  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  );

  const handlePartnerChange = (nextPartner) => {
    setPartner(nextPartner);
    const matching = !nextPartner
      ? condos
      : condos.filter((c) => normalizePartner(c.partner).toLowerCase() === nextPartner.toLowerCase());
    setSelectedIds(matching.map((c) => c.id));
  };

  const toggleCondo = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const buildParams = () => {
    const params = {
      liveCheck: String(liveCheck),
      condoIds: effectiveSelectedIds.join(','),
    };
    if (partner) params.partner = partner;
    return params;
  };

  const handleDownloadPdf = async () => {
    if (effectiveSelectedIds.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos 1 condomínio na lista.' });
      return;
    }
    setLoadingPdf(true);
    setFeedback(null);
    try {
      const res = await api.get('/events/status-report-pdf', {
        params: buildParams(),
        responseType: 'blob',
      });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const suffix = partner ? `_${partner.replace(/[^a-zA-Z0-9_-]/g, '_')}` : '';
      a.download = `relatorio_equipamentos${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', text: 'Relatório PDF gerado e baixado com sucesso!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao gerar o PDF.' });
    } finally {
      setLoadingPdf(false);
    }
  };

  const handleOpenWhatsApp = async () => {
    if (effectiveSelectedIds.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos 1 condomínio na lista.' });
      return;
    }
    setLoadingWa(true);
    setFeedback(null);
    try {
      const { data } = await api.get('/events/status-summary', { params: buildParams() });
      const list = data?.condos || [];
      const brand = companyName || 'Grupo FOX Protege';
      const nowStr = new Date().toLocaleString('pt-BR');

      const lines = [
        `*${brand}*`,
        `*Relatório de Situação dos Equipamentos*`,
        `Escopo: ${data?.scopeLabel || 'Condomínios selecionados'}`,
        `Data: ${nowStr}${data?.liveCheck ? ' (Teste ao vivo)' : ''}`,
        '',
      ];

      list.forEach((c) => {
        const devs = c.devices || [];
        const ok = devs.filter((d) => d.status === 'online' && !(d.sip_enabled && d.sip_registered === false)).length;
        lines.push(`*${c.name}* (${ok}/${devs.length} online)`);
        if (devs.length === 0) {
          lines.push('  • Sem equipamentos cadastrados');
        } else {
          devs.forEach((d) => {
            const isSipOff = d.type === 'facial' && d.sip_enabled && d.sip_registered === false;
            const icon = d.status === 'online' && !isSipOff ? '✅' : isSipOff ? '⚠️' : '🔴';
            const st = d.status === 'online' && !isSipOff ? 'ONLINE' : isSipOff ? 'SIP OFF' : 'OFFLINE';
            const lat = d.latency != null ? ` (${d.latency}ms)` : '';
            lines.push(`  ${icon} [${TYPE_LABEL[d.type] || d.type}] ${d.name} — ${st}${lat}`);
          });
        }
        lines.push('');
      });

      const text = lines.join('\n').trim();
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      const waBase = selectedPartnerWa ? `https://wa.me/${selectedPartnerWa}` : 'https://wa.me/';
      window.open(`${waBase}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
      setFeedback({
        type: 'ok',
        text: selectedPartnerWa
          ? `WhatsApp aberto direto na conversa de ${partner} (${formatWhatsapp(selectedPartnerWa)})!`
          : 'WhatsApp aberto com o resumo pronto (e copiado para a área de transferência)!',
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao gerar resumo.' });
    } finally {
      setLoadingWa(false);
    }
  };

  const handleSubmitPartner = async (e) => {
    e.preventDefault();
    if (!pName.trim()) {
      setFeedback({ type: 'error', text: 'Informe o nome do parceiro.' });
      return;
    }
    setSavingPartner(true);
    setFeedback(null);
    try {
      await onSavePartner({
        id: editingPartnerId || undefined,
        name: pName.trim(),
        whatsapp: pWhatsapp.trim(),
      });
      setEditingPartnerId(null);
      setPName('');
      setPWhatsapp('');
      setFeedback({ type: 'ok', text: 'Parceiro salvo com sucesso!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao salvar parceiro.' });
    } finally {
      setSavingPartner(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: '560px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
          <div>
            <h2>
              <span className="modal-icon"><FileText size={18} /></span>
              Relatório Parceiros &amp; NVRs
            </h2>
            <p>Teste ao vivo por condomínio e envio direto para o WhatsApp do parceiro</p>
          </div>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} title="Fechar">
            <X size={14} />
          </button>
        </div>

        <div className="filter-chips" style={{ marginBottom: '1rem' }}>
          <button
            type="button"
            className={`filter-chip ${tab === 'report' ? 'active' : ''}`}
            onClick={() => { setTab('report'); setFeedback(null); }}
          >
            <FileText size={13} /> Emitir Relatório
          </button>
          {role === 'admin' && (
            <button
              type="button"
              className={`filter-chip ${tab === 'partners' ? 'active' : ''}`}
              onClick={() => { setTab('partners'); setFeedback(null); }}
            >
              <Users size={13} /> Parceiros &amp; WhatsApp ({partnersList.length})
            </button>
          )}
        </div>

        {feedback && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              marginBottom: '1rem',
              padding: '0.65rem 0.75rem',
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.82rem',
              color: feedback.type === 'ok' ? 'var(--online)' : 'var(--offline)',
              background: feedback.type === 'ok' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
            }}
          >
            {feedback.type === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
            <span>{feedback.text}</span>
          </div>
        )}

        {tab === 'report' ? (
          <>
            <div className="form-grid">
              <div className="form-group">
                <label>Filtrar por Parceiro</label>
                <select value={partner} onChange={(e) => handlePartnerChange(e.target.value)}>
                  <option value="">Todos os parceiros</option>
                  {partners.map((p) => {
                    const rec = partnerRecordByKey.get(p.toLowerCase());
                    return (
                      <option key={p.toLowerCase()} value={p}>
                        {p}{rec?.whatsapp ? ` (${formatWhatsapp(rec.whatsapp)})` : ''}
                      </option>
                    );
                  })}
                </select>
                {selectedPartnerWa && (
                  <span style={{ fontSize: '0.73rem', color: 'var(--primary)', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <Phone size={12} /> WhatsApp salvo: {formatWhatsapp(selectedPartnerWa)} (abre direto na conversa!)
                  </span>
                )}
              </div>

              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ margin: 0 }}>
                    Condomínios para testar e incluir ({effectiveSelectedIds.length}/{visibleCondos.length})
                  </label>
                  <div style={{ display: 'flex', gap: '0.65rem', fontSize: '0.75rem' }}>
                    <button type="button" className="report-link-btn" onClick={() => setSelectedIds(visibleCondos.map((c) => c.id))}>
                      Marcar todos
                    </button>
                    <button type="button" className="report-link-btn" onClick={() => setSelectedIds([])}>
                      Limpar
                    </button>
                  </div>
                </div>

                <div className="report-condo-checklist">
                  {visibleCondos.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '0.5rem' }}>
                      Nenhum condomínio encontrado.
                    </div>
                  ) : (
                    visibleCondos.map((c) => {
                      const checked = effectiveSelectedIds.includes(c.id);
                      const cleanPartner = normalizePartner(c.partner);
                      return (
                        <label key={c.id} className={`report-condo-check ${checked ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCondo(c.id)}
                          />
                          <Building2 size={13} style={{ flexShrink: 0, opacity: 0.75 }} />
                          <span className="report-condo-name">{c.name}</span>
                          {cleanPartner && <span className="report-condo-partner">{cleanPartner}</span>}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="form-group sip-toggle-container" style={{ marginTop: '0.25rem' }}>
                <label className="custom-toggle">
                  <input
                    type="checkbox"
                    checked={liveCheck}
                    onChange={(e) => setLiveCheck(e.target.checked)}
                  />
                  <span className="toggle-slider"></span>
                  <span className={`toggle-label ${liveCheck ? 'active' : ''}`}>
                    Testar os aparelhos selecionados (NVRs/DVRs, Faciais e VPNs) ao vivo antes de gerar
                  </span>
                </label>
              </div>
            </div>

            <div className="modal-actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleOpenWhatsApp}
                disabled={loadingPdf || loadingWa || effectiveSelectedIds.length === 0}
              >
                {loadingWa ? <RefreshCw size={14} className="spin" /> : <MessageCircle size={14} />}
                {loadingWa ? 'Testando...' : selectedPartnerWa ? `WhatsApp (${partner})` : 'Abrir no WhatsApp'}
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={handleDownloadPdf}
                disabled={loadingPdf || loadingWa || effectiveSelectedIds.length === 0}
              >
                {loadingPdf ? <RefreshCw size={14} className="spin" /> : <FileText size={14} />}
                {loadingPdf ? 'Testando e gerando...' : 'Baixar PDF'}
              </button>
            </div>
          </>
        ) : (
          <div>
            <form onSubmit={handleSubmitPartner} className="form-grid" style={{ marginBottom: '1rem' }}>
              <div className="form-grid-2">
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Nome do Parceiro</label>
                  <input
                    type="text"
                    placeholder="Ex: Empresa Parceira A"
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    maxLength={100}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>WhatsApp (com DDD)</label>
                  <input
                    type="text"
                    placeholder="Ex: 15999990000"
                    value={pWhatsapp}
                    onChange={(e) => setPWhatsapp(e.target.value)}
                    maxLength={25}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                {editingPartnerId && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => { setEditingPartnerId(null); setPName(''); setPWhatsapp(''); }}
                  >
                    Cancelar edição
                  </button>
                )}
                <button type="submit" className="primary-btn" disabled={savingPartner}>
                  {editingPartnerId ? <><Pencil size={14} /> Salvar Parceiro</> : <><Plus size={14} /> Cadastrar Parceiro</>}
                </button>
              </div>
            </form>

            <div className="report-condo-checklist" style={{ maxHeight: '220px' }}>
              {partnersList.length === 0 ? (
                <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '0.6rem', textAlign: 'center' }}>
                  Nenhum parceiro cadastrado ainda. Cadastre acima para salvar o WhatsApp e evitar nomes duplicados.
                </div>
              ) : (
                partnersList.map((p) => (
                  <div
                    key={p.id}
                    className="report-condo-check"
                    style={{ justifyContent: 'space-between', cursor: 'default' }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <strong style={{ fontSize: '0.84rem', color: 'var(--text)' }}>{p.name}</strong>
                      <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                        {p.whatsapp ? formatWhatsapp(p.whatsapp) : 'Sem WhatsApp cadastrado'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '0.3rem' }}>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        title="Editar parceiro"
                        onClick={() => {
                          setEditingPartnerId(p.id);
                          setPName(p.name);
                          setPWhatsapp(p.whatsapp || '');
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm danger"
                        title="Excluir parceiro"
                        onClick={async () => {
                          try {
                            await onDeletePartner(p.id);
                            setFeedback({ type: 'ok', text: `Parceiro "${p.name}" removido.` });
                          } catch {
                            setFeedback({ type: 'error', text: 'Erro ao remover parceiro.' });
                          }
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
