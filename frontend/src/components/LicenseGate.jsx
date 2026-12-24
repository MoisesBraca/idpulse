import { useState } from 'react';
import { ShieldAlert, KeyRound, RefreshCw, CheckCircle2 } from 'lucide-react';
import api from '../api/client';

const STATUS_TITLES = {
  unlicensed: 'Ativação de Licença Necessária',
  disabled: 'Acesso Temporariamente Desativado',
  expired: 'Licença Vencida',
  machine_mismatch: 'Licença Vinculada a Outro Computador',
  offline_expired: 'Revalidação Online Necessária',
  clock_tampered: 'Data/Hora do Computador Inválida',
  tampered: 'Assinatura de Licença Inválida',
  invalid: 'Chave de Licença Inválida',
};

export default function LicenseGate({ license, onUpdated }) {
  const [licenseKey, setLicenseKey] = useState('');
  const [loading, setLoading] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [feedback, setFeedback] = useState(null);

  const title = STATUS_TITLES[license?.status] || 'Licença Inativa';

  const handleActivate = async (e) => {
    e.preventDefault();
    if (!licenseKey.trim()) {
      setFeedback({ type: 'error', text: 'Digite a chave de licença fornecida pelo suporte.' });
      return;
    }
    setLoading(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/license/activate', { licenseKey: licenseKey.trim() });
      if (data?.license) {
        onUpdated(data.license);
      }
      setFeedback({ type: 'ok', text: 'Licença ativada com sucesso!' });
    } catch (err) {
      const lic = err.response?.data?.license;
      if (lic) onUpdated(lic);
      setFeedback({
        type: 'error',
        text: err.response?.data?.error || 'Não foi possível ativar esta chave.',
      });
    } finally {
      setLoading(false);
    }
  };

  const handleRefresh = async () => {
    setRefreshing(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/license/refresh');
      if (data?.license) {
        onUpdated(data.license);
        if (data.license.active) {
          setFeedback({ type: 'ok', text: 'Licença reativada! Carregando painel...' });
        } else {
          setFeedback({ type: 'error', text: data.license.message || 'A licença continua inativa.' });
        }
      }
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao verificar licença.' });
    } finally {
      setRefreshing(false);
    }
  };

  return (
    <div style={{
      minHeight: '100vh',
      display: 'flex',
      alignItems: 'center',
      justifyContent: 'center',
      padding: '1.5rem',
      background: 'var(--bg)',
    }}>
      <div className="modal" style={{ maxWidth: '460px', width: '100%' }}>
        <div className="modal-header" style={{ marginBottom: '1rem' }}>
          <h2 style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
            <span className="modal-icon" style={{ background: 'rgba(239,68,68,0.15)', color: 'var(--offline)' }}>
              <ShieldAlert size={18} />
            </span>
            {title}
          </h2>
          <p style={{ marginTop: '0.35rem', color: 'var(--muted-light)' }}>
            {license?.message || 'Entre em contato com o administrador para ativar ou regularizar o acesso.'}
          </p>
        </div>

        {license?.clientName && (
          <div style={{
            padding: '0.6rem 0.75rem',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(148,163,184,0.08)',
            border: '1px solid var(--border)',
            fontSize: '0.8rem',
            marginBottom: '1rem',
            color: 'var(--muted-light)',
          }}>
            <div><strong>Cliente:</strong> {license.clientName}</div>
            {license.licenseKeyMasked && <div><strong>Chave:</strong> <span className="mono">{license.licenseKeyMasked}</span></div>}
          </div>
        )}

        {feedback && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            gap: '0.45rem',
            padding: '0.6rem 0.75rem',
            marginBottom: '1rem',
            borderRadius: 'var(--radius-sm)',
            fontSize: '0.82rem',
            color: feedback.type === 'ok' ? 'var(--online)' : 'var(--offline)',
            background: feedback.type === 'ok' ? 'rgba(16,185,129,0.12)' : 'rgba(239,68,68,0.12)',
          }}>
            {feedback.type === 'ok' ? <CheckCircle2 size={15} /> : <ShieldAlert size={15} />}
            <span>{feedback.text}</span>
          </div>
        )}

        <form onSubmit={handleActivate} className="form-grid">
          <div className="form-group">
            <label>Chave de Licença</label>
            <input
              type="text"
              className="mono"
              placeholder="Ex: IDP-A1B2-C3D4-E5F6"
              value={licenseKey}
              onChange={(e) => setLicenseKey(e.target.value.toUpperCase())}
              autoFocus
            />
          </div>

          <div className="modal-actions" style={{ justifyContent: 'space-between', flexWrap: 'wrap', gap: '0.5rem' }}>
            {license?.configured && (
              <button type="button" className="secondary-btn" onClick={handleRefresh} disabled={refreshing || loading}>
                <RefreshCw size={14} className={refreshing ? 'spin' : ''} />
                {refreshing ? 'Verificando...' : 'Verificar Novamente'}
              </button>
            )}
            <button type="submit" className="primary-btn" disabled={loading || refreshing}>
              <KeyRound size={14} /> {loading ? 'Ativando...' : 'Ativar Licença'}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
}
