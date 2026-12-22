import { useState, useEffect, useCallback } from 'react';
import {
  PhoneCall, Flame, Users, Clock, Download, Building2, BarChart3, FileText,
  ArrowUpRight, Sparkles, Send, Grid3X3, MessageSquare, Calendar,
} from 'lucide-react';
import api from '../api/client';

const DAY_LABELS = ['Seg', 'Ter', 'Qua', 'Qui', 'Sex', 'Sáb', 'Dom'];
const DONUT_COLORS = ['#a3e635', '#65a30d', '#22c55e', '#4d7c0f', '#3f6212', '#334155'];
const QUICK_PROMPTS = [
  'Qual o pico da noite?',
  'Qual condomínio mais ligou?',
  'Quais aparelhos ou VPNs caíram?',
];

function useCountUp(target, duration = 520) {
  const num = Number(target) || 0;
  const [display, setDisplay] = useState(num);

  useEffect(() => {
    let rafId = 0;
    const start = performance.now();
    const step = (now) => {
      const progress = Math.min(1, (now - start) / duration);
      const eased = 1 - Math.pow(1 - progress, 3);
      setDisplay(Math.round(num * eased));
      if (progress < 1) rafId = requestAnimationFrame(step);
    };
    rafId = requestAnimationFrame(step);
    return () => cancelAnimationFrame(rafId);
  }, [num, duration]);

  return display;
}

function formatDuration(seconds) {
  if (!seconds || seconds < 1) return '--';
  const mins = Math.floor(seconds / 60);
  const secs = seconds % 60;
  if (mins > 0) return `${mins}m ${secs}s`;
  return `${secs}s`;
}

function todayIso() {
  const d = new Date();
  const y = d.getFullYear();
  const m = String(d.getMonth() + 1).padStart(2, '0');
  const day = String(d.getDate()).padStart(2, '0');
  return `${y}-${m}-${day}`;
}

export default function CallsAnalytics({ condos = [], concurrentThreshold = 3 }) {
  const [days, setDays] = useState('1');
  const [startDate, setStartDate] = useState(todayIso);
  const [endDate, setEndDate] = useState(todayIso);
  const [condoId, setCondoId] = useState('');
  const [stats, setStats] = useState(null);
  const [loading, setLoading] = useState(true);
  const [downloading, setDownloading] = useState(false);
  const [downloadingPdf, setDownloadingPdf] = useState(false);

  const [question, setQuestion] = useState('');
  const [askAnswer, setAskAnswer] = useState(
    'Clique em uma pergunta rápida abaixo ou digite o nome de um condomínio para consultar os dados reais da central.'
  );
  const [asking, setAsking] = useState(false);

  const buildFilterParams = useCallback(() => {
    const params = {};
    if (days === 'custom' && startDate) {
      params.startDate = startDate;
      params.endDate = endDate || startDate;
    } else {
      params.days = days;
    }
    if (condoId) params.condoId = condoId;
    return params;
  }, [days, startDate, endDate, condoId]);

  useEffect(() => {
    let cancelled = false;

    const load = async () => {
      try {
        const res = await api.get('/calls/stats', { params: buildFilterParams() });
        if (!cancelled) {
          setStats(res.data);
          setLoading(false);
        }
      } catch {
        if (!cancelled) setLoading(false);
      }
    };

    load();
    const timer = setInterval(load, 10000);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [buildFilterParams]);

  const handleExport = async () => {
    setDownloading(true);
    try {
      const res = await api.get('/calls/download', { params: buildFilterParams(), responseType: 'blob' });
      const blob = new Blob([res.data], {
        type: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
      });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `atendimentos_${days === 'custom' ? `${startDate}_a_${endDate}` : new Date().toISOString().slice(0, 10)}.xlsx`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch { /* ignore */ }
    finally {
      setDownloading(false);
    }
  };

  const handleExportPdf = async () => {
    setDownloadingPdf(true);
    try {
      const res = await api.get('/calls/report-pdf', { params: buildFilterParams(), responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `relatorio_atendimentos_${days === 'custom' ? `${startDate}_a_${endDate}` : new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch { /* ignore */ }
    finally {
      setDownloadingPdf(false);
    }
  };

  const handleAsk = async (promptText) => {
    const text = (promptText ?? question).trim();
    if (!text || asking) return;
    setAsking(true);
    setQuestion(text);
    try {
      const res = await api.post('/calls/ask', { question: text });
      setAskAnswer(res.data?.answer || 'Sem resposta para esta consulta.');
    } catch (err) {
      setAskAnswer(err.response?.data?.error || 'Erro ao consultar dados da central.');
    } finally {
      setAsking(false);
    }
  };

  const byHour = stats?.byHour || Array.from({ length: 24 }, (_, hour) => ({ hour, count: 0 }));
  const maxBar = Math.max(1, ...byHour.map(h => h.count));
  const peakHour = stats?.peakHour || { hour: 0, count: 0 };
  const byCondo = stats?.byCondo || [];
  const maxCondo = Math.max(1, ...byCondo.map(c => c.count));
  const recentCalls = stats?.recentCalls || [];
  const currentHour = new Date().getHours();
  const totalCalls = stats?.totalCalls || 0;
  const animatedTotalCalls = useCountUp(totalCalls, 580);
  const deltaPct = stats?.deltaPct;
  const weekdaySharePct = stats?.weekdaySharePct ?? 0;
  const after18Pct = stats?.after18Pct ?? 0;

  // Heatmap 7x24
  const heatmap = Array.isArray(stats?.heatmap) && stats.heatmap.length === 7
    ? stats.heatmap
    : Array.from({ length: 7 }, () => Array(24).fill(0));
  let maxHeat = 0;
  let peakCell = { day: 0, hour: 0, count: 0 };
  for (let d = 0; d < 7; d++) {
    for (let h = 0; h < 24; h++) {
      const val = heatmap[d]?.[h] || 0;
      if (val > maxHeat) {
        maxHeat = val;
        peakCell = { day: d, hour: h, count: val };
      }
    }
  }

  const getHeatLevel = (val) => {
    if (!val || maxHeat === 0) return 0;
    const ratio = val / maxHeat;
    if (ratio >= 0.78) return 4;
    if (ratio >= 0.5) return 3;
    if (ratio >= 0.25) return 2;
    return 1;
  };

  // Donut Chart slices (top 5 condos + Outros)
  const topCondos = byCondo.slice(0, 5);
  const othersCount = byCondo.slice(5).reduce((sum, c) => sum + c.count, 0);
  const donutItems = [
    ...topCondos.map((c, idx) => ({
      name: c.condoName,
      count: c.count,
      color: DONUT_COLORS[idx % DONUT_COLORS.length],
    })),
    ...(othersCount > 0 ? [{ name: 'Outros', count: othersCount, color: DONUT_COLORS[5] }] : []),
  ];
  const donutTotal = donutItems.reduce((s, i) => s + i.count, 0);
  const donutRadius = 54;
  const donutCircumference = 2 * Math.PI * donutRadius;
  const donutSegments = donutItems.reduce((acc, item) => {
    const fraction = donutTotal > 0 ? item.count / donutTotal : 0;
    const length = fraction * donutCircumference;
    const prevOffset = acc.length > 0 ? acc[acc.length - 1].nextOffset : 0;
    acc.push({
      ...item,
      length,
      offset: prevOffset,
      nextOffset: prevOffset + length,
      pct: donutTotal > 0 ? Math.round(fraction * 100) : 0,
    });
    return acc;
  }, []);

  // Automatic Insight copy
  const topCondo = byCondo[0];
  const topCondoPct = topCondo && totalCalls > 0 ? Math.round((topCondo.count / totalCalls) * 100) : 0;
  const filledBars = totalCalls > 0
    ? Math.max(2, Math.min(10, Math.round((Math.max(topCondoPct, after18Pct, 35) / 100) * 10)))
    : 0;

  return (
    <div className="calls-analytics">
      <div className="calls-toolbar">
        <div className="filter-chips" style={{ flexWrap: 'wrap', alignItems: 'center' }}>
          {[
            { id: '1', label: 'Hoje' },
            { id: '7', label: 'Últimos 7 dias' },
            { id: '30', label: 'Últimos 30 dias' },
            { id: 'custom', label: 'Período' },
          ].map(p => (
            <button
              key={p.id}
              type="button"
              className={`filter-chip ${days === p.id ? 'active' : ''}`}
              onClick={() => { setLoading(true); setDays(p.id); }}
            >
              {p.id === 'custom' && <Calendar size={12} style={{ marginRight: 4, display: 'inline' }} />}
              {p.label}
            </button>
          ))}
          {days === 'custom' && (
            <div className="calls-date-range">
              <label>
                <span>De</span>
                <input
                  type="date"
                  className="calls-date-input"
                  value={startDate}
                  max={endDate || undefined}
                  onChange={(e) => { setLoading(true); setStartDate(e.target.value); }}
                />
              </label>
              <label>
                <span>Até</span>
                <input
                  type="date"
                  className="calls-date-input"
                  value={endDate}
                  min={startDate || undefined}
                  onChange={(e) => { setLoading(true); setEndDate(e.target.value); }}
                />
              </label>
            </div>
          )}
        </div>

        <div className="calls-toolbar-right">
          <select
            className="calls-select"
            value={condoId}
            onChange={(e) => { setLoading(true); setCondoId(e.target.value); }}
          >
            <option value="">Todos os condomínios</option>
            {condos.map(c => (
              <option key={c.id} value={c.id}>{c.name}</option>
            ))}
          </select>
          <button type="button" className="secondary-btn" onClick={handleExport} disabled={downloading}>
            <Download size={14} /> {downloading ? 'Excel...' : 'Excel'}
          </button>
          <button type="button" className="primary-btn" onClick={handleExportPdf} disabled={downloadingPdf}>
            <FileText size={14} /> {downloadingPdf ? 'Gerando PDF...' : 'Exportar PDF'}
          </button>
        </div>
      </div>

      {/* Row 1: 4 Executive Bento KPI Cards */}
      <div className="bento-kpi-grid">
        <div className="bento-kpi-card">
          <div className="bento-kpi-top">
            <span className="bento-kpi-label"><BarChart3 size={13} /> Total de Ligações</span>
            <span className="bento-kpi-badge"><ArrowUpRight size={15} /></span>
          </div>
          <div className="bento-kpi-bottom">
            <span className="bento-kpi-val">{animatedTotalCalls}</span>
            {deltaPct !== null && deltaPct !== undefined ? (
              <span className={`bento-delta ${deltaPct >= 0 ? 'up' : 'down'}`}>
                {deltaPct >= 0 ? '▲' : '▼'} {deltaPct >= 0 ? `+${deltaPct}%` : `${deltaPct}%`}
              </span>
            ) : (
              <span className="bento-delta neutral">Sem base ant.</span>
            )}
          </div>
        </div>

        <div className={`bento-kpi-card ${(stats?.activeCount || 0) >= concurrentThreshold ? 'is-surge' : ''}`}>
          <div className="bento-kpi-top">
            <span className="bento-kpi-label"><PhoneCall size={13} /> Em Chamada Agora</span>
            <span className="bento-kpi-badge"><ArrowUpRight size={15} /></span>
          </div>
          <div className="bento-kpi-bottom">
            <span className="bento-kpi-val">{stats?.activeCount || 0}</span>
            <span className="bento-delta neutral">
              <Users size={11} /> Máx. {stats?.maxConcurrent || 0} simult.
            </span>
          </div>
        </div>

        <div className="bento-kpi-card">
          <div className="bento-kpi-top">
            <span className="bento-kpi-label"><Flame size={13} /> Horário de Pico</span>
            <span className="bento-kpi-badge"><ArrowUpRight size={15} /></span>
          </div>
          <div className="bento-kpi-bottom">
            <span className="bento-kpi-val">
              {peakHour.count > 0 ? `${String(peakHour.hour).padStart(2, '0')}h` : '--'}
            </span>
            <span className="bento-delta up">
              {peakHour.count > 0 ? `${peakHour.count} lig.` : 'Sem pico'}
            </span>
          </div>
        </div>

        <div className="bento-kpi-card">
          <div className="bento-kpi-top">
            <span className="bento-kpi-label"><Clock size={13} /> Duração Média</span>
            <span className="bento-kpi-badge"><ArrowUpRight size={15} /></span>
          </div>
          <div className="bento-kpi-bottom">
            <span className="bento-kpi-val">{formatDuration(stats?.avgDuration)}</span>
            <span className="bento-delta neutral">Após 18h: {after18Pct}%</span>
          </div>
        </div>
      </div>

      {/* Row 2: Hero 24h Bar Chart + Donut Chart */}
      <div className="bento-mid-grid">
        <div className="calls-panel">
          <div className="calls-panel-header">
            <h3><BarChart3 size={16} /> Frequência de Ligações por Hora (00h – 23h)</h3>
            <span className="calls-panel-hint">
              <span className="legend-dot peak" /> Pico &nbsp;
              <span className="legend-dot now" /> Hora atual
            </span>
          </div>

          {loading && !stats ? (
            <div style={{ textAlign: 'center', padding: '2.5rem', color: 'var(--muted)' }}>Carregando gráfico...</div>
          ) : (
            <div className="full-chart-bars">
              {byHour.map(h => {
                const pct = h.count > 0 ? Math.max(8, Math.round((h.count / maxBar) * 100)) : 2;
                const isPeak = peakHour.count > 0 && h.hour === peakHour.hour;
                const isNow = h.hour === currentHour;
                return (
                  <div
                    key={h.hour}
                    className={`full-bar-col ${isPeak ? 'is-peak' : ''} ${isNow ? 'is-now' : ''}`}
                    title={`${String(h.hour).padStart(2, '0')}h: ${h.count} ligação${h.count !== 1 ? 'ões' : ''}`}
                  >
                    {isPeak ? (
                      <span className="bento-peak-pill">▲ {h.count}</span>
                    ) : (
                      <span className="full-bar-val">{h.count > 0 ? h.count : ''}</span>
                    )}
                    <div className="full-bar-track">
                      <div
                        className={`full-bar-fill ${h.count === 0 ? 'empty' : ''}`}
                        style={{ height: `${pct}%` }}
                      />
                    </div>
                    <span className="full-bar-lbl">{String(h.hour).padStart(2, '0')}h</span>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="calls-panel">
          <div className="calls-panel-header">
            <h3><Building2 size={16} /> Demanda por Condomínio</h3>
            {topCondo && (
              <span className="bento-peak-pill">{topCondoPct}% líder</span>
            )}
          </div>

          {donutTotal === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: '0.84rem', padding: '2rem 0', textAlign: 'center' }}>
              Nenhuma ligação registrada neste período.
            </div>
          ) : (
            <>
              <div className="bento-donut-body">
                <div className="bento-donut-svg-wrap">
                  <svg width="148" height="148" viewBox="0 0 148 148">
                    <circle
                      cx="74"
                      cy="74"
                      r={donutRadius}
                      fill="none"
                      stroke="#1e2326"
                      strokeWidth="18"
                    />
                    {donutSegments.map((seg, idx) => (
                      <circle
                        key={`${seg.name}-${idx}`}
                        cx="74"
                        cy="74"
                        r={donutRadius}
                        fill="none"
                        stroke={seg.color}
                        strokeWidth="18"
                        strokeDasharray={`${Math.max(0, seg.length - 2)} ${donutCircumference}`}
                        strokeDashoffset={-seg.offset}
                        transform="rotate(-90 74 74)"
                        strokeLinecap="butt"
                      />
                    ))}
                  </svg>
                  <div className="bento-donut-center">
                    <span className="bento-donut-total">{donutTotal}</span>
                    <span className="bento-donut-sub">Total</span>
                  </div>
                </div>

                <div className="bento-donut-legend">
                  {donutSegments.map((seg, idx) => (
                    <div key={`${seg.name}-${idx}`} className="bento-donut-item">
                      <span className="bento-donut-item-left">
                        <span className="bento-donut-dot" style={{ background: seg.color }} />
                        <span className="bento-donut-name" title={seg.name}>{seg.name}</span>
                      </span>
                      <span className="bento-donut-val">{seg.count} ({seg.pct}%)</span>
                    </div>
                  ))}
                </div>
              </div>

              {topCondo && (
                <div className="bento-donut-note">
                  <strong>{topCondo.condoName}</strong> concentra <strong>{topCondoPct}%</strong> da demanda do período, com tempo médio de <strong>{formatDuration(topCondo.avgDuration)}</strong> por atendimento.
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Row 3: Neon-Lime Insights + 7x24 Heatmap + Ask Data */}
      <div className="bento-bottom-grid">
        <div className="bento-insights-card">
          <span className="bento-insights-pill">
            <Sparkles size={13} /> Insights Operacionais
          </span>

          <div className="bento-insights-text">
            {totalCalls === 0 ? (
              <>Sem ligações registradas neste período. Assim que as faciais SIP registrarem chamadas, os destaques aparecem aqui.</>
            ) : (
              <>
                Pico de demanda às
                <span className="bento-insights-highlight">{String(peakHour.hour).padStart(2, '0')}h</span>
                com {peakHour.count} ligações.{' '}
                {topCondo
                  ? <><strong>{topCondo.condoName}</strong> lidera com <span className="bento-insights-highlight">{topCondoPct}%</span> do movimento.</>
                  : <>Turno após 18h representa <span className="bento-insights-highlight">{after18Pct}%</span> do total.</>}
              </>
            )}
          </div>

          <div className="bento-insights-bars" aria-hidden="true">
            {Array.from({ length: 10 }, (_, idx) => (
              <span
                key={idx}
                className={`bento-insights-seg ${idx < filledBars ? 'filled' : ''}`}
              />
            ))}
          </div>
        </div>

        <div className="calls-panel">
          <div className="calls-panel-header">
            <h3><Grid3X3 size={15} /> Mapa de Calor: Dia × Hora</h3>
            <span className="calls-panel-hint">
              Baixo
              <span style={{ display: 'inline-flex', gap: '3px', margin: '0 4px' }}>
                <span className="bento-heatmap-cell" style={{ width: 10, height: 10 }} />
                <span className="bento-heatmap-cell lvl-1" style={{ width: 10, height: 10 }} />
                <span className="bento-heatmap-cell lvl-2" style={{ width: 10, height: 10 }} />
                <span className="bento-heatmap-cell lvl-3" style={{ width: 10, height: 10 }} />
                <span className="bento-heatmap-cell lvl-4" style={{ width: 10, height: 10 }} />
              </span>
              Alto
            </span>
          </div>

          <div className="bento-heatmap-wrap">
            <div className="bento-heatmap-hours">
              <span />
              {Array.from({ length: 24 }, (_, hr) => (
                <span key={hr} style={{ textAlign: 'center' }}>
                  {hr % 6 === 0 ? `${String(hr).padStart(2, '0')}h` : ''}
                </span>
              ))}
            </div>
            {DAY_LABELS.map((label, dayIdx) => (
              <div key={label} className="bento-heatmap-row">
                <span className="bento-heatmap-day">{label}</span>
                {Array.from({ length: 24 }, (_, hr) => {
                  const val = heatmap[dayIdx]?.[hr] || 0;
                  const lvl = getHeatLevel(val);
                  return (
                    <div
                      key={hr}
                      className={`bento-heatmap-cell ${lvl > 0 ? `lvl-${lvl}` : ''}`}
                      title={`${label} ${String(hr).padStart(2, '0')}h: ${val} ligação${val !== 1 ? 'ões' : ''}`}
                    />
                  );
                })}
              </div>
            ))}
          </div>

          <div className="bento-heatmap-footer">
            <div>
              <div className="bento-hm-stat-lbl">Pico na grade</div>
              <div className="bento-hm-stat-val">
                {peakCell.count > 0 ? `${DAY_LABELS[peakCell.day]} ${String(peakCell.hour).padStart(2, '0')}h` : '--'}
              </div>
            </div>
            <div>
              <div className="bento-hm-stat-lbl">Dias úteis</div>
              <div className="bento-hm-stat-val">{weekdaySharePct}%</div>
            </div>
            <div>
              <div className="bento-hm-stat-lbl">Após 18h</div>
              <div className="bento-hm-stat-val">{after18Pct}%</div>
            </div>
          </div>
        </div>

        <div className="calls-panel bento-ask-card">
          <div>
            <div className="calls-panel-header" style={{ marginBottom: '0.5rem' }}>
              <h3><MessageSquare size={15} /> Consultar Dados da Central</h3>
            </div>
            <div className="bento-ask-answer">
              {asking ? 'Consultando banco local...' : askAnswer}
            </div>
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
            <div className="bento-ask-chips">
              {QUICK_PROMPTS.map(p => (
                <button
                  key={p}
                  type="button"
                  className="bento-ask-chip"
                  onClick={() => handleAsk(p)}
                  disabled={asking}
                >
                  {p}
                </button>
              ))}
            </div>
            <form
              className="bento-ask-form"
              onSubmit={(e) => {
                e.preventDefault();
                handleAsk();
              }}
            >
              <input
                type="text"
                value={question}
                onChange={(e) => setQuestion(e.target.value)}
                placeholder="Pergunte sobre condomínio, pico, VPN..."
                maxLength={140}
              />
              <button type="submit" className="bento-ask-send" disabled={asking} title="Consultar">
                <Send size={15} />
              </button>
            </form>
          </div>
        </div>
      </div>

      {/* Row 4: Full Ranking + Recent Calls */}
      <div className="calls-bottom-grid">
        <div className="calls-panel">
          <div className="calls-panel-header">
            <h3><Building2 size={16} /> Ranking Completo por Condomínio</h3>
          </div>
          {byCondo.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: '0.85rem', padding: '1rem 0' }}>
              Nenhuma ligação registrada neste período.
            </div>
          ) : (
            <div className="condo-ranking">
              {byCondo.map(c => (
                <div key={c.condoId || c.condoName} className="ranking-row">
                  <div className="ranking-top">
                    <span className="ranking-name">{c.condoName}</span>
                    <span className="ranking-meta">
                      <strong>{c.count}</strong> lig. • média {formatDuration(c.avgDuration)}
                    </span>
                  </div>
                  <div className="ranking-track">
                    <div
                      className="ranking-fill"
                      style={{ width: `${Math.max(6, Math.round((c.count / maxCondo) * 100))}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        <div className="calls-panel">
          <div className="calls-panel-header">
            <h3><PhoneCall size={16} /> Últimas Ligações</h3>
          </div>
          {recentCalls.length === 0 ? (
            <div style={{ color: 'var(--muted)', fontSize: '0.85rem', padding: '1rem 0' }}>
              Aguardando ligações das faciais com SIP ativo...
            </div>
          ) : (
            <div className="recent-calls-list">
              {recentCalls.map(c => (
                <div key={c.id} className="recent-call-row">
                  <div className="recent-call-main">
                    <strong>{c.condo_name}</strong> — {c.device_name}
                    {c.sip_ramal ? <span className="mono"> [{c.sip_ramal}]</span> : ''}
                  </div>
                  <div className="recent-call-meta">
                    <span>{c.duration_seconds ? formatDuration(c.duration_seconds) : 'Em chamada'}</span>
                    <span>• {new Date(c.started_at).toLocaleString('pt-BR')}</span>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
