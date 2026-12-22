import { useState, useEffect } from 'react';
import { FileText, Trash, Download, X } from 'lucide-react';
import api from '../api/client';
import ConfirmModal from './ConfirmModal';

function formatDuration(seconds) {
  if (!seconds || seconds < 1) return '';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${mins}min`;
  if (mins > 0) return `${mins}min ${secs}s`;
  return `${secs}s`;
}

export default function EventsModal({ onClose, role, condos = [] }) {
  const [activeTab, setActiveTab] = useState('events');
  const [events, setEvents] = useState([]);
  const [auditLogs, setAuditLogs] = useState([]);
  const [loading, setLoading] = useState(true);
  const [auditLoading, setAuditLoading] = useState(false);
  const [confirmClear, setConfirmClear] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);
  const [error, setError] = useState('');
  const [condoFilter, setCondoFilter] = useState('');
  const [typeFilter, setTypeFilter] = useState('');
  const [daysFilter, setDaysFilter] = useState('30');

  useEffect(() => {
    if (activeTab !== 'audit' || role !== 'admin') return;
    let active = true;
    api.get('/audit')
      .then((r) => {
        if (active) setAuditLogs(r.data.logs || []);
      })
      .catch(() => {
        if (active) setError('Erro ao carregar logs de auditoria');
      })
      .finally(() => {
        if (active) setAuditLoading(false);
      });
    return () => { active = false; };
  }, [activeTab, role]);

  useEffect(() => {
    let active = true;
    const params = {};
    if (condoFilter) params.condoId = condoFilter;
    if (typeFilter) params.eventType = typeFilter;
    if (daysFilter) params.days = daysFilter;

    api.get('/events', { params })
      .then(r => {
        if (!active) return;
        setEvents(r.data.events || []);
        setError('');
      })
      .catch(() => {
        if (!active) return;
        setError('Erro ao carregar eventos');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => { active = false; };
  }, [condoFilter, typeFilter, daysFilter]);

  const handleClear = async () => {
    try {
      await api.delete('/events');
      setEvents([]);
      setConfirmClear(false);
    } catch (err) {
      setError(err.response?.data?.error || 'Erro ao limpar eventos');
      setConfirmClear(false);
    }
  };

  const handleDownload = async () => {
    setDownloading(true);
    setError('');
    try {
      const params = {};
      if (condoFilter) params.condoId = condoFilter;
      if (typeFilter) params.eventType = typeFilter;
      if (daysFilter) params.days = daysFilter;

      const response = await api.get('/events/download', { params, responseType: 'blob' });
      const blob = new Blob([response.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `eventos_${new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setError('Erro ao exportar relatório Excel');
    } finally {
      setDownloading(false);
    }
  };

  const handleDownloadPdf = async () => {
    setDownloadingPdf(true);
    setError('');
    try {
      const params = {};
      if (condoFilter) params.condoId = condoFilter;
      if (typeFilter) params.eventType = typeFilter;
      if (daysFilter) params.days = daysFilter;

      const response = await api.get('/events/report-pdf', { params, responseType: 'blob' });
      const blob = new Blob([response.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const link = document.createElement('a');
      link.href = url;
      link.download = `relatorio_ocorrencias_${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(link);
      link.click();
      link.remove();
      window.URL.revokeObjectURL(url);
    } catch {
      setError('Erro ao gerar relatório PDF');
    } finally {
      setDownloadingPdf(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      {confirmClear && (
        <ConfirmModal
          message="Excluir todos os registros de log?"
          onCancel={() => setConfirmClear(false)}
          onConfirm={handleClear}
        />
      )}
      <div className="modal" style={{ maxWidth: '720px' }}>
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between' }}>
          <h2><FileText size={20} /> {activeTab === 'audit' ? 'Auditoria do Sistema' : 'Histórico de Eventos'}</h2>
          <button className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        {role === 'admin' && (
          <div className="filter-chips" style={{ marginBottom: '0.75rem' }}>
            <button
              type="button"
              className={`filter-chip ${activeTab === 'events' ? 'active' : ''}`}
              onClick={() => setActiveTab('events')}
            >
              Eventos (Quedas / Retornos)
            </button>
            <button
              type="button"
              className={`filter-chip ${activeTab === 'audit' ? 'active' : ''}`}
              onClick={() => { setAuditLoading(true); setActiveTab('audit'); }}
            >
              Auditoria (Quem fez o quê)
            </button>
          </div>
        )}

        {activeTab === 'audit' ? (
          <div style={{ background: 'var(--bg)', borderRadius: 'var(--radius-sm)', padding: '1rem', maxHeight: '55vh', overflowY: 'auto' }}>
            {auditLoading && <div style={{ color: 'var(--primary)', textAlign: 'center' }}>Carregando auditoria...</div>}
            {!auditLoading && auditLogs.length === 0 && (
              <div style={{ color: 'var(--muted)', textAlign: 'center' }}>Nenhuma ação administrativa registrada ainda.</div>
            )}
            {!auditLoading && auditLogs.map((a) => (
              <div
                key={a.id}
                style={{
                  display: 'flex', gap: '0.75rem', padding: '0.5rem 0',
                  borderBottom: '1px solid var(--border)', fontSize: '0.8rem', alignItems: 'center',
                }}
              >
                <span style={{ color: 'var(--primary)', fontWeight: 700, minWidth: '80px' }}>
                  {a.username}
                </span>
                <span style={{ color: '#fbbf24', fontWeight: 600, minWidth: '130px' }}>
                  {a.action}
                </span>
                <span style={{ color: 'var(--text)', flex: 1 }}>
                  {a.target}{a.details ? ` — ${a.details}` : ''}
                </span>
                <span style={{ color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                  {new Date(a.created_at).toLocaleString('pt-BR')}
                </span>
              </div>
            ))}
          </div>
        ) : (
        <>
        <div className="events-filters">
          <select
            value={condoFilter}
            onChange={(e) => { setLoading(true); setCondoFilter(e.target.value); }}
          >
            <option value="">Todos os condomínios</option>
            {condos.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <select
            value={typeFilter}
            onChange={(e) => { setLoading(true); setTypeFilter(e.target.value); }}
          >
            <option value="">Todos os tipos</option>
            <option value="VPN">VPN</option>
            <option value="HTTP">HTTP (Faciais/Ctrl)</option>
            <option value="SIP">SIP</option>
          </select>
          <select
            value={daysFilter}
            onChange={(e) => { setLoading(true); setDaysFilter(e.target.value); }}
          >
            <option value="1">Últimas 24h</option>
            <option value="7">Últimos 7 dias</option>
            <option value="30">Últimos 30 dias</option>
          </select>
        </div>

        {error && (
          <div style={{ color: 'var(--offline)', marginBottom: '1rem', padding: '0.5rem', background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)' }}>
            {error}
          </div>
        )}
        <div style={{ background: 'var(--bg)', borderRadius: 'var(--radius-sm)', padding: '1rem', maxHeight: '50vh', overflowY: 'auto' }}>
          {loading && <div style={{ color: 'var(--primary)', textAlign: 'center' }}>Carregando dados...</div>}
          {!loading && events.length === 0 && (
            <div style={{ color: 'var(--muted)', textAlign: 'center' }}>Nenhum log encontrado para os filtros selecionados.</div>
          )}
          {!loading && events.map((e, i) => (
            <div
              key={e.id || i}
              style={{
                display: 'flex', gap: '0.75rem', padding: '0.5rem 0',
                borderBottom: '1px solid var(--border)', fontSize: '0.8rem', alignItems: 'center',
              }}
            >
              <span style={{
                color: e.status === 'ONLINE' || e.status === 'SIP OK' || e.status === 'VPN OK'
                  ? 'var(--online)'
                  : e.event_type === 'VPN'
                    ? '#f59e0b'
                    : e.event_type === 'SIP'
                      ? 'var(--primary)'
                      : 'var(--offline)',
                minWidth: '78px', fontWeight: 600,
              }}>
                [{e.status || e.event_type}]
              </span>
              <span style={{ color: 'var(--text)', flex: 1 }}>
                {e.condo_name ? `${e.condo_name} — ` : ''}
                {e.device_name} {e.event_type === 'SIP' && e.sip_ramal && `(RAMAL ${e.sip_ramal})`}
                {e.duration_seconds ? (
                  <span className="event-duration-pill">fora {formatDuration(e.duration_seconds)}</span>
                ) : null}
              </span>
              <span style={{ color: 'var(--muted)' }} className="mono">
                {e.event_type === 'VPN' || !e.port || e.port === '0' ? e.ip : `${e.ip}:${e.port}`}
              </span>
              <span style={{ color: 'var(--primary)', fontWeight: 500, whiteSpace: 'nowrap' }}>
                {new Date(e.created_at).toLocaleString('pt-BR')}
              </span>
            </div>
          ))}
        </div>
        <div className="modal-actions">
          {role === 'admin' && (
            <button
              className="secondary-btn"
              onClick={() => setConfirmClear(true)}
              disabled={events.length === 0}
            >
              <Trash size={14} /> Limpar Logs
            </button>
          )}
          <button className="secondary-btn" onClick={handleDownload} disabled={downloading}>
            <Download size={14} /> {downloading ? 'Excel...' : 'Excel'}
          </button>
          <button className="primary-btn" onClick={handleDownloadPdf} disabled={downloadingPdf}>
            <FileText size={14} /> {downloadingPdf ? 'Gerando PDF...' : 'Exportar PDF'}
          </button>
        </div>
        </>
        )}
      </div>
    </div>
  );
}
