import { useState, useEffect } from 'react';
import {
  Activity, ShieldAlert, Wifi, WifiOff, PhoneCall, CheckCircle2,
  Minimize2, Flame, AlertTriangle, Headphones, PauseCircle, PowerOff,
} from 'lucide-react';
import CallMonitorBar from './CallMonitorBar';

export default function TvMode({ devices, condos, agents = [], companyName, concurrentThreshold, onExit }) {
  const [now, setNow] = useState(() => new Date());

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 1000);
    const onKey = (e) => {
      if (e.key === 'Escape') onExit();
    };
    window.addEventListener('keydown', onKey);
    return () => {
      clearInterval(t);
      window.removeEventListener('keydown', onKey);
    };
  }, [onExit]);

  const condoMap = {};
  condos.forEach(c => { condoMap[c.id] = c.name; });

  const vpns = devices.filter(d => d.type === 'vpn');
  const vpnsOnline = vpns.filter(d => d.status === 'online').length;
  const onlineCount = devices.filter(d => d.status === 'online').length;
  const offlineDevices = devices
    .filter(d => d.status === 'offline' || (d.sip_enabled && d.sip_registered === false))
    .sort((a, b) => (a.type === 'vpn' ? -1 : b.type === 'vpn' ? 1 : 0));
  const flappingDevices = devices.filter(
    d => d.status === 'online' && (d.recent_drops_2h || 0) >= 4
  );
  const activeCalls = devices.filter(d => d.in_call);

  const timeStr = now.toLocaleTimeString('pt-BR');
  const dateStr = now.toLocaleDateString('pt-BR', {
    weekday: 'long', day: '2-digit', month: 'long', year: 'numeric',
  });

  return (
    <div className="tv-mode-overlay">
      <header className="tv-header">
        <div className="tv-brand">
          <div className="sidebar-logo-icon"><Activity size={20} /></div>
          <div>
            <h1>ID Pulse • Central de Monitoramento</h1>
            <span>{companyName || 'Grupo FOX Protege — Serviços e Sistemas'}</span>
          </div>
        </div>

        <div className="tv-clock-wrap">
          <div className="tv-clock">{timeStr}</div>
          <div className="tv-date">{dateStr}</div>
        </div>

        <button type="button" className="secondary-btn" onClick={onExit}>
          <Minimize2 size={15} /> Sair do Modo TV (ESC)
        </button>
      </header>

      <div className="tv-kpis">
        <div className={`tv-kpi ${vpnsOnline < vpns.length ? 'tv-kpi-amber' : 'tv-kpi-green'}`}>
          <ShieldAlert size={26} />
          <div>
            <div className="tv-kpi-val">{vpnsOnline}/{vpns.length}</div>
            <div className="tv-kpi-lbl">VPNs Online</div>
          </div>
        </div>

        <div className="tv-kpi tv-kpi-green">
          <Wifi size={26} />
          <div>
            <div className="tv-kpi-val">{onlineCount}/{devices.length}</div>
            <div className="tv-kpi-lbl">Equipamentos Online</div>
          </div>
        </div>

        <div className={`tv-kpi ${offlineDevices.length > 0 ? 'tv-kpi-red' : 'tv-kpi-muted'}`}>
          <WifiOff size={26} />
          <div>
            <div className="tv-kpi-val">{offlineDevices.length}</div>
            <div className="tv-kpi-lbl">Offline / Falha SIP</div>
          </div>
        </div>

        <div className={`tv-kpi ${activeCalls.length >= concurrentThreshold ? 'tv-kpi-amber' : activeCalls.length > 0 ? 'tv-kpi-blue' : 'tv-kpi-muted'}`}>
          <PhoneCall size={26} />
          <div>
            <div className="tv-kpi-val">{activeCalls.length}</div>
            <div className="tv-kpi-lbl">Em Chamada Agora</div>
          </div>
        </div>
      </div>

      <div className="tv-main">
        {offlineDevices.length === 0 && flappingDevices.length === 0 ? (
          <div className="tv-all-ok tv-all-ok-compact">
            <CheckCircle2 size={28} color="var(--online)" />
            <div className="tv-all-ok-text">
              <h2>CENTRAL 100% OPERACIONAL</h2>
              <p>
                Todos os {devices.length} equipamentos e {vpns.length} túneis VPN estão online e respondendo normalmente.
              </p>
            </div>
          </div>
        ) : (
          <div className="tv-alerts-grid">
            {offlineDevices.map(d => {
              const isVpn = d.type === 'vpn';
              const sipOnly = d.status === 'online' && d.sip_enabled && d.sip_registered === false;
              const secs = d.offline_since
                ? Math.max(1, Math.round((now.getTime() - new Date(d.offline_since).getTime()) / 1000))
                : 0;
              return (
                <div key={d.id} className={`tv-alert-card ${isVpn ? 'is-vpn' : 'is-offline'}`}>
                  <div className="tv-alert-top">
                    <span className="tv-alert-tag">
                      {isVpn ? '🚨 VPN OFFLINE' : sipOnly ? '📞 FALHA SIP' : '🔴 OFFLINE'}
                    </span>
                    {secs > 0 && <span className="tv-alert-time">há {secs}s</span>}
                  </div>
                  <div className="tv-alert-condo">{condoMap[d.condo_id] || 'Condomínio'}</div>
                  <div className="tv-alert-name">{d.name}</div>
                  <div className="tv-alert-ip mono">{isVpn ? d.ip : `${d.ip}:${d.port}`}</div>
                </div>
              );
            })}

            {flappingDevices.map(d => (
              <div key={`flap-${d.id}`} className="tv-alert-card is-flapping">
                <div className="tv-alert-top">
                  <span className="tv-alert-tag">
                    <Flame size={13} /> INSTABILIDADE CRÔNICA
                  </span>
                  <span className="tv-alert-time">{d.recent_drops_2h} quedas / 2h</span>
                </div>
                <div className="tv-alert-condo">{condoMap[d.condo_id] || 'Condomínio'}</div>
                <div className="tv-alert-name">{d.name}</div>
                <div className="tv-alert-ip mono">
                  <AlertTriangle size={12} /> {d.ip} • Online agora, mas oscilando
                </div>
              </div>
            ))}
          </div>
        )}
      </div>

      <div className={`tv-footer-chart ${agents.length > 0 ? 'has-agents' : ''}`}>
        <CallMonitorBar
          activeCondoId={null}
          onOpenFullReport={onExit}
          concurrentThreshold={concurrentThreshold}
          expanded
        />
      </div>

      {agents.length > 0 && (
        <section className="tv-agents-section">
          <div className="tv-agents-title">
            <Headphones size={15} />
            <span>
              MESAS DE ATENDIMENTO (TIP 125i) • {agents.filter(a => a.phone_status === 'online' && a.agent_state === 'available').length} de {agents.length} disponíveis
            </span>
          </div>
          <div className="tv-agents-grid">
            {agents.map(ag => {
              const phoneOff = ag.phone_status === 'offline';
              const state = ag.agent_state || 'available';
              const cls = phoneOff
                ? 'is-offline'
                : state === 'available'
                  ? 'is-available'
                  : state === 'pause'
                    ? 'is-pause'
                    : 'is-offshift';
              return (
                <div key={ag.id} className={`tv-agent-card ${cls}`}>
                  <div className="tv-agent-top">
                    <span className="tv-agent-name">
                      <Headphones size={14} /> {ag.name}{ag.operator_name ? ` — ${ag.operator_name}` : ''}
                    </span>
                    <span className="tv-agent-ramal mono">
                      {ag.ramal ? `R. ${ag.ramal}` : ag.ip}
                    </span>
                  </div>
                  <div className="tv-agent-status">
                    {phoneOff ? (
                      <><WifiOff size={15} /> TIP OFFLINE</>
                    ) : state === 'available' ? (
                      <><CheckCircle2 size={15} /> DISPONÍVEL</>
                    ) : state === 'pause' ? (
                      <><PauseCircle size={15} /> EM PAUSA</>
                    ) : (
                      <><PowerOff size={15} /> FORA DE TURNO</>
                    )}
                  </div>
                  <div className="tv-agent-meta mono">
                    TIP 125i • {ag.ip} • {phoneOff ? 'Sem resposta' : `${ag.latency ?? '--'}ms`}
                  </div>
                </div>
              );
            })}
          </div>
        </section>
      )}
    </div>
  );
}
