import { useState } from 'react';
import {
  Headphones, Plus, Pencil, Trash2, RefreshCw, ExternalLink,
  Wifi, WifiOff, PauseCircle, CheckCircle2, PowerOff,
} from 'lucide-react';
import ConfirmModal from './ConfirmModal';

function AgentModal({ agent, onClose, onSave }) {
  const isEdit = !!agent;
  const [form, setForm] = useState(
    agent
      ? {
          id: agent.id,
          name: agent.name || '',
          operator_name: agent.operator_name || '',
          ramal: agent.ramal || '',
          ip: agent.ip || '',
          port: agent.port || '80',
          agent_state: agent.agent_state || 'available',
        }
      : {
          name: '',
          operator_name: '',
          ramal: '',
          ip: '',
          port: '80',
          agent_state: 'available',
        }
  );
  const [error, setError] = useState('');
  const [saving, setSaving] = useState(false);

  const handle = (k) => (e) => setForm({ ...form, [k]: e.target.value });

  const submit = async () => {
    setError('');
    if (!form.name.trim()) {
      setError('Preencha o nome da mesa (ex.: Mesa 1).');
      return;
    }
    if (!form.ip.trim()) {
      setError('Preencha o IP do telefone TIP 125i.');
      return;
    }
    setSaving(true);
    try {
      await onSave(form);
      onClose();
    } catch (e) {
      setError(e.response?.data?.error || 'Erro ao salvar mesa/agente.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: '460px' }}>
        <div className="modal-header">
          <h2>
            <span className="modal-icon"><Headphones size={18} /></span>
            {isEdit ? 'Editar Mesa / Agente' : 'Nova Mesa / Agente (TIP 125i)'}
          </h2>
          <p>Cadastre o telefone IP Intelbras TIP 125i da posição de atendimento</p>
        </div>

        {error && (
          <div style={{
            color: 'var(--offline)', marginBottom: '1rem', padding: '0.5rem',
            background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)', fontSize: '0.85rem',
          }}>
            {error}
          </div>
        )}

        <div className="form-grid">
          <div className="form-grid-2">
            <div className="form-group">
              <label>Nome da Mesa</label>
              <input type="text" placeholder="Ex: Mesa 1" value={form.name} onChange={handle('name')} autoFocus />
            </div>
            <div className="form-group">
              <label>Operador (opcional)</label>
              <input type="text" placeholder="Ex: João" value={form.operator_name} onChange={handle('operator_name')} />
            </div>
          </div>

          <div className="form-grid-2">
            <div className="form-group">
              <label>IP do TIP 125i</label>
              <input type="text" placeholder="Ex: 192.168.1.51" value={form.ip} onChange={handle('ip')} />
            </div>
            <div className="form-group">
              <label>Ramal</label>
              <input type="text" placeholder="Ex: 201" value={form.ramal} onChange={handle('ramal')} maxLength={20} />
            </div>
          </div>
        </div>

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="primary-btn" onClick={submit} disabled={saving}>
            {saving ? 'Salvando...' : isEdit ? 'Salvar' : 'Adicionar Mesa'}
          </button>
        </div>
      </div>
    </div>
  );
}

export default function AgentsManager({
  agents = [],
  role,
  onSaveAgent,
  onDeleteAgent,
  onSetAgentState,
  onRefreshAgent,
}) {
  const [showModal, setShowModal] = useState(false);
  const [editing, setEditing] = useState(null);
  const [confirmDel, setConfirmDel] = useState(null);
  const [refreshingId, setRefreshingId] = useState(null);

  const availableCount = agents.filter(a => a.phone_status === 'online' && a.agent_state === 'available').length;

  const handleRefresh = async (ag) => {
    setRefreshingId(ag.id);
    try {
      await onRefreshAgent(ag);
    } finally {
      setRefreshingId(null);
    }
  };

  return (
    <div className="agents-manager">
      <div className="agents-header">
        <div>
          <h3>{availableCount} de {agents.length} mesa{agents.length !== 1 ? 's' : ''} disponível{availableCount !== 1 ? 'is' : ''} agora</h3>
          <p>Os cards abaixo também aparecem automaticamente na parte inferior do <strong>Modo TV</strong>.</p>
        </div>
        {role === 'admin' && (
          <button type="button" className="primary-btn" onClick={() => { setEditing(null); setShowModal(true); }}>
            <Plus size={15} /> Adicionar Mesa (TIP 125i)
          </button>
        )}
      </div>

      {agents.length === 0 ? (
        <div className="empty-state">
          <div className="empty-state-icon"><Headphones size={28} /></div>
          <h3>Nenhuma mesa / agente cadastrado</h3>
          <p>Cadastre os 4 telefones Intelbras TIP 125i da central para monitorar o status e exibir no Modo TV.</p>
        </div>
      ) : (
        <div className="agents-grid">
          {agents.map(ag => {
            const phoneOff = ag.phone_status === 'offline';
            const state = ag.agent_state || 'available';
            const cardTone = phoneOff
              ? 'tone-offline'
              : state === 'available'
                ? 'tone-available'
                : state === 'pause'
                  ? 'tone-pause'
                  : 'tone-offshift';

            return (
              <div key={ag.id} className={`agent-card ${cardTone}`}>
                <div className="agent-card-top">
                  <div className="agent-title-wrap">
                    <div className="agent-icon"><Headphones size={16} /></div>
                    <div>
                      <h4>{ag.name}{ag.operator_name ? ` — ${ag.operator_name}` : ''}</h4>
                      <span className="agent-sub mono">
                        TIP 125i • {ag.ip}{ag.ramal ? ` • Ramal ${ag.ramal}` : ''}
                      </span>
                    </div>
                  </div>
                  <span className={`agent-phone-pill ${phoneOff ? 'off' : 'on'}`}>
                    {phoneOff ? <><WifiOff size={11} /> Offline</> : <><Wifi size={11} /> {ag.latency != null ? `${ag.latency}ms` : 'Online'}</>}
                  </span>
                </div>

                <div className="agent-state-buttons">
                  <button
                    type="button"
                    className={`agent-state-btn ${state === 'available' ? 'active-available' : ''}`}
                    onClick={() => onSetAgentState(ag.id, 'available')}
                  >
                    <CheckCircle2 size={13} /> Disponível
                  </button>
                  <button
                    type="button"
                    className={`agent-state-btn ${state === 'pause' ? 'active-pause' : ''}`}
                    onClick={() => onSetAgentState(ag.id, 'pause')}
                  >
                    <PauseCircle size={13} /> Pausa
                  </button>
                  <button
                    type="button"
                    className={`agent-state-btn ${state === 'offline' ? 'active-offshift' : ''}`}
                    onClick={() => onSetAgentState(ag.id, 'offline')}
                  >
                    <PowerOff size={13} /> Fora de Turno
                  </button>
                </div>

                <div className="agent-card-footer">
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => window.open(`http://${ag.ip}:${ag.port || '80'}`, '_blank', 'noopener,noreferrer')}
                    title={`Abrir interface web do TIP 125i (http://${ag.ip})`}
                  >
                    <ExternalLink size={12} />
                  </button>
                  <button
                    type="button"
                    className="icon-btn icon-btn-sm"
                    onClick={() => handleRefresh(ag)}
                    title="Testar Ping no TIP 125i"
                  >
                    <RefreshCw size={12} className={refreshingId === ag.id ? 'spin' : ''} />
                  </button>
                  {role === 'admin' && (
                    <>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        onClick={() => { setEditing(ag); setShowModal(true); }}
                        title="Editar"
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm danger"
                        onClick={() => setConfirmDel(ag)}
                        title="Excluir"
                      >
                        <Trash2 size={12} />
                      </button>
                    </>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {showModal && (
        <AgentModal
          agent={editing}
          onClose={() => { setShowModal(false); setEditing(null); }}
          onSave={onSaveAgent}
        />
      )}

      {confirmDel && (
        <ConfirmModal
          message={`Remover a mesa "${confirmDel.name}"?`}
          onCancel={() => setConfirmDel(null)}
          onConfirm={async () => {
            const target = confirmDel;
            setConfirmDel(null);
            await onDeleteAgent(target.id);
          }}
        />
      )}
    </div>
  );
}
