import { useState, useEffect } from 'react';
import { ClipboardList, Send, CheckCircle2, AlertTriangle, X, Clock, User } from 'lucide-react';
import api from '../api/client';

function getDefaultShiftLabel() {
  const hr = new Date().getHours();
  if (hr >= 6 && hr < 18) return 'Turno Diurno (07h–19h)';
  return 'Turno Noturno (19h–07h)';
}

export default function ShiftHandoverModal({ devices = [], role, onClose }) {
  const [handovers, setHandovers] = useState([]);
  const [loading, setLoading] = useState(true);
  const [shiftLabel, setShiftLabel] = useState(getDefaultShiftLabel);
  const [notes, setNotes] = useState('');
  const [notifyTelegram, setNotifyTelegram] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const canRegister = role === 'admin' || role === 'operator';

  const failingCount = devices.filter(
    (d) => d.status === 'offline' || (d.type === 'facial' && d.sip_enabled && d.sip_registered === false)
  ).length;
  const onlineCount = Math.max(0, devices.length - failingCount);

  useEffect(() => {
    let active = true;
    api.get('/handovers')
      .then(({ data }) => {
        if (active) setHandovers(data?.handovers || []);
      })
      .catch(() => {
        if (active) setFeedback({ type: 'error', text: 'Erro ao carregar histórico de passagens.' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const handleSubmit = async (e) => {
    e.preventDefault();
    if (!canRegister || saving) return;
    setSaving(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/handovers', {
        shift_label: shiftLabel,
        notes,
        notify_telegram: notifyTelegram,
      });
      if (data?.handover) {
        setHandovers((prev) => [data.handover, ...prev]);
      }
      setNotes('');
      setFeedback({ type: 'ok', text: 'Passagem de plantão registrada com sucesso!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao registrar passagem.' });
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: '640px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
          <div>
            <h2>
              <span className="modal-icon"><ClipboardList size={18} /></span>
              Passagem de Plantão (Troca de Turno)
            </h2>
            <p>Salva automaticamente o retrato dos equipamentos + observações para o próximo turno</p>
          </div>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} title="Fechar">
            <X size={14} />
          </button>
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

        {canRegister && (
          <form onSubmit={handleSubmit} className="form-section sip-section" style={{ marginTop: 0, marginBottom: '1.15rem' }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: '0.5rem', marginBottom: '0.75rem' }}>
              <span style={{ fontSize: '0.78rem', fontWeight: 700, color: 'var(--text)' }}>
                Retrato Atual da Central:
              </span>
              <div style={{ display: 'flex', gap: '0.5rem', fontSize: '0.75rem', fontWeight: 700 }}>
                <span style={{ color: 'var(--online)' }}>✅ {onlineCount} Online</span>
                <span style={{ color: failingCount > 0 ? 'var(--offline)' : 'var(--muted)' }}>
                  🔴 {failingCount} com falha
                </span>
              </div>
            </div>

            <div className="form-group">
              <label>Turno</label>
              <select value={shiftLabel} onChange={(e) => setShiftLabel(e.target.value)}>
                <option value="Turno Diurno (07h–19h)">Turno Diurno (07h–19h)</option>
                <option value="Turno Noturno (19h–07h)">Turno Noturno (19h–07h)</option>
                <option value="Plantão Especial / Fim de Semana">Plantão Especial / Fim de Semana</option>
              </select>
            </div>

            <div className="form-group">
              <label>Observações / Pendências para o próximo operador</label>
              <textarea
                rows={3}
                maxLength={1000}
                placeholder="Ex: Chamado aberto na Vivo para o condomínio X • Zelador avisado sobre facial Y • Sem demais ocorrências."
                value={notes}
                onChange={(e) => setNotes(e.target.value)}
                className="form-textarea"
              />
            </div>

            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.75rem' }}>
              <label className="custom-toggle">
                <input
                  type="checkbox"
                  checked={notifyTelegram}
                  onChange={(e) => setNotifyTelegram(e.target.checked)}
                />
                <span className="toggle-slider"></span>
                <span className={`toggle-label ${notifyTelegram ? 'active' : ''}`} style={{ fontSize: '0.78rem' }}>
                  Enviar resumo no Telegram
                </span>
              </label>

              <button type="submit" className="primary-btn" disabled={saving}>
                <Send size={14} /> {saving ? 'Registrando...' : 'Registrar Passagem'}
              </button>
            </div>
          </form>
        )}

        <div>
          <div className="form-section-title" style={{ marginBottom: '0.6rem' }}>
            <Clock size={13} /> Histórico de Plantões ({handovers.length})
          </div>
          {loading ? (
            <div style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--muted)', fontSize: '0.82rem' }}>
              Carregando histórico...
            </div>
          ) : handovers.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '1.25rem', color: 'var(--muted)', fontSize: '0.82rem' }}>
              Nenhuma passagem de plantão registrada ainda.
            </div>
          ) : (
            <div className="handover-list">
              {handovers.map((h) => (
                <div key={h.id} className="handover-card">
                  <div className="handover-card-top">
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                      <strong>{h.shift_label || 'Troca de Turno'}</strong>
                      <span className="handover-user">
                        <User size={11} /> {h.username}
                      </span>
                    </div>
                    <span className="handover-date">
                      {new Date(h.created_at).toLocaleString('pt-BR')}
                    </span>
                  </div>
                  <div className="handover-stats">
                    <span style={{ color: 'var(--online)' }}>✅ {h.online_count} Online</span>
                    <span style={{ color: h.offline_count > 0 ? 'var(--offline)' : 'var(--muted)' }}>
                      🔴 {h.offline_count} Falhas
                    </span>
                  </div>
                  {h.offline_count > 0 && h.offline_summary && (
                    <pre className="handover-pending">{h.offline_summary}</pre>
                  )}
                  {h.notes && (
                    <div className="handover-notes">{h.notes}</div>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
        </div>
      </div>
    </div>
  );
}
