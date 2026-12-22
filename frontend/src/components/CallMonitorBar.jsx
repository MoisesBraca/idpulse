import { useState, useEffect } from 'react';
import { PhoneCall, Flame, Users, ChevronDown, ChevronUp, BarChart3 } from 'lucide-react';
import api from '../api/client';
import { getLocal, setLocal } from '../utils/storage';

export default function CallMonitorBar({ activeCondoId, onOpenFullReport, concurrentThreshold = 3, expanded = false }) {
  const [stats, setStats] = useState(null);
  const [collapsed, setCollapsed] = useState(() => (expanded ? false : getLocal('idpulse_callbar_collapsed', false)));

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const params = { days: 1 };
        if (activeCondoId) params.condoId = activeCondoId;
        const res = await api.get('/calls/stats', { params });
        if (!cancelled) setStats(res.data);
      } catch {
        // Silencioso no polling leve
      }
    };

    load();
    const timer = setInterval(load, 5000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [activeCondoId]);

  const toggleCollapse = () => {
    setCollapsed(prev => {
      const next = !prev;
      setLocal('idpulse_callbar_collapsed', next);
      return next;
    });
  };

  const activeCount = stats?.activeCount || 0;
  const totalCalls = stats?.totalCalls || 0;
  const maxConcurrent = stats?.maxConcurrent || 0;
  const peakHour = stats?.peakHour || { hour: 0, count: 0 };
  const byHour = stats?.byHour || Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const activeCalls = stats?.activeCalls || [];
  const currentHour = new Date().getHours();
  const maxBar = Math.max(1, ...byHour.map(h => h.count));
  const isHighDemand = activeCount >= concurrentThreshold;

  return (
    <section className={`call-monitor-bar ${isHighDemand ? 'high-demand' : ''} ${expanded ? 'is-tv-expanded' : ''}`}>
      <div className="call-bar-top">
        <div className="call-bar-kpis">
          <div className={`call-kpi ${activeCount > 0 ? 'kpi-live' : ''} ${isHighDemand ? 'kpi-surge' : ''}`}>
            <PhoneCall size={14} />
            <span className="call-kpi-val">{activeCount}</span>
            <span className="call-kpi-lbl">
              {activeCount === 1 ? 'Em chamada agora' : 'Em chamada agora'}
            </span>
            {isHighDemand && (
              <span className="call-surge-badge">Pico ativo — reforçar equipe</span>
            )}
          </div>

          <div className="call-kpi">
            <BarChart3 size={14} />
            <span className="call-kpi-val">{totalCalls}</span>
            <span className="call-kpi-lbl">Ligações hoje</span>
          </div>

          <div className="call-kpi">
            <Flame size={14} color={peakHour.count > 0 ? '#f59e0b' : undefined} />
            <span className="call-kpi-val">
              {peakHour.count > 0 ? `${String(peakHour.hour).padStart(2, '0')}h (${peakHour.count})` : '--'}
            </span>
            <span className="call-kpi-lbl">Pico de hoje</span>
          </div>

          <div className="call-kpi">
            <Users size={14} />
            <span className="call-kpi-val">{maxConcurrent}</span>
            <span className="call-kpi-lbl">Máx. simultâneas</span>
          </div>
        </div>

        <div className="call-bar-actions">
          <button type="button" className="secondary-btn call-bar-btn" onClick={onOpenFullReport}>
            <BarChart3 size={13} /> Relatório completo
          </button>
          {!expanded && (
            <button
              type="button"
              className="icon-btn"
              onClick={toggleCollapse}
              title={collapsed ? 'Expandir gráfico de ligações' : 'Recolher gráfico'}
            >
              {collapsed ? <ChevronDown size={15} /> : <ChevronUp size={15} />}
            </button>
          )}
        </div>
      </div>

      {(expanded || !collapsed) && (
        <>
          {activeCalls.length > 0 && (
            <div className="active-calls-strip">
              {activeCalls.map(c => (
                <span key={c.deviceId} className="active-call-pill">
                  <PhoneCall size={11} />
                  <strong>{c.condoName}</strong> — {c.deviceName}
                  {c.sipRamal ? ` [${c.sipRamal}]` : ''}
                  <span className="active-call-sec">{c.elapsedSeconds}s</span>
                </span>
              ))}
            </div>
          )}

          <div className="mini-chart-wrap">
            <div className="mini-chart-bars">
              {byHour.map(h => {
                const pct = h.count > 0 ? Math.max(10, Math.round((h.count / maxBar) * 100)) : 3;
                const isPeak = peakHour.count > 0 && h.hour === peakHour.hour;
                const isNow = h.hour === currentHour;
                const showVal = expanded ? h.count > 0 : (isPeak || (isNow && h.count > 0));
                return (
                  <div
                    key={h.hour}
                    className={`mini-bar-col ${isPeak ? 'is-peak' : ''} ${isNow ? 'is-now' : ''}`}
                    title={`${String(h.hour).padStart(2, '0')}h–${String((h.hour + 1) % 24).padStart(2, '0')}h: ${h.count} ligação${h.count !== 1 ? 'ões' : ''}`}
                  >
                    <span className="mini-bar-val">{showVal ? h.count : ''}</span>
                    <div className="mini-bar-track">
                      <div
                        className={`mini-bar-fill ${h.count === 0 ? 'empty' : ''}`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="mini-bar-lbl">
                      {expanded || h.hour % 2 === 0 ? `${String(h.hour).padStart(2, '0')}h` : ''}
                    </span>
                  </div>
                );
              })}
            </div>
          </div>
        </>
      )}
    </section>
  );
}
