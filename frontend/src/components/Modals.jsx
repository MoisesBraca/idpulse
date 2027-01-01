import { useState } from 'react';
import {
  Building2, Plus, Pencil, Tag, Network, KeyRound, Lock, Hash, UserSquare2, Cpu, Phone, Trash2,
  Bug, RefreshCw, CheckCircle, XCircle, HelpCircle, ShieldAlert, Eye, EyeOff, Video, Clock, HardDrive, Radio,
} from 'lucide-react';

function parseVoipContactsJson(raw) {
  if (Array.isArray(raw)) return raw.map((c) => ({ role: c?.role || '', name: c?.name || '', ext: c?.ext || '' }));
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) {
        return parsed.map((c) => ({ role: c?.role || '', name: c?.name || '', ext: c?.ext || '' }));
      }
    } catch { /* ignore */ }
  }
  return [];
}

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME_REGEX = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

export function CondoModal({ condo, existingPartners = [], onClose, onSave }) {
  const isEdit = !!condo;
  const [form, setForm] = useState(
    condo
      ? {
          ...condo,
          city: condo.city || '',
          partner: condo.partner || '',
          notes: condo.notes || '',
          hybrid_enabled: Boolean(condo.hybrid_enabled),
          remote_start: condo.remote_start || '19:00',
          remote_end: condo.remote_end || '07:00',
          remote_weekends_24h: Boolean(condo.remote_weekends_24h),
          voip_instructions: condo.voip_instructions || '',
          voip_contacts: parseVoipContactsJson(condo.voip_contacts_json),
        }
      : {
          name: '',
          city: '',
          partner: '',
          notes: '',
          hybrid_enabled: false,
          remote_start: '19:00',
          remote_end: '07:00',
          remote_weekends_24h: false,
          voip_instructions: '',
          voip_contacts: [],
        }
  );
  const [error, setError] = useState('');

  const handle = (k) => (e) => {
    const val = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm({ ...form, [k]: val });
  };

  const addVoipContact = () => {
    if ((form.voip_contacts || []).length >= 12) return;
    setForm({
      ...form,
      voip_contacts: [...(form.voip_contacts || []), { role: '', name: '', ext: '' }],
    });
  };

  const updateVoipContact = (idx, field, val) => {
    const next = (form.voip_contacts || []).map((c, i) => (i === idx ? { ...c, [field]: val } : c));
    setForm({ ...form, voip_contacts: next });
  };

  const removeVoipContact = (idx) => {
    setForm({
      ...form,
      voip_contacts: (form.voip_contacts || []).filter((_, i) => i !== idx),
    });
  };

  const submit = () => {
    setError('');
    if (!form.name.trim()) {
      setError('Preencha o nome do condomínio.');
      return;
    }
    const cleanContacts = (form.voip_contacts || [])
      .map((c) => ({
        role: String(c.role || '').trim(),
        name: String(c.name || '').trim(),
        ext: String(c.ext || '').trim(),
      }))
      .filter((c) => c.role || c.name || c.ext);
    onSave({
      ...form,
      voip_instructions: String(form.voip_instructions || '').trim(),
      voip_contacts_json: JSON.stringify(cleanContacts),
    });
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal">
        <div className="modal-header">
          <h2>
            <span className="modal-icon"><Building2 size={18} /></span>
            {isEdit ? 'Editar Condomínio' : 'Novo Condomínio'}
          </h2>
          <p>{isEdit ? 'Atualize os dados do local' : 'Cadastre um novo local de monitoramento'}</p>
        </div>
        {error && (
          <div style={{
            color: 'var(--offline)', marginBottom: '1rem', padding: '0.5rem',
            background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)',
            fontSize: '0.875rem',
          }}>
            {error}
          </div>
        )}
        <div className="form-grid">
          <div className="form-group">
            <label>Nome do Condomínio</label>
            <input type="text" placeholder="Ex: Edifício Solar" value={form.name} onChange={handle('name')} autoFocus />
          </div>
          <div className="form-grid-2">
            <div className="form-group">
              <label>Cidade</label>
              <input type="text" placeholder="Ex: São Paulo — SP" value={form.city} onChange={handle('city')} />
            </div>
            <div className="form-group">
              <label>Parceiro / Empresa (opcional)</label>
              <input
                type="text"
                list="idpulse-partners-list"
                placeholder="Ex: FOX Protege, Parceiro A"
                value={form.partner}
                onChange={handle('partner')}
                maxLength={100}
              />
              {existingPartners.length > 0 && (
                <datalist id="idpulse-partners-list">
                  {existingPartners.map((p) => (
                    <option key={p.toLowerCase()} value={p} />
                  ))}
                </datalist>
              )}
            </div>
          </div>
          <div className="form-group">
            <label>Observações / Contato / Provedor (opcional)</label>
            <textarea
              rows={3}
              maxLength={500}
              placeholder="Ex: Provedor Vivo Fibra • Zelador João (15) 99999-0000 • MikroTik 172.20.x.1"
              value={form.notes}
              onChange={handle('notes')}
              className="form-textarea"
            />
          </div>

          <div className="form-section sip-section" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
            <div className="form-section-title">
              <Clock size={13} /> Portaria Híbrida (Pop-up de Vídeo)
            </div>
            <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: '0.6rem' }}>
              Restringe o pop-up automático de vídeo ao horário da portaria remota. As ligações continuam sendo contabilizadas 24h normalmente.
            </p>
            <div className="form-group sip-toggle-container" style={{ marginBottom: form.hybrid_enabled ? '0.75rem' : 0 }}>
              <label className="custom-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(form.hybrid_enabled)}
                  onChange={handle('hybrid_enabled')}
                />
                <span className="toggle-slider"></span>
                <span className={`toggle-label ${form.hybrid_enabled ? 'active' : ''}`}>
                  Condomínio híbrido (definir horário da remota)
                </span>
              </label>
            </div>
            {form.hybrid_enabled && (
              <>
                <div className="form-grid-2">
                  <div className="form-group" style={{ marginBottom: '0.5rem' }}>
                    <label>Início da Remota</label>
                    <input
                      type="time"
                      value={form.remote_start || '19:00'}
                      onChange={handle('remote_start')}
                    />
                  </div>
                  <div className="form-group" style={{ marginBottom: '0.5rem' }}>
                    <label>Fim da Remota</label>
                    <input
                      type="time"
                      value={form.remote_end || '07:00'}
                      onChange={handle('remote_end')}
                    />
                  </div>
                </div>
                <div className="form-group sip-toggle-container" style={{ marginTop: '0.4rem', marginBottom: 0 }}>
                  <label className="custom-toggle">
                    <input
                      type="checkbox"
                      checked={Boolean(form.remote_weekends_24h)}
                      onChange={handle('remote_weekends_24h')}
                    />
                    <span className="toggle-slider"></span>
                    <span className={`toggle-label ${form.remote_weekends_24h ? 'active' : ''}`}>
                      Remota 24h aos sábados e domingos
                    </span>
                  </label>
                </div>
              </>
            )}
          </div>

          <div className="form-section sip-section" style={{ marginTop: '0.5rem', marginBottom: 0 }}>
            <div className="form-section-title">
              <Phone size={13} /> Central VoIP — Procedimentos &amp; Contatos Rápidos
            </div>
            <p style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: '0.6rem' }}>
              Exibido automaticamente na Central VoIP quando uma facial deste condomínio ligar (1 regra por linha).
            </p>
            <div className="form-group" style={{ marginBottom: '0.65rem' }}>
              <label>Procedimentos do Condomínio</label>
              <textarea
                rows={3}
                maxLength={2000}
                placeholder={'Ex:\nEntregas iFood: confirmar nome e apto antes de liberar.\nPrestadores: exigir documento com foto.\nApós 22h: direcionar ocorrências ao Síndico ou Ronda.'}
                value={form.voip_instructions || ''}
                onChange={handle('voip_instructions')}
                className="form-textarea"
              />
            </div>

            <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.4rem' }}>
              <label style={{ fontSize: '0.78rem', fontWeight: 600, color: 'var(--muted)' }}>
                Contatos de Discagem Rápida ({(form.voip_contacts || []).length}/12)
              </label>
              <button
                type="button"
                className="secondary-btn"
                style={{ fontSize: '0.72rem', padding: '0.24rem 0.55rem' }}
                onClick={addVoipContact}
                disabled={(form.voip_contacts || []).length >= 12}
              >
                <Plus size={12} /> Adicionar contato
              </button>
            </div>

            {(form.voip_contacts || []).length > 0 && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                {form.voip_contacts.map((ct, idx) => (
                  <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 1fr 1fr auto', gap: '0.35rem', alignItems: 'center' }}>
                    <input
                      type="text"
                      placeholder="Cargo (Síndico)"
                      value={ct.role}
                      maxLength={40}
                      onChange={(e) => updateVoipContact(idx, 'role', e.target.value)}
                    />
                    <input
                      type="text"
                      placeholder="Nome"
                      value={ct.name}
                      maxLength={60}
                      onChange={(e) => updateVoipContact(idx, 'name', e.target.value)}
                    />
                    <input
                      type="text"
                      placeholder="Ramal / Tel"
                      value={ct.ext}
                      maxLength={30}
                      onChange={(e) => updateVoipContact(idx, 'ext', e.target.value)}
                    />
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm danger"
                      title="Remover contato"
                      onClick={() => removeVoipContact(idx)}
                    >
                      <Trash2 size={13} />
                    </button>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="primary-btn" onClick={submit}>
            {isEdit ? <><Pencil size={16} /> Salvar</> : <><Plus size={16} /> Adicionar</>}
          </button>
        </div>
      </div>
    </div>
  );
}

export function DeviceModal({ device, activeCondoId, onClose, onSave }) {
  const isEdit = !!device;
  const [form, setForm] = useState(
    device
      ? {
          ...device,
          senha: '',
          sip_ramal: device.sip_ramal || '',
          rtsp_url: device.rtsp_url || '',
          rtsp_popup_enabled: Boolean(device.rtsp_popup_enabled),
          hide_open_door: Boolean(device.hide_open_door),
          suppress_condo_alerts: device.suppress_condo_alerts !== false,
        }
      : {
          name: '',
          ip: '',
          port: '80',
          login: 'admin',
          senha: 'admin',
          type: 'facial',
          sip_enabled: false,
          sip_ramal: '',
          rtsp_url: '',
          rtsp_popup_enabled: false,
          hide_open_door: false,
          suppress_condo_alerts: true,
        }
  );
  const [error, setError] = useState('');
  const [showPassword, setShowPassword] = useState(false);
  const isVpn = form.type === 'vpn';
  const isNvr = form.type === 'nvr';
  const isVoip = form.type === 'voip';

  const handle = (k) => (e) => {
    const val = e.target.type === 'checkbox' ? e.target.checked : e.target.value;
    setForm({ ...form, [k]: val });
  };

  const submit = () => {
    setError('');
    const ip = (form.ip || '').trim();
    const portStr = (form.port || '').toString().trim();
    const portNum = isVpn
      ? 0
      : isNvr
        ? (portStr === '' ? 0 : Number(portStr))
        : isVoip
          ? Number(portStr || '5060')
          : Number(portStr || '80');
    const sipRamal = (form.sip_ramal || '').trim();

    if (!(form.name || '').trim()) {
      setError('Preencha o nome do aparelho.');
      return;
    }
    if (!ip) {
      setError(isVpn ? 'Preencha o endereço IP da VPN.' : isVoip ? 'Preencha o IP ou domínio do Servidor VoIP.' : 'Preencha o endereço IP.');
      return;
    }
    if (!IPV4_REGEX.test(ip) && !HOSTNAME_REGEX.test(ip)) {
      setError('Formato de IP ou hostname inválido (ex: 192.168.1.100).');
      return;
    }
    if (!isVpn && !(isNvr && portNum === 0) && (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)) {
      setError('Porta inválida (deve ser um número entre 1 e 65535).');
      return;
    }
    if (!isVpn && !isNvr && !isVoip && sipRamal.length > 20) {
      setError('O ramal SIP deve ter no máximo 20 caracteres.');
      return;
    }
    onSave({
      ...form,
      ip,
      port: String(portNum),
      sip_ramal: (isVpn || isNvr || isVoip) ? '' : sipRamal,
      sip_enabled: (isVpn || isNvr || isVoip) ? false : form.sip_enabled,
      rtsp_url: form.type === 'facial' ? (form.rtsp_url || '').trim() : '',
      rtsp_popup_enabled: form.type === 'facial' ? Boolean(form.rtsp_popup_enabled) : false,
      hide_open_door: (form.type === 'facial' || form.type === 'centralizadora') ? Boolean(form.hide_open_door) : false,
      suppress_condo_alerts: (isVpn || isVoip) ? form.suppress_condo_alerts !== false : false,
      condo_id: form.condo_id || activeCondoId,
    });
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal modal-wide" style={{ maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header">
          <h2>
            <span className="modal-icon">{isEdit ? <Pencil size={18} /> : <Plus size={18} />}</span>
            {isEdit ? 'Editar Aparelho' : 'Adicionar Aparelho'}
          </h2>
          <p>Preencha os dados de conexão do dispositivo</p>
        </div>

        {error && (
          <div style={{
            color: 'var(--offline)', marginBottom: '1rem', padding: '0.5rem',
            background: 'rgba(239,68,68,0.1)', borderRadius: 'var(--radius-sm)',
            fontSize: '0.875rem',
          }}>
            {error}
          </div>
        )}

        <div className="form-section">
          <div className="form-section-title"><Tag size={13} /> Identificação</div>
          <div className="form-group">
            <label>Nome / Ponto</label>
            <div className="input-wrapper">
              <span className="input-icon"><Tag size={14} /></span>
              <input type="text" placeholder="Ex: Portaria Principal" value={form.name} onChange={handle('name')} autoFocus />
            </div>
          </div>
          <div className="form-group">
            <label>Tipo de Aparelho</label>
            <div className="type-cards">
              <button
                type="button"
                className={`type-card ${form.type === 'facial' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, type: 'facial' })}
              >
                <UserSquare2 size={22} />
                <span className="type-card-name">Facial</span>
                <span className="type-card-sub">Control iD</span>
              </button>
              <button
                type="button"
                className={`type-card ${form.type === 'centralizadora' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, type: 'centralizadora', sip_enabled: false })}
              >
                <Cpu size={22} />
                <span className="type-card-name">Centralizadora</span>
                <span className="type-card-sub">iDBox / Outros</span>
              </button>
              <button
                type="button"
                className={`type-card ${form.type === 'vpn' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, type: 'vpn', sip_enabled: false, suppress_condo_alerts: true })}
              >
                <ShieldAlert size={22} />
                <span className="type-card-name">VPN / Link</span>
                <span className="type-card-sub">Ping ICMP</span>
              </button>
              <button
                type="button"
                className={`type-card ${form.type === 'nvr' ? 'active' : ''}`}
                onClick={() => setForm({ ...form, type: 'nvr', sip_enabled: false, rtsp_popup_enabled: false, port: form.port === '80' ? '37777' : form.port })}
              >
                <HardDrive size={22} />
                <span className="type-card-name">NVR / DVR</span>
                <span className="type-card-sub">CFTV • TCP/Ping</span>
              </button>
            </div>
          </div>
        </div>

        <div className="form-section">
          <div className="form-section-title">
            <Network size={13} /> {isVpn ? 'Endereço da VPN (Ping ICMP)' : isVoip ? 'Servidor VoIP / PABX (SIP OPTIONS UDP/TCP)' : isNvr ? 'Conexão do NVR / DVR (TCP ou Ping)' : 'Rede HTTP'}
          </div>
          {isVpn ? (
            <>
              <div className="form-group">
                <label>IP da VPN</label>
                <div className="input-wrapper">
                  <span className="input-icon"><Network size={14} /></span>
                  <input type="text" placeholder="Ex: 10.8.0.15" value={form.ip} onChange={handle('ip')} />
                </div>
              </div>
              <div className="form-group sip-toggle-container" style={{ marginTop: '0.75rem' }}>
                <label className="custom-toggle">
                  <input
                    type="checkbox"
                    checked={form.suppress_condo_alerts !== false}
                    onChange={handle('suppress_condo_alerts')}
                  />
                  <span className="toggle-slider"></span>
                  <span className={`toggle-label ${form.suppress_condo_alerts !== false ? 'active' : ''}`}>
                    Silenciar alarmes das faciais deste local quando esta VPN cair
                  </span>
                </label>
              </div>
            </>
          ) : isVoip ? (
            <>
              <div className="form-grid-2">
                <div className="form-group">
                  <label>IP ou Domínio do Servidor VoIP</label>
                  <div className="input-wrapper">
                    <span className="input-icon"><Radio size={14} /></span>
                    <input type="text" placeholder="Ex: pabx.empresa.com.br ou IP" value={form.ip} onChange={handle('ip')} />
                  </div>
                </div>
                <div className="form-group">
                  <label>Porta SIP (padrão 5060)</label>
                  <div className="input-wrapper">
                    <span className="input-icon"><Hash size={14} /></span>
                    <input type="text" placeholder="5060" value={form.port === '0' ? '5060' : form.port} onChange={handle('port')} />
                  </div>
                </div>
              </div>
              <div className="form-group sip-toggle-container" style={{ marginTop: '0.75rem' }}>
                <label className="custom-toggle">
                  <input
                    type="checkbox"
                    checked={form.suppress_condo_alerts !== false}
                    onChange={handle('suppress_condo_alerts')}
                  />
                  <span className="toggle-slider"></span>
                  <span className={`toggle-label ${form.suppress_condo_alerts !== false ? 'active' : ''}`}>
                    Suprimir alarmes de SIP OFF das faciais quando este Servidor VoIP cair
                  </span>
                </label>
              </div>
            </>
          ) : isNvr ? (
            <div className="form-grid-2">
              <div className="form-group">
                <label>Endereço IP do NVR / DVR</label>
                <div className="input-wrapper">
                  <span className="input-icon"><Network size={14} /></span>
                  <input type="text" placeholder="Ex: 172.16.x.200" value={form.ip} onChange={handle('ip')} />
                </div>
              </div>
              <div className="form-group">
                <label>Porta TCP (vazio = Ping)</label>
                <div className="input-wrapper">
                  <span className="input-icon"><Hash size={14} /></span>
                  <input type="text" placeholder="37777 / 8000 / 554" value={form.port === '0' ? '' : form.port} onChange={handle('port')} />
                </div>
              </div>
            </div>
          ) : (
            <>
              <div className="form-grid-2">
                <div className="form-group">
                  <label>Endereço IP</label>
                  <div className="input-wrapper">
                    <span className="input-icon"><Network size={14} /></span>
                    <input type="text" placeholder="192.168.1.100" value={form.ip} onChange={handle('ip')} />
                  </div>
                </div>
                <div className="form-group">
                  <label>Porta</label>
                  <div className="input-wrapper">
                    <span className="input-icon"><Hash size={14} /></span>
                    <input type="text" placeholder="80" value={form.port} onChange={handle('port')} />
                  </div>
                </div>
              </div>
              <div className="form-grid-2" style={{ marginTop: '1rem' }}>
                <div className="form-group">
                  <label>Login HTTP</label>
                  <div className="input-wrapper">
                    <span className="input-icon"><KeyRound size={14} /></span>
                    <input type="text" value={form.login} onChange={handle('login')} />
                  </div>
                </div>
                <div className="form-group">
                  <label>{isEdit ? 'Senha HTTP (vazio = manter)' : 'Senha HTTP'}</label>
                  <div className="input-wrapper password-input-wrap">
                    <span className="input-icon"><Lock size={14} /></span>
                    <input
                      type={showPassword ? 'text' : 'password'}
                      value={form.senha}
                      onChange={handle('senha')}
                      placeholder={isEdit ? '••••••' : ''}
                    />
                    <button
                      type="button"
                      className="password-eye-btn"
                      onClick={() => setShowPassword(s => !s)}
                      title={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                      aria-label={showPassword ? 'Ocultar senha' : 'Mostrar senha'}
                    >
                      {showPassword ? <EyeOff size={15} /> : <Eye size={15} />}
                    </button>
                  </div>
                </div>
              </div>
            </>
          )}
        </div>

        {form.type === 'facial' && (
          <div className="form-section sip-section">
            <div className="form-section-title"><Phone size={13} /> Monitoramento SIP</div>
            <p className="sip-hint" style={{ fontSize: '0.75rem', color: 'var(--muted)', marginBottom: '0.5rem' }}>
              Verifica independentemente se a facial está registrada no PABX em nuvem.
            </p>
            <div className="form-group sip-toggle-container" style={{ marginTop: '0.5rem' }}>
              <label className="custom-toggle">
                <input type="checkbox" checked={form.sip_enabled} onChange={handle('sip_enabled')} />
                <span className="toggle-slider"></span>
                <span className={`toggle-label ${form.sip_enabled ? 'active' : ''}`}>
                  Ativar alerta para queda do ramal SIP
                </span>
              </label>
            </div>
            {form.sip_enabled && (
              <div className="form-group" style={{ marginTop: '0.5rem' }}>
                <label>Número do Ramal SIP (opcional, p/ identificação)</label>
                <div className="input-wrapper">
                  <span className="input-icon"><Hash size={14} /></span>
                  <input type="text" placeholder="Ex: 1001" value={form.sip_ramal || ''} onChange={handle('sip_ramal')} maxLength={20} />
                </div>
              </div>
            )}

            <div className="form-section-title" style={{ marginTop: '1rem' }}>
              <Video size={13} /> Vídeo ao Vivo (RTSP)
            </div>
            <div className="form-group sip-toggle-container" style={{ marginTop: '0.4rem' }}>
              <label className="custom-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(form.rtsp_popup_enabled)}
                  onChange={handle('rtsp_popup_enabled')}
                />
                <span className="toggle-slider"></span>
                <span className={`toggle-label ${form.rtsp_popup_enabled ? 'active' : ''}`}>
                  Abrir pop-up com vídeo ao vivo quando esta facial ligar
                </span>
              </label>
            </div>
            <div className="form-group sip-toggle-container" style={{ marginTop: '0.45rem' }}>
              <label className="custom-toggle">
                <input
                  type="checkbox"
                  checked={Boolean(form.hide_open_door)}
                  onChange={handle('hide_open_door')}
                />
                <span className="toggle-slider"></span>
                <span className={`toggle-label ${form.hide_open_door ? 'active' : ''}`}>
                  Ocultar botão Abrir Porta (equipamento só leitura, ex.: placa veicular KC1)
                </span>
              </label>
            </div>
            <div className="form-group" style={{ marginTop: '0.5rem' }}>
              <label>URL RTSP personalizada (vazio = automático: rtsp://login:senha@IP:554/main_stream)</label>
              <div className="input-wrapper">
                <span className="input-icon"><Video size={14} /></span>
                <input
                  type="text"
                  placeholder={`rtsp://${form.login || 'admin'}:senha@${form.ip || 'IP'}:554/main_stream`}
                  value={form.rtsp_url || ''}
                  onChange={handle('rtsp_url')}
                  maxLength={255}
                />
              </div>
            </div>
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Cancelar</button>
          <button type="button" className="primary-btn" onClick={submit}>
            {isEdit ? <><Pencil size={16} /> Salvar</> : <><Plus size={16} /> Adicionar Aparelho</>}
          </button>
        </div>
      </div>
    </div>
  );
}

const SIP_CODE_MAP = {
  "-2": { label: "Erro de Login", icon: XCircle, color: "var(--offline)", desc: "Falha ao autenticar no dispositivo. Verifique login/senha." },
  "-1": { label: "Desabilitado", icon: HelpCircle, color: "var(--muted)", desc: "SIP não está habilitado no dispositivo." },
  "0": { label: "Conectando...", icon: RefreshCw, color: "var(--warning)", desc: "Aguardando conexão com servidor SIP." },
  "100": { label: "Conectando...", icon: RefreshCw, color: "var(--warning)", desc: "Tentativa de conexão em andamento." },
  "200": { label: "Registrado", icon: CheckCircle, color: "var(--online)", desc: "Dispositivo registrado no PABX com sucesso." },
  "401": { label: "Falha de Autenticação", icon: XCircle, color: "var(--offline)", desc: "Credenciais SIP inválidas no PABX." },
  "403": { label: "Falha de Autenticação", icon: XCircle, color: "var(--offline)", desc: "Acesso negado pelo servidor SIP." },
  "408": { label: "Servidor não responde", icon: XCircle, color: "var(--offline)", desc: "Servidor SIP não respondeu dentro do tempo limite." },
  "503": { label: "Falha de Rede", icon: XCircle, color: "var(--offline)", desc: "Dispositivo não conseguiu conectar à rede SIP." },
};

export function SipDiagModal({ device, result, loading, onClose, onRetry }) {
  const sipCode = result?.sipStatus != null ? String(result.sipStatus) : null;
  const codeInfo = sipCode ? SIP_CODE_MAP[sipCode] : null;

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: '480px' }}>
        <div className="modal-header">
          <h2>
            <span className="modal-icon"><Bug size={18} /></span>
            Diagnóstico SIP
          </h2>
          <p>{device.name} — Ramal {device.sip_ramal || "N/A"}</p>
        </div>

        {loading && (
          <div style={{ textAlign: 'center', padding: '2rem' }}>
            <RefreshCw size={24} className="spin" style={{ color: 'var(--primary)' }} />
            <p style={{ marginTop: '1rem', color: 'var(--muted)' }}>Testando conexão SIP...</p>
          </div>
        )}

        {!loading && result && (
          <div style={{ padding: '0 0 1rem' }}>
            {result.success === false ? (
              <div style={{
                padding: '1rem', borderRadius: 'var(--radius-sm)',
                background: 'rgba(239,68,68,0.1)', color: 'var(--offline)',
                fontSize: '0.875rem',
              }}>
                <strong>Falha no diagnóstico</strong>
                <p style={{ marginTop: '0.5rem', wordBreak: 'break-all' }}>
                  {result.error || result.step || 'Erro desconhecido'}
                </p>
              </div>
            ) : (
              <>
                {codeInfo ? (
                  <div style={{ textAlign: 'center', padding: '1.5rem' }}>
                    <codeInfo.icon size={48} style={{ color: codeInfo.color }} />
                    <h3 style={{ color: codeInfo.color, margin: '0.75rem 0 0.25rem' }}>{codeInfo.label}</h3>
                    <p style={{ fontSize: '0.875rem', color: 'var(--muted)' }}>{codeInfo.desc}</p>
                    <div style={{
                      marginTop: '1rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)',
                      background: 'var(--surface)', fontFamily: 'monospace', fontSize: '0.8rem',
                    }}>
                      Código SIP: <strong>{result.sipStatus}</strong>
                      {result.inCall != null && <> | Em chamada: <strong>{result.inCall ? 'Sim' : 'Não'}</strong></>}
                    </div>
                  </div>
                ) : (
                  <div style={{ textAlign: 'center', padding: '1.5rem' }}>
                    <HelpCircle size={48} style={{ color: 'var(--warning)' }} />
                    <h3 style={{ margin: '0.75rem 0 0.25rem' }}>Código desconhecido: {result.sipStatus}</h3>
                    <p style={{ fontSize: '0.875rem', color: 'var(--muted)' }}>
                      O dispositivo retornou um status não mapeado.
                    </p>
                  </div>
                )}

                <div style={{
                  marginTop: '1rem', padding: '0.75rem', borderRadius: 'var(--radius-sm)',
                  background: 'var(--surface)', fontFamily: 'monospace', fontSize: '0.75rem',
                  lineHeight: 1.5,
                }}>
                  <div>Session obtida: {result.session ? 'Sim' : 'Não'}</div>
                  {result.error && <div style={{ color: 'var(--offline)' }}>Erro: {result.error}</div>}
                </div>
              </>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
          {!loading && (
            <button type="button" className="primary-btn" onClick={onRetry}>
              <RefreshCw size={16} /> Testar Novamente
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
