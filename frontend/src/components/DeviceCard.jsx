import { useState, useEffect, useRef } from 'react';
import {
  Pencil, RefreshCw, Trash2, UserSquare2, Cpu, AlertTriangle, Building2, Bug,
  Shield, ShieldAlert, ExternalLink, PhoneCall, Power, Video, HardDrive, MoreVertical, Radio,
} from 'lucide-react';

function StatusBadge({ status, loading }) {
  if (loading) return <span className="status-badge status-checking"><RefreshCw size={10} className="spin" /> Verificando</span>;
  if (status === 'online') return <span className="status-badge status-online"><div className="status-dot" /> Online</span>;
  if (status === 'offline') return <span className="status-badge status-offline"><div className="status-dot" /> Offline</span>;
  return <span className="status-badge status-checking">Aguardando</span>;
}

function getSipLabel(device) {
  if (device.sip_registered === true) return 'Registrado (200)';
  if (device.sip_registered === false) {
    const code = device.sip_status;
    if (code === -1) return 'Desabilitado';
    if (code === -2) return 'Erro de login';
    if (code === 0 || code === 100) return 'Conectando...';
    if (code === 401 || code === 403) return `Falha de auth (${code})`;
    if (code === 408) return 'Servidor SIP off (408)';
    if (code === 503) return 'Rede SIP falhou (503)';
    if (code) return `Offline (${code})`;
    return 'Desconectado';
  }
  return 'Aguardando';
}

export default function DeviceCard({
  device, isLoading, onRefresh, onDelete, onEdit, onReboot, onOpenVideo,
  isCritical, offlineSeconds, isAcknowledged, onAcknowledge,
  role, condoName, onSipDiag, vpnOfflineForCondo, highLatencyMs = 250,
  compact = false,
}) {
  const [menuOpen, setMenuOpen] = useState(false);
  const menuRef = useRef(null);

  useEffect(() => {
    if (!menuOpen) return undefined;
    const onDocClick = (e) => {
      if (menuRef.current && !menuRef.current.contains(e.target)) {
        setMenuOpen(false);
      }
    };
    document.addEventListener('mousedown', onDocClick);
    return () => document.removeEventListener('mousedown', onDocClick);
  }, [menuOpen]);

  const isVpn = device.type === 'vpn';
  const isNvr = device.type === 'nvr';
  const isVoip = device.type === 'voip';
  const status = device.status;
  const latency = device.latency;
  const sipRegistered = device.sip_registered;
  const isHighLatency = status === 'online' && highLatencyMs > 0 && latency != null && latency >= highLatencyMs;

  const isSipOffline = !isVpn && !isNvr && !isVoip && device.sip_enabled && sipRegistered === false;
  const isOffline = status === 'offline' || isSipOffline;

  const cardClass = `device-card ${
    status === 'online' && !isSipOffline
      ? 'is-online'
      : isVpn && isOffline
        ? 'is-vpn-offline'
        : isOffline
          ? 'is-offline'
          : ''
  }`;

  const addrDisplay = isVpn
    ? device.ip
    : isNvr && (!device.port || device.port === '0')
      ? `${device.ip} (Ping)`
      : `${device.ip}:${device.port}`;

  const renderAdminMenu = () => {
    if (role !== 'admin') return null;
    return (
      <div className="card-menu-wrap" ref={menuRef}>
        <button
          type="button"
          className={`icon-btn icon-btn-sm ${menuOpen ? 'is-menu-open' : ''}`}
          onClick={() => setMenuOpen((o) => !o)}
          title="Mais ações"
        >
          <MoreVertical size={12} />
        </button>
        {menuOpen && (
          <div className="card-menu-dropdown">
            <button
              type="button"
              className="card-menu-item"
              onClick={() => { setMenuOpen(false); onEdit(device); }}
            >
              <Pencil size={13} /> Editar
            </button>
            {!isVpn && !isNvr && !isVoip && device.sip_enabled && (
              <button
                type="button"
                className="card-menu-item"
                onClick={() => { setMenuOpen(false); onSipDiag(device); }}
              >
                <Bug size={13} /> Diagnóstico SIP
              </button>
            )}
            {!isVpn && !isNvr && !isVoip && onReboot && (
              <button
                type="button"
                className="card-menu-item"
                onClick={() => { setMenuOpen(false); onReboot(device); }}
              >
                <Power size={13} /> Reiniciar aparelho
              </button>
            )}
            <button
              type="button"
              className="card-menu-item danger"
              onClick={() => { setMenuOpen(false); onDelete(device.id); }}
            >
              <Trash2 size={13} /> Excluir
            </button>
          </div>
        )}
      </div>
    );
  };

  if (compact) {
    return (
      <div className={`device-row ${cardClass}`} id={`device-card-${device.id}`}>
        <div className="device-row-main">
          <div className="device-row-name-wrap">
            <strong>{device.name}</strong>
            <div className="device-row-badges">
              {condoName && <span className="device-condo"><Building2 size={9} /> {condoName}</span>}
              <span className={`device-type-badge ${isVpn ? 'badge-vpn' : isVoip ? 'badge-voip' : isNvr ? 'badge-nvr' : ''}`}>
                {isVpn ? <Shield size={10} /> : isVoip ? <Radio size={10} /> : isNvr ? <HardDrive size={10} /> : device.type === 'facial' ? <UserSquare2 size={10} /> : <Cpu size={10} />}
                {isVpn ? 'VPN' : isVoip ? 'VOIP' : isNvr ? 'NVR/DVR' : device.type === 'facial' ? 'FACIAL' : 'CTRL'}
              </span>
              {!isVpn && device.in_call && (
                <span className="device-row-call-pill"><PhoneCall size={10} /> Em chamada</span>
              )}
              {(device.recent_drops_2h || 0) >= 4 && (
                <span className="device-row-warn-pill"><AlertTriangle size={10} /> {device.recent_drops_2h}×/2h</span>
              )}
            </div>
          </div>
        </div>

        <div className="device-row-cell mono">{addrDisplay}</div>

        <div className="device-row-cell mono" style={isHighLatency ? { color: '#fbbf24', fontWeight: 700 } : undefined}>
          {latency != null ? `${latency}ms` : '--'}
        </div>

        <div className="device-row-cell">
          {!isVpn && !isNvr && !isVoip && device.sip_enabled ? (
            <span style={{ fontSize: '0.72rem', color: sipRegistered === true ? 'var(--online)' : sipRegistered === false ? 'var(--offline)' : 'var(--muted)' }}>
              [{device.sip_ramal || 'SIP'}] {sipRegistered === true ? 'OK' : sipRegistered === false ? 'OFF' : '...'}
            </span>
          ) : (
            <span style={{ color: 'var(--muted)', fontSize: '0.72rem' }}>--</span>
          )}
        </div>

        <div className="device-row-cell">
          <StatusBadge status={status} loading={isLoading} />
        </div>

        <div className="device-row-actions">
          {isCritical && !isAcknowledged && !(vpnOfflineForCondo && !isVpn) && (
            <button className="snooze-btn" onClick={() => onAcknowledge(device.id)}>Soneca</button>
          )}
          {device.type === 'facial' && onOpenVideo && (
            <button
              className={`icon-btn icon-btn-sm ${device.rtsp_popup_enabled ? 'rtsp-active-btn' : ''}`}
              onClick={() => onOpenVideo(device)}
              title="Abrir vídeo ao vivo (RTSP)"
            >
              <Video size={12} />
            </button>
          )}
          {!isVpn && !isNvr && !isVoip && (
            <button
              className="icon-btn icon-btn-sm"
              onClick={() => window.open(`http://${device.ip}:${device.port || '80'}`, '_blank', 'noopener,noreferrer')}
              title={`Abrir interface web (http://${device.ip}:${device.port || '80'})`}
            >
              <ExternalLink size={12} />
            </button>
          )}
          <button
            className={`icon-btn icon-btn-sm ${isLoading ? 'loading' : ''}`}
            onClick={() => onRefresh(device)}
            title={isVpn ? 'Testar Ping' : isVoip ? 'Testar SIP OPTIONS' : isNvr ? 'Testar NVR/DVR' : 'Testar Conexão'}
          >
            <RefreshCw size={12} className={isLoading ? 'spin' : ''} />
          </button>
          {renderAdminMenu()}
        </div>
      </div>
    );
  }

  return (
    <div className={cardClass} id={`device-card-${device.id}`}>
      <div className="device-header">
        <div className="device-info">
          <div className="device-name-row">
            <div className="device-name-left">
              <h3>{device.name}</h3>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.3rem' }}>
                {condoName && <span className="device-condo"><Building2 size={9} /> {condoName}</span>}
                <span className={`device-type-badge ${isVpn ? 'badge-vpn' : isVoip ? 'badge-voip' : isNvr ? 'badge-nvr' : ''}`}>
                  {isVpn ? <Shield size={10} /> : isVoip ? <Radio size={10} /> : isNvr ? <HardDrive size={10} /> : device.type === 'facial' ? <UserSquare2 size={10} /> : <Cpu size={10} />}
                  {isVpn ? 'VPN' : isVoip ? 'VOIP' : isNvr ? 'NVR/DVR' : device.type === 'facial' ? 'FACIAL' : 'CTRL'}
                </span>
              </div>
            </div>
            <StatusBadge status={status} loading={isLoading} />
          </div>
        </div>
      </div>

      {!isVpn && device.in_call && (
        <div className="device-in-call">
          <PhoneCall size={12} /> Em chamada agora
        </div>
      )}

      {(device.recent_drops_2h || 0) >= 4 && (
        <div className="device-flapping">
          <AlertTriangle size={12} /> Instável ({device.recent_drops_2h} quedas nas últimas 2h)
        </div>
      )}

      {!isVpn && vpnOfflineForCondo && isOffline && (
        <div className="device-vpn-suppressed">
          <ShieldAlert size={12} /> VPN do local offline (alarme suprimido)
        </div>
      )}

      {isCritical && !isAcknowledged && !(vpnOfflineForCondo && !isVpn) && (
        <div className={`device-critical ${isVpn ? 'device-critical-vpn' : ''}`}>
          {isVpn ? <ShieldAlert size={12} /> : <AlertTriangle size={12} />}
          {isVpn ? `VPN fora há ${offlineSeconds}s` : `Falha há ${offlineSeconds}s`}
          <button className="snooze-btn" onClick={() => onAcknowledge(device.id)}>Soneca</button>
        </div>
      )}
      {isAcknowledged && (
        <div className="device-snoozed">Alarme em Soneca</div>
      )}

      <div className="device-body">
        <div className="detail-row">
          <span className="detail-key">{isVpn ? 'IP VPN' : isVoip ? 'Servidor VoIP' : isNvr ? 'IP CFTV' : 'IP'}</span>
          <span className="detail-val">{addrDisplay}</span>
        </div>
        <div className="detail-row">
          <span className="detail-key">{isVpn ? 'Ping' : isVoip ? 'SIP OPTIONS' : isNvr ? (device.port && device.port !== '0' ? 'TCP' : 'Ping') : 'Latência'}</span>
          <span className="detail-val" style={isHighLatency ? { color: '#fbbf24', fontWeight: 700 } : undefined}>
            {latency != null ? `${latency}ms` : '--'}
            {isHighLatency ? ' ⚠ Alta' : ''}
          </span>
        </div>
        {!isVpn && !isNvr && !isVoip && device.sip_enabled && (
          <div className="detail-row">
            <span className="detail-key">SIP [{device.sip_ramal || 'N/A'}]</span>
            <span className="detail-val" style={{ color: sipRegistered === true ? 'var(--online)' : sipRegistered === false ? 'var(--offline)' : 'var(--muted)' }}>
              {getSipLabel(device)}
            </span>
          </div>
        )}
      </div>

      <div className="device-footer">
        <div className="device-actions">
          {device.type === 'facial' && onOpenVideo && (
            <button
              className={`icon-btn icon-btn-sm ${device.rtsp_popup_enabled ? 'rtsp-active-btn' : ''}`}
              onClick={() => onOpenVideo(device)}
              title={device.rtsp_popup_enabled ? 'Abrir vídeo ao vivo (Pop-up automático ativo)' : 'Abrir vídeo ao vivo (RTSP)'}
            >
              <Video size={12} />
            </button>
          )}
          {!isVpn && !isNvr && !isVoip && (
            <button
              className="icon-btn icon-btn-sm"
              onClick={() => window.open(`http://${device.ip}:${device.port || '80'}`, '_blank', 'noopener,noreferrer')}
              title={`Abrir interface web (http://${device.ip}:${device.port || '80'})`}
            >
              <ExternalLink size={12} />
            </button>
          )}
          <button
            className={`icon-btn icon-btn-sm ${isLoading ? 'loading' : ''}`}
            onClick={() => onRefresh(device)}
            title={isVpn ? 'Testar Ping' : isVoip ? 'Testar SIP OPTIONS' : isNvr ? 'Testar NVR/DVR' : 'Testar Conexão'}
          >
            <RefreshCw size={12} className={isLoading ? 'spin' : ''} />
          </button>
          {renderAdminMenu()}
        </div>
      </div>
    </div>
  );
}
