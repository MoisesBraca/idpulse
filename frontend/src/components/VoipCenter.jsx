import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Phone, PhoneIncoming, PhoneOff, Mic, MicOff, Pause, Play,
  ArrowRightLeft, Settings, History, Plus, Trash2, Volume2, Video, Delete,
  Headphones, Radio, CheckCircle2, Clock,
} from 'lucide-react';
import api from '../api/client';

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

function waitForIceGathering(pc, timeoutMs = 1500) {
  return new Promise((resolve) => {
    if (pc.iceGatheringState === 'complete') {
      resolve();
      return;
    }
    const timer = setTimeout(() => {
      pc.removeEventListener('icegatheringstatechange', onState);
      resolve();
    }, timeoutMs);
    const onState = () => {
      if (pc.iceGatheringState === 'complete') {
        clearTimeout(timer);
        pc.removeEventListener('icegatheringstatechange', onState);
        resolve();
      }
    };
    pc.addEventListener('icegatheringstatechange', onState);
  });
}

export default function VoipCenter({
  voipState,
  setVoipState,
  wsConnected,
  audioDevices,
  micId,
  speakerId,
  ringerId,
  speakerVolume = 1,
  micGain = 1,
  updateMicId,
  updateSpeakerId,
  updateRingerId,
  updateSpeakerVolume,
  updateMicGain,
  testRinger,
  role,
  addToast,
  token,
}) {
  const [subTab, setSubTab] = useState('live');
  const [dialInput, setDialInput] = useState('');
  const [selectedAccId, setSelectedAccId] = useState('');
  const [transferInput, setTransferInput] = useState('');
  const [showTransferBox, setShowTransferBox] = useState(false);
  const [hideVideo, setHideVideo] = useState(false);
  const [rtspFailed, setRtspFailed] = useState(false);
  const [noteText, setNoteText] = useState('');
  const [pressedKey, setPressedKey] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());
  const [historyData, setHistoryData] = useState({ logs: [], metrics: {} });
  const [loadingHist, setLoadingHist] = useState(false);

  // Form nova conta SIP
  const [accLabel, setAccLabel] = useState('');
  const [accPartner, setAccPartner] = useState('');
  const [accServer, setAccServer] = useState('');
  const [accPort, setAccPort] = useState(5060);
  const [accTransport, setAccTransport] = useState('UDP');
  const [accUser, setAccUser] = useState('');
  const [accPass, setAccPass] = useState('');
  const [savingAcc, setSavingAcc] = useState(false);

  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const [rtspConnected, setRtspConnected] = useState(false);
  const [rtspMode, setRtspMode] = useState('webrtc'); // webrtc | mjpeg
  const [videoOrientation, setVideoOrientation] = useState('portrait'); // portrait (faciais) | landscape (16:9)

  const accounts = voipState?.accounts || [];
  const calls = voipState?.calls || [];
  const ringingCalls = calls.filter((c) => c.state === 'ringing');
  const heldCalls = calls.filter((c) => c.state === 'held');
  const activeCall = calls.find((c) => c.callId === voipState?.activeCallId) || null;
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const registeredCount = accounts.filter((a) => a.regState === 'registered').length;
  const effectiveAccId = selectedAccId || (enabledAccounts[0]?.id ? String(enabledAccounts[0].id) : '');

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Vídeo RTSP automático pelo ramal SIP da facial (mesmo pipeline WebRTC+ICE do RtspPopupModal, com fallback MJPEG!)
  const activeDeviceId = !hideVideo && activeCall?.hasRtsp ? activeCall.deviceId : null;
  useEffect(() => {
    if (!activeDeviceId || !token) return undefined;
    let cancelled = false;
    let fallbackTimer = null;
    const videoEl = videoRef.current;

    const closePc = () => {
      if (pcRef.current) {
        try {
          pcRef.current.ontrack = null;
          pcRef.current.onconnectionstatechange = null;
          pcRef.current.close();
        } catch { /* ignora */ }
        pcRef.current = null;
      }
    };

    const startVideo = async () => {
      setRtspMode('webrtc');
      setRtspConnected(false);
      setRtspFailed(false);

      fallbackTimer = setTimeout(() => {
        if (!cancelled && (!pcRef.current || pcRef.current.connectionState !== 'connected')) {
          closePc();
          setRtspMode('mjpeg');
        }
      }, 4500);

      try {
        const pc = new RTCPeerConnection({ iceServers: [] });
        pcRef.current = pc;
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });

        pc.ontrack = (ev) => {
          if (cancelled || !videoRef.current) return;
          clearTimeout(fallbackTimer);
          if (ev.streams && ev.streams[0]) {
            videoRef.current.srcObject = ev.streams[0];
          } else {
            const ms = videoRef.current.srcObject instanceof MediaStream
              ? videoRef.current.srcObject
              : new MediaStream();
            ms.addTrack(ev.track);
            videoRef.current.srcObject = ms;
          }
          setRtspConnected(true);
          setRtspFailed(false);
        };

        pc.onconnectionstatechange = () => {
          if (cancelled) return;
          if (pc.connectionState === 'connected') {
            clearTimeout(fallbackTimer);
            setRtspConnected(true);
          } else if (pc.connectionState === 'failed') {
            clearTimeout(fallbackTimer);
            closePc();
            setRtspMode('mjpeg');
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 1500);
        if (cancelled) return;

        const { data } = await api.post(`/rtsp/webrtc/${activeDeviceId}`, {
          sdp: pc.localDescription.sdp,
        });
        if (cancelled || !data?.sdp) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      } catch {
        if (!cancelled) {
          clearTimeout(fallbackTimer);
          closePc();
          setRtspMode('mjpeg');
        }
      }
    };

    startVideo();
    return () => {
      cancelled = true;
      if (fallbackTimer) clearTimeout(fallbackTimer);
      closePc();
      if (videoEl) {
        try {
          videoEl.pause();
          videoEl.srcObject = null;
        } catch { /* ignora */ }
      }
      setRtspConnected(false);
      setRtspFailed(false);
      api.delete(`/rtsp/stream/${activeDeviceId}`).catch(() => {});
    };
  }, [activeDeviceId, token]);

  const loadHistory = useCallback(async () => {
    setLoadingHist(true);
    try {
      const { data } = await api.get('/voip/history?limit=100');
      setHistoryData({ logs: data.logs || [], metrics: data.metrics || {} });
    } catch {
      // ignora
    } finally {
      setLoadingHist(false);
    }
  }, []);

  const callAction = useCallback(async (url, body = {}, okMsg = '') => {
    try {
      const { data } = await api.post(url, body);
      if (data?.accounts) setVoipState(data);
      if (okMsg) addToast?.('success', okMsg);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || err.message || 'Erro na operação VoIP.');
    }
  }, [setVoipState, addToast]);

  const handleAnswer = useCallback((callId) => {
    setHideVideo(false);
    setRtspFailed(false);
    callAction(`/voip/calls/${encodeURIComponent(callId)}/answer`, {}, 'Chamada atendida no headset');
  }, [callAction]);

  const handleReject = useCallback((callId) => {
    callAction(`/voip/calls/${encodeURIComponent(callId)}/reject`, {}, 'Chamada desviada');
  }, [callAction]);

  const handleHold = useCallback((callId) => {
    callAction(`/voip/calls/${encodeURIComponent(callId)}/hold`, {}, 'Chamada em espera (Hold)');
  }, [callAction]);

  const handleResume = useCallback((callId) => {
    callAction(`/voip/calls/${encodeURIComponent(callId)}/resume`, {}, 'Chamada retomada');
  }, [callAction]);

  const handleHangup = useCallback((callId) => {
    setShowTransferBox(false);
    setHideVideo(false);
    setRtspFailed(false);
    setNoteText('');
    callAction(`/voip/calls/${encodeURIComponent(callId)}/hangup`, {}, 'Chamada encerrada');
  }, [callAction]);

  const handleToggleMute = useCallback(() => {
    if (!activeCall) return;
    callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/mute`, { muted: !activeCall.muted });
  }, [activeCall, callAction]);

  const handleKeypadPress = useCallback((key) => {
    setPressedKey(key);
    setTimeout(() => setPressedKey((cur) => (cur === key ? '' : cur)), 140);
    if (activeCall && activeCall.state === 'active') {
      callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/dtmf`, { digit: key });
    } else {
      setDialInput((prev) => (prev + key).slice(0, 32));
    }
  }, [activeCall, callAction]);

  const handleDialOut = useCallback(() => {
    const num = dialInput.trim();
    if (!num) return addToast?.('warning', 'Digite um ramal ou número para discar.');
    if (!effectiveAccId) return addToast?.('warning', 'Cadastre e ative uma conta SIP primeiro.');
    setHideVideo(false);
    setRtspFailed(false);
    callAction('/voip/dial', { accountId: Number(effectiveAccId), target: num }, `Chamando ${num}...`);
    setDialInput('');
  }, [dialInput, effectiveAccId, callAction, addToast]);

  const handleTransfer = useCallback(() => {
    if (!activeCall) return;
    const target = transferInput.trim();
    if (!target) return addToast?.('warning', 'Informe o ramal de destino para transferir.');
    callAction(
      `/voip/calls/${encodeURIComponent(activeCall.callId)}/transfer`,
      { target },
      `Transferida para ${target}`
    );
    setTransferInput('');
    setShowTransferBox(false);
  }, [activeCall, transferInput, callAction, addToast]);

  const handleSaveNote = useCallback((val) => {
    setNoteText(val);
    if (activeCall) {
      api.post(`/voip/calls/${encodeURIComponent(activeCall.callId)}/note`, { note: val }).catch(() => {});
    }
  }, [activeCall]);

  // Atalhos + Integração total com o teclado físico (0-9, Numpad, *, #, Backspace, Enter, Escape)
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;

      if (e.key === 'F2' && ringingCalls.length > 0) {
        e.preventDefault();
        handleAnswer(ringingCalls[0].callId);
      } else if (e.key === 'F4' && activeCall) {
        e.preventDefault();
        handleHangup(activeCall.callId);
      } else if (e.key.toLowerCase() === 'm' && activeCall) {
        e.preventDefault();
        handleToggleMute();
      } else if (e.key.toLowerCase() === 'e' && activeCall && activeCall.state === 'active') {
        e.preventDefault();
        handleHold(activeCall.callId);
      } else if (subTab === 'live' && /^[0-9*#]$/.test(e.key)) {
        e.preventDefault();
        handleKeypadPress(e.key);
      } else if (subTab === 'live' && !activeCall && e.key === 'Backspace') {
        e.preventDefault();
        setDialInput((prev) => prev.slice(0, -1));
      } else if (subTab === 'live' && !activeCall && e.key === 'Escape') {
        e.preventDefault();
        setDialInput('');
      } else if (subTab === 'live' && !activeCall && e.key === 'Enter' && dialInput.trim()) {
        e.preventDefault();
        handleDialOut();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [subTab, ringingCalls, activeCall, dialInput, handleAnswer, handleHangup, handleToggleMute, handleHold, handleKeypadPress, handleDialOut]);

  const handleAddAccount = async (e) => {
    e.preventDefault();
    setSavingAcc(true);
    try {
      const palette = ['#10b981', '#3b82f6', '#f59e0b', '#8b5cf6', '#ec4899'];
      const { data } = await api.post('/voip/accounts', {
        label: accLabel.trim(),
        partner: accPartner.trim(),
        server: accServer.trim(),
        port: Number(accPort) || 5060,
        transport: accTransport,
        username: accUser.trim(),
        password: accPass,
        color: palette[accounts.length % palette.length],
        enabled: true,
      });
      if (data?.state) setVoipState(data.state);
      setAccLabel('');
      setAccPartner('');
      setAccUser('');
      setAccPass('');
      addToast?.('success', 'Conta SIP cadastrada! Registrando no servidor...');
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao cadastrar conta SIP.');
    } finally {
      setSavingAcc(false);
    }
  };

  const handleToggleAccount = async (acc) => {
    try {
      const { data } = await api.put(`/voip/accounts/${acc.id}`, { enabled: !acc.enabled });
      if (data?.state) setVoipState(data.state);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao alterar conta.');
    }
  };

  const handleSwitchTransport = async (acc) => {
    const nextTransport = acc.transport === 'TCP' ? 'UDP' : 'TCP';
    try {
      const { data } = await api.put(`/voip/accounts/${acc.id}`, { transport: nextTransport });
      if (data?.state) setVoipState(data.state);
      addToast?.('success', `Conta ${acc.username} alterada para ${nextTransport}. Reconectando...`);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao trocar protocolo.');
    }
  };

  const handleDeleteAccount = async (acc) => {
    try {
      const { data } = await api.delete(`/voip/accounts/${acc.id}`);
      if (data?.state) setVoipState(data.state);
      addToast?.('success', `Conta ${acc.username} removida.`);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao remover conta.');
    }
  };

  const keypadRows = [
    [['1', ''], ['2', 'ABC'], ['3', 'DEF']],
    [['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO']],
    [['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ']],
    [['*', ''], ['0', '+'], ['#', '']],
  ];

  return (
    <div className="voip-shell">
      {/* Topbar NOC */}
      <div className="voip-topbar">
        <div className="voip-topbar-row">
          <div className="voip-brand">
            <div className="voip-brand-icon"><Headphones size={19} /></div>
            <div>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' }}>
                <span className="voip-brand-title">Central de Atendimento VoIP</span>
                <span className={`voip-pill ${wsConnected && registeredCount > 0 ? 'voip-pill-ok' : 'voip-pill-err'}`}>
                  <span className={`voip-dot ${wsConnected && registeredCount > 0 ? 'voip-dot-live' : ''}`} style={!(wsConnected && registeredCount > 0) ? { background: '#ef4444' } : undefined} />
                  {wsConnected && registeredCount > 0 ? 'ATENDIMENTO ONLINE' : 'ATENDIMENTO OFFLINE'}
                </span>
              </div>
              <div className="voip-brand-sub">Atendimento multi-conta PxTalk / SIP • Digite os números direto no teclado físico</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.55rem', flexWrap: 'wrap' }}>
            <select
              className="voip-select"
              style={{ width: 'auto', minWidth: 190, padding: '0.42rem 0.7rem' }}
              value={voipState?.operatorStatus || 'available'}
              onChange={(e) => {
                const st = e.target.value;
                const labels = {
                  available: 'Posto disponível para receber chamadas.',
                  break: 'Posto em Pausa — chamadas desviadas para os outros postos.',
                  dnd: 'Não Perturbe ativado — chamadas desviadas.',
                };
                callAction('/voip/operator-status', { status: st }, labels[st] || 'Status atualizado.');
              }}
            >
              <option value="available">🟢 Disponível (Fila ativa)</option>
              <option value="break">🟡 Pausa / Intervalo</option>
              <option value="dnd">🔴 Não Perturbe (Desvia fila)</option>
            </select>

            <div className="filter-chips" style={{ margin: 0 }}>
              <button type="button" className={`filter-chip ${subTab === 'live' ? 'active' : ''}`} onClick={() => setSubTab('live')}>
                <PhoneIncoming size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Console {ringingCalls.length > 0 ? `(${ringingCalls.length})` : ''}
              </button>
              <button type="button" className={`filter-chip ${subTab === 'accounts' ? 'active' : ''}`} onClick={() => setSubTab('accounts')}>
                <Settings size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Contas SIP ({accounts.length})
              </button>
              <button type="button" className={`filter-chip ${subTab === 'history' ? 'active' : ''}`} onClick={() => { setSubTab('history'); loadHistory(); }}>
                <History size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Histórico
              </button>
            </div>
          </div>
        </div>

        {/* Faixa de Contas SIP + Atalhos */}
        <div className="voip-accounts-strip">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
            {accounts.length === 0 ? (
              <span style={{ color: 'var(--muted)', fontSize: '0.76rem' }}>
                Nenhuma conta SIP cadastrada — abra <strong>Contas SIP</strong> para configurar seu ramal PxTalk.
              </span>
            ) : (
              accounts.map((a) => (
                <span
                  key={a.id}
                  title={a.lastError || `${a.server}:${a.port} (${a.transport})`}
                  className={`voip-pill ${a.regState === 'registered' ? 'voip-pill-ok' : a.regState === 'registering' ? 'voip-pill-warn' : 'voip-pill-err'}`}
                >
                  <span
                    className="voip-dot"
                    style={{ background: a.regState === 'registered' ? '#10b981' : a.regState === 'registering' ? '#f59e0b' : '#ef4444' }}
                  />
                  <strong style={{ fontFamily: 'monospace' }}>{a.username}</strong>
                  <span style={{ opacity: 0.85 }}>{a.label}</span>
                  <strong style={{ fontSize: '0.68rem', letterSpacing: '0.03em' }}>
                    {a.regState === 'registered' ? 'ONLINE' : a.regState === 'registering' ? 'CONECTANDO' : 'OFFLINE'}
                  </strong>
                </span>
              ))
            )}
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: '0.72rem', color: 'var(--muted)', flexWrap: 'wrap' }}>
            <span>Atalhos:</span>
            <span><span className="voip-kbd">F2</span> Atender</span>
            <span><span className="voip-kbd">M</span> Mudo</span>
            <span><span className="voip-kbd">E</span> Espera</span>
            <span><span className="voip-kbd">F4</span> Desligar</span>
          </div>
        </div>
      </div>

      {/* Faixa de KPIs em Tempo Real */}
      {subTab === 'live' && (
        <div className="voip-kpis">
          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Contas Registradas</div>
              <div className="voip-kpi-val" style={{ color: registeredCount > 0 ? '#34d399' : 'var(--muted)' }}>
                {registeredCount}/{accounts.length}
              </div>
            </div>
            <div className="voip-kpi-icon" style={{ color: '#34d399', background: 'rgba(16,185,129,0.12)' }}><Radio size={17} /></div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Tocando na Fila</div>
              <div className="voip-kpi-val" style={{ color: ringingCalls.length > 0 ? '#fbbf24' : 'var(--text)' }}>
                {ringingCalls.length}
              </div>
            </div>
            <div className="voip-kpi-icon" style={ringingCalls.length > 0 ? { color: '#fbbf24', background: 'rgba(245,158,11,0.16)' } : undefined}>
              <PhoneIncoming size={17} />
            </div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Atendimento Ativo</div>
              <div className="voip-kpi-val" style={{ color: activeCall ? '#34d399' : 'var(--muted)' }}>
                {activeCall ? fmtDuration((nowMs - (activeCall.answerStartMs || nowMs)) / 1000) : 'Livre'}
              </div>
            </div>
            <div className="voip-kpi-icon" style={activeCall ? { color: '#34d399', background: 'rgba(16,185,129,0.14)' } : undefined}>
              <Clock size={17} />
            </div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Em Espera (Hold)</div>
              <div className="voip-kpi-val" style={{ color: heldCalls.length > 0 ? '#60a5fa' : 'var(--muted)' }}>
                {heldCalls.length}
              </div>
            </div>
            <div className="voip-kpi-icon" style={heldCalls.length > 0 ? { color: '#60a5fa', background: 'rgba(59,130,246,0.14)' } : undefined}>
              <Pause size={17} />
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA 1: CONSOLE PRINCIPAL (3 COLUNAS EQUILIBRADAS) */}
      {subTab === 'live' && (
        <div className="voip-console-grid">
          {/* Coluna 1: Fila Tocando + Em Espera */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            <div className="voip-panel">
              <div className="voip-panel-head">
                <span className="voip-panel-title"><PhoneIncoming size={15} color="#fbbf24" /> Fila de Chamadas</span>
                <span className={`voip-pill ${ringingCalls.length > 0 ? 'voip-pill-warn' : ''}`}>
                  {ringingCalls.length} na fila
                </span>
              </div>

              {ringingCalls.length === 0 ? (
                <div style={{
                  textAlign: 'center', padding: '1.8rem 0.75rem', color: 'var(--muted)', fontSize: '0.78rem',
                  border: '1px dashed rgba(148,163,184,0.2)', borderRadius: 11, background: 'rgba(11,15,23,0.45)',
                }}>
                  <CheckCircle2 size={22} style={{ opacity: 0.4, marginBottom: 6 }} />
                  <div>Fila limpa — aguardando ligações.</div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                  {ringingCalls.map((c, idx) => (
                    <div key={c.callId} className="voip-ring-card">
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem' }}>
                        <strong style={{ color: '#fbbf24', fontFamily: 'monospace' }}>
                          🔔 {fmtDuration((nowMs - c.waitStartMs) / 1000)}
                        </strong>
                        <span style={{ color: 'var(--muted)', fontFamily: 'monospace', fontSize: '0.69rem' }}>{c.accountLabel}</span>
                      </div>
                      <div style={{ fontSize: '0.88rem', fontWeight: 700, color: 'var(--text)' }}>{c.condoName}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                        {c.deviceName} • Ramal <strong>{c.callerId}</strong>
                      </div>
                      <div style={{ display: 'flex', gap: '0.45rem', marginTop: '0.25rem' }}>
                        <button
                          type="button"
                          className="voip-corner-answer"
                          style={{ padding: '0.42rem 0.6rem', fontSize: '0.76rem' }}
                          onClick={() => handleAnswer(c.callId)}
                        >
                          <Phone size={13} /> {activeCall ? 'Segurar e Atender' : `Atender${idx === 0 ? ' (F2)' : ''}`}
                        </button>
                        <button
                          type="button"
                          className="voip-corner-reject"
                          style={{ padding: '0.42rem 0.6rem', fontSize: '0.75rem' }}
                          onClick={() => handleReject(c.callId)}
                        >
                          Desviar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {heldCalls.length > 0 && (
              <div className="voip-panel">
                <div className="voip-panel-head">
                  <span className="voip-panel-title"><Pause size={14} color="#60a5fa" /> Em Espera (Hold)</span>
                  <span className="voip-pill">{heldCalls.length}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {heldCalls.map((c) => (
                    <div
                      key={c.callId}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                        padding: '0.6rem 0.7rem', borderRadius: 10, background: '#0b0f17', border: '1px solid rgba(59,130,246,0.3)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '0.8rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.condoName}
                        </div>
                        <div style={{ fontSize: '0.71rem', color: 'var(--muted)' }}>
                          {c.deviceName} • {fmtDuration((nowMs - (c.answerStartMs || c.waitStartMs)) / 1000)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="primary-btn"
                        style={{ padding: '0.32rem 0.65rem', fontSize: '0.73rem', flexShrink: 0 }}
                        onClick={() => handleResume(c.callId)}
                      >
                        <Play size={11} /> Retomar
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>

          {/* Coluna 2: Stage de Atendimento Ativo */}
          <div className={`voip-panel ${activeCall ? 'voip-stage-active' : ''}`}>
            {!activeCall ? (
              <div style={{ textAlign: 'center', padding: '3.4rem 1.25rem', color: 'var(--muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.65rem' }}>
                <div style={{
                  width: 62, height: 62, borderRadius: 18,
                  background: 'rgba(163, 230, 53, 0.08)', border: '1px solid rgba(163, 230, 53, 0.2)',
                  color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <Headphones size={28} />
                </div>
                <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text)' }}>Posto Livre — Pronto para Atender</div>
                <div style={{ fontSize: '0.8rem', maxWidth: 360, lineHeight: 1.5 }}>
                  Quando uma chamada chegar, ela sobe no <strong>canto inferior direito</strong> da tela e na fila ao lado. Aperte <span className="voip-kbd">F2</span> para atender ou use o discador 3×4.
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                    <span className={`voip-pill ${activeCall.state === 'dialing' ? 'voip-pill-warn' : 'voip-pill-ok'}`}>
                      <span className="voip-dot voip-dot-live" />
                      {activeCall.state === 'dialing' ? 'CHAMANDO...' : 'EM ATENDIMENTO'}
                    </span>
                    <span className="voip-pill" style={{ fontFamily: 'monospace' }}>{activeCall.accountLabel}</span>
                  </div>

                  <button
                    type="button"
                    className="primary-btn"
                    style={{ background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', padding: '0.45rem 0.85rem', fontSize: '0.78rem', borderRadius: 10 }}
                    onClick={() => handleHangup(activeCall.callId)}
                  >
                    <PhoneOff size={14} /> Desligar (F4)
                  </button>
                </div>

                {/* Layout adaptativo: se o RTSP da facial for vertical (retrato), coloca vídeo à esquerda e dados/controles à direita (ZERO faixas pretas!) */}
                {(() => {
                  const hasLiveVideo = Boolean(activeCall.hasRtsp && activeCall.deviceId && !hideVideo && rtspConnected && !rtspFailed);
                  const isPortraitSplit = hasLiveVideo && videoOrientation === 'portrait';

                  const videoElBlock = (activeCall.hasRtsp && activeCall.deviceId && !hideVideo) ? (
                    rtspMode === 'mjpeg' ? (
                      <div
                        className={`voip-video-frame ${videoOrientation === 'portrait' ? 'is-portrait' : 'is-landscape'}`}
                        style={rtspFailed ? { display: 'none' } : undefined}
                      >
                        <img
                          src={`/api/rtsp/mjpeg/${activeCall.deviceId}?token=${encodeURIComponent(token)}`}
                          alt={activeCall.deviceName}
                          onLoad={(e) => {
                            const w = e.currentTarget.naturalWidth;
                            const h = e.currentTarget.naturalHeight;
                            if (w && h) setVideoOrientation(h >= w ? 'portrait' : 'landscape');
                            setRtspConnected(true);
                            setRtspFailed(false);
                          }}
                          onError={() => { setRtspConnected(false); setRtspFailed(true); }}
                        />
                        <span className="voip-video-badge"><span className="voip-dot voip-dot-live" /> AO VIVO</span>
                        <button type="button" className="voip-video-hide-btn" onClick={() => setHideVideo(true)}>Ocultar</button>
                      </div>
                    ) : (
                      <div
                        className={`voip-video-frame ${videoOrientation === 'portrait' ? 'is-portrait' : 'is-landscape'}`}
                        style={!rtspConnected ? { height: 0, width: 0, border: 'none', opacity: 0, overflow: 'hidden', position: 'absolute', pointerEvents: 'none' } : undefined}
                      >
                        <video
                          ref={videoRef}
                          autoPlay
                          playsInline
                          muted
                          onLoadedMetadata={(e) => {
                            const w = e.currentTarget.videoWidth;
                            const h = e.currentTarget.videoHeight;
                            if (w && h) setVideoOrientation(h >= w ? 'portrait' : 'landscape');
                          }}
                        />
                        <span className="voip-video-badge"><span className="voip-dot voip-dot-live" /> AO VIVO</span>
                        <button type="button" className="voip-video-hide-btn" onClick={() => setHideVideo(true)}>Ocultar</button>
                      </div>
                    )
                  ) : null;

                  const controlsBlock = (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem', minWidth: 0, justifyContent: 'space-between' }}>
                      {/* Hero de Voz + Equalizer + Cronômetro Grande */}
                      <div className="voip-voice-hero" style={isPortraitSplit ? { padding: '0.75rem 0.85rem' } : undefined}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0 }}>
                          {!isPortraitSplit && (
                            <div className="voip-avatar-ring">
                              <Phone size={22} />
                            </div>
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '1rem', fontWeight: 800, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {activeCall.condoName}
                            </div>
                            <div style={{ fontSize: '0.76rem', color: 'var(--muted)', marginTop: 2 }}>
                              {activeCall.deviceName} • Ramal <strong style={{ color: 'var(--text)', fontFamily: 'monospace' }}>{activeCall.callerId}</strong>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 6, flexWrap: 'wrap' }}>
                              <span className="voip-pill" style={{ fontSize: '0.66rem', padding: '1px 7px' }}>{activeCall.partner || 'Próprio'}</span>
                              <span style={{ fontSize: '0.69rem', color: activeCall.muted ? '#fbbf24' : '#34d399', fontWeight: 600 }}>
                                {activeCall.muted ? 'Microfone Mutado' : 'Áudio G.711 Ativo'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5, flexShrink: 0 }}>
                          <div className="voip-timer-big" style={isPortraitSplit ? { fontSize: '1.45rem' } : undefined}>
                            {fmtDuration((nowMs - (activeCall.answerStartMs || nowMs)) / 1000)}
                          </div>
                          <div className={`voip-eq ${activeCall.muted || activeCall.state !== 'active' ? 'muted' : ''}`}>
                            <span /><span /><span /><span /><span />
                          </div>
                        </div>
                      </div>

                      {/* Barra discreta quando vídeo ainda está conectando ou oculto */}
                      {activeCall.hasRtsp && activeCall.deviceId && (!rtspConnected || hideVideo) && (
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 8 }}>
                          <span style={{ fontSize: '0.72rem', color: 'var(--muted)', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <Video size={13} />
                            {hideVideo
                              ? 'Câmera da facial oculta'
                              : rtspFailed
                                ? 'RTSP indisponível nesta facial'
                                : `Conectando câmera RTSP (${activeCall.deviceName})...`}
                          </span>
                          {hideVideo && (
                            <button
                              type="button"
                              className="secondary-btn"
                              style={{ fontSize: '0.72rem', padding: '0.22rem 0.6rem' }}
                              onClick={() => setHideVideo(false)}
                            >
                              Mostrar Câmera
                            </button>
                          )}
                        </div>
                      )}

                      {/* Vídeo horizontal (16:9) já renderiza no topo do split sem remontar o <video>! */}

                      {activeCall.dtmfHistory && (
                        <div style={{ fontSize: '0.73rem', color: 'var(--muted)', fontFamily: 'monospace' }}>
                          DTMF enviado: <strong style={{ color: 'var(--primary)' }}>{activeCall.dtmfHistory}</strong>
                        </div>
                      )}

                      {/* Controles de Voz */}
                      <div className="voip-actions-grid">
                        <button
                          type="button"
                          className={`voip-action-btn ${activeCall.muted ? 'is-active' : ''}`}
                          onClick={handleToggleMute}
                        >
                          {activeCall.muted ? <MicOff size={16} /> : <Mic size={16} />}
                          <span>{activeCall.muted ? 'Mutado (M)' : 'Mudo (M)'}</span>
                        </button>
                        <button
                          type="button"
                          className="voip-action-btn"
                          onClick={() => handleHold(activeCall.callId)}
                          disabled={activeCall.state !== 'active'}
                        >
                          <Pause size={16} />
                          <span>Espera (E)</span>
                        </button>
                        <button
                          type="button"
                          className={`voip-action-btn ${showTransferBox ? 'is-active' : ''}`}
                          onClick={() => setShowTransferBox((v) => !v)}
                        >
                          <ArrowRightLeft size={16} />
                          <span>Transferir</span>
                        </button>
                      </div>

                      {showTransferBox && (
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <input
                            type="text"
                            className="voip-input"
                            placeholder="Ramal destino (ex: 1002)"
                            value={transferInput}
                            onChange={(e) => setTransferInput(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleTransfer()}
                          />
                          <button type="button" className="primary-btn" style={{ padding: '0.45rem 0.85rem', fontSize: '0.78rem', flexShrink: 0 }} onClick={handleTransfer}>
                            Transferir
                          </button>
                        </div>
                      )}

                      {/* Controles de Volume em Tempo Real (Alto-falante + Microfone) */}
                      <div style={{
                        display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem',
                        padding: '0.45rem 0.65rem', borderRadius: 10,
                        background: '#0b0f17', border: '1px solid rgba(148,163,184,0.14)',
                        fontSize: '0.72rem',
                      }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--muted)' }}>
                          <Volume2 size={13} style={{ flexShrink: 0, color: '#34d399' }} />
                          <input
                            type="range"
                            min={0}
                            max={2}
                            step={0.05}
                            value={speakerVolume}
                            onChange={(e) => updateSpeakerVolume?.(e.target.value)}
                            title="Volume do Alto-falante / Headset"
                            style={{ flex: 1, accentColor: 'var(--primary)', cursor: 'pointer' }}
                          />
                          <span style={{ fontFamily: 'monospace', minWidth: 34, textAlign: 'right', color: 'var(--text)' }}>
                            {Math.round(speakerVolume * 100)}%
                          </span>
                        </label>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--muted)' }}>
                          <Mic size={13} style={{ flexShrink: 0, color: '#60a5fa' }} />
                          <input
                            type="range"
                            min={0}
                            max={2}
                            step={0.05}
                            value={micGain}
                            onChange={(e) => updateMicGain?.(e.target.value)}
                            title="Ganho do Microfone"
                            style={{ flex: 1, accentColor: 'var(--primary)', cursor: 'pointer' }}
                          />
                          <span style={{ fontFamily: 'monospace', minWidth: 34, textAlign: 'right', color: 'var(--text)' }}>
                            {Math.round(micGain * 100)}%
                          </span>
                        </label>
                      </div>

                      <input
                        type="text"
                        className="voip-input"
                        placeholder="Observação rápida do atendimento (opcional)..."
                        value={noteText}
                        onChange={(e) => handleSaveNote(e.target.value)}
                      />
                    </div>
                  );

                  return (
                    <div className={isPortraitSplit ? 'voip-active-split' : undefined} style={!isPortraitSplit ? { display: 'flex', flexDirection: 'column', gap: '0.65rem' } : undefined}>
                      {videoElBlock}
                      {controlsBlock}
                    </div>
                  );
                })()}
              </>
            )}
          </div>

          {/* Coluna 3: Teclado 3x4 Profissional (Discador / DTMF) */}
          <div className="voip-panel">
            <div className="voip-panel-head">
              <span className="voip-panel-title"><Phone size={14} /> {activeCall ? 'Teclado DTMF' : 'Discador'}</span>
              <span className={`voip-pill ${activeCall ? 'voip-pill-ok' : ''}`}>{activeCall ? 'Em ligação' : 'Livre'}</span>
            </div>

            <select
              className="voip-select"
              value={effectiveAccId}
              onChange={(e) => setSelectedAccId(e.target.value)}
            >
              {enabledAccounts.length === 0 ? (
                <option value="">Sem conta SIP ativa</option>
              ) : (
                enabledAccounts.map((a) => (
                  <option key={a.id} value={String(a.id)}>{a.username} • {a.label}</option>
                ))
              )}
            </select>

            <div className="voip-dial-display">
              <input
                type="text"
                className="voip-input voip-dial-input"
                placeholder="Ramal / nº..."
                value={dialInput}
                onChange={(e) => setDialInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleDialOut()}
              />
              <button
                type="button"
                className="voip-action-btn"
                title="Apagar"
                style={{ width: 42, height: 42, padding: 0, flexShrink: 0 }}
                onClick={() => setDialInput((v) => v.slice(0, -1))}
              >
                <Delete size={15} />
              </button>
            </div>

            <div className="voip-keypad">
              {keypadRows.flat().map(([digit, sub]) => (
                <button
                  key={digit}
                  type="button"
                  className={`voip-key ${pressedKey === digit ? 'is-pressed' : ''}`}
                  onClick={() => handleKeypadPress(digit)}
                >
                  <span className="voip-key-digit">{digit}</span>
                  {sub ? <span className="voip-key-sub">{sub}</span> : null}
                </button>
              ))}
            </div>

            {!activeCall && (
              <button type="button" className="voip-dial-btn" onClick={handleDialOut}>
                <Phone size={15} /> Ligar
              </button>
            )}
          </div>
        </div>
      )}

      {/* SUB-ABA 2: CONTAS SIP & ÁUDIO */}
      {subTab === 'accounts' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: '0.9rem', alignItems: 'start' }}>
          <div className="voip-panel">
            <span className="voip-panel-title">Contas SIP Cadastradas (PxTalk / Outros)</span>
            {accounts.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '1rem 0' }}>
                Nenhuma conta cadastrada ainda. Use o formulário ao lado para adicionar seu primeiro ramal SIP.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                {accounts.map((a) => (
                  <div
                    key={a.id}
                    style={{
                      display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                      padding: '0.7rem 0.85rem', borderRadius: 11, background: '#0b0f17', border: '1px solid rgba(148,163,184,0.16)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.85rem', fontWeight: 700, display: 'flex', alignItems: 'center', gap: 6 }}>
                        <span className="voip-dot" style={{ background: a.regState === 'registered' ? '#10b981' : '#ef4444' }} />
                        {a.label} <code style={{ fontSize: '0.74rem', color: 'var(--primary)' }}>Ramal {a.username}</code>
                      </div>
                      <div style={{ fontSize: '0.73rem', color: 'var(--muted)', fontFamily: 'monospace', marginTop: 2 }}>
                        {a.server}:{a.port} ({a.transport}) •{' '}
                        <span style={{ color: a.regState === 'registered' ? '#34d399' : '#f87171', fontWeight: 700 }}>
                          {a.regState === 'registered' ? 'ONLINE' : `OFFLINE${a.lastError ? ` (${a.lastError})` : ''}`}
                        </span>
                      </div>
                    </div>
                    {role === 'admin' && (
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ fontSize: '0.72rem', padding: '0.3rem 0.55rem' }}
                          title="Alternar entre UDP e TCP (TCP evita quedas por SIP ALG / NAT)"
                          onClick={() => handleSwitchTransport(a)}
                        >
                          Usar {a.transport === 'TCP' ? 'UDP' : 'TCP'}
                        </button>
                        <button type="button" className="secondary-btn" style={{ fontSize: '0.74rem', padding: '0.3rem 0.6rem' }} onClick={() => handleToggleAccount(a)}>
                          {a.enabled ? 'Desativar' : 'Ativar'}
                        </button>
                        <button type="button" className="icon-btn icon-btn-sm danger" onClick={() => handleDeleteAccount(a)}>
                          <Trash2 size={13} />
                        </button>
                      </div>
                    )}
                  </div>
                ))}
              </div>
            )}
          </div>

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.9rem' }}>
            {role === 'admin' && (
              <form onSubmit={handleAddAccount} className="voip-panel">
                <span className="voip-panel-title"><Plus size={15} /> Nova Conta SIP</span>
                <div className="form-grid-2">
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Nome / Identificação</label>
                    <input className="voip-input" required placeholder="Ex: Atendimento 04" value={accLabel} onChange={(e) => setAccLabel(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Parceiro (opcional)</label>
                    <input className="voip-input" placeholder="Ex: Próprio" value={accPartner} onChange={(e) => setAccPartner(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Servidor SIP (IP / Host)</label>
                    <input className="voip-input" required placeholder="Ex: sip.pxtalk.com.br" value={accServer} onChange={(e) => setAccServer(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Porta / Protocolo</label>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <input className="voip-input" type="number" value={accPort} onChange={(e) => setAccPort(e.target.value)} style={{ width: 82 }} />
                      <select className="voip-select" value={accTransport} onChange={(e) => setAccTransport(e.target.value)} style={{ flex: 1 }}>
                        <option value="UDP">UDP</option>
                        <option value="TCP">TCP</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Ramal / Usuário SIP</label>
                    <input className="voip-input" required placeholder="Ex: 6439449417" value={accUser} onChange={(e) => setAccUser(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Senha SIP</label>
                    <input className="voip-input" required type="password" placeholder="Senha do ramal" value={accPass} onChange={(e) => setAccPass(e.target.value)} />
                  </div>
                </div>
                <button type="submit" className="primary-btn" disabled={savingAcc} style={{ justifyContent: 'center', marginTop: 4 }}>
                  {savingAcc ? 'Registrando...' : 'Salvar e Registrar Conta SIP'}
                </button>
              </form>
            )}

            <div className="voip-panel">
              <div className="voip-panel-head">
                <span className="voip-panel-title"><Headphones size={15} /> Headset &amp; Campainha</span>
                <button type="button" className="secondary-btn" style={{ fontSize: '0.74rem', padding: '0.28rem 0.65rem' }} onClick={testRinger}>
                  <Volume2 size={13} /> Testar Toque
                </button>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Microfone (Headset USB)</label>
                <select className="voip-select" value={micId} onChange={(e) => updateMicId(e.target.value)}>
                  <option value="">Padrão do Windows</option>
                  {audioDevices.inputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Microfone (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Fone da Conversa (Headset USB)</label>
                <select className="voip-select" value={speakerId} onChange={(e) => updateSpeakerId(e.target.value)}>
                  <option value="">Padrão do Windows</option>
                  {audioDevices.outputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Saída (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Saída da Campainha (Toque)</label>
                <select className="voip-select" value={ringerId} onChange={(e) => updateRingerId(e.target.value)}>
                  <option value="">Mesma saída da conversa</option>
                  {audioDevices.outputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Saída (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
              <div className="form-grid-2" style={{ marginTop: '0.25rem' }}>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Volume do Alto-falante</span>
                    <strong style={{ fontFamily: 'monospace' }}>{Math.round(speakerVolume * 100)}%</strong>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={speakerVolume}
                    onChange={(e) => updateSpeakerVolume?.(e.target.value)}
                    style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                    <span>Ganho do Microfone</span>
                    <strong style={{ fontFamily: 'monospace' }}>{Math.round(micGain * 100)}%</strong>
                  </label>
                  <input
                    type="range"
                    min={0}
                    max={2}
                    step={0.05}
                    value={micGain}
                    onChange={(e) => updateMicGain?.(e.target.value)}
                    style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                  />
                </div>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA 3: HISTÓRICO & MÉTRICAS */}
      {subTab === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="voip-kpis" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))' }}>
            {[
              { lbl: 'Total', val: historyData.metrics.total || 0 },
              { lbl: 'Atendidas', val: historyData.metrics.answered || 0, color: '#34d399' },
              { lbl: 'Perdidas / Desviadas', val: historyData.metrics.missed || 0, color: '#f87171' },
              { lbl: 'Espera Média', val: `${historyData.metrics.avgWaitSec || 0}s` },
              { lbl: 'Duração Média', val: fmtDuration(historyData.metrics.avgDurationSec || 0) },
            ].map((k) => (
              <div key={k.lbl} className="voip-kpi-card">
                <div>
                  <div className="voip-kpi-label">{k.lbl}</div>
                  <div className="voip-kpi-val" style={k.color ? { color: k.color } : undefined}>{k.val}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="voip-panel" style={{ overflowX: 'auto' }}>
            {loadingHist ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>Carregando histórico...</div>
            ) : historyData.logs.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem', textAlign: 'center', padding: '1.25rem' }}>
                Nenhum atendimento registrado ainda.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.79rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--muted)', textAlign: 'left' }}>
                    <th style={{ padding: '0.45rem' }}>Data/Hora</th>
                    <th style={{ padding: '0.45rem' }}>Conta</th>
                    <th style={{ padding: '0.45rem' }}>Local / Ramal</th>
                    <th style={{ padding: '0.45rem' }}>Espera</th>
                    <th style={{ padding: '0.45rem' }}>Duração</th>
                    <th style={{ padding: '0.45rem' }}>Status</th>
                    <th style={{ padding: '0.45rem' }}>Observação</th>
                  </tr>
                </thead>
                <tbody>
                  {historyData.logs.map((l) => (
                    <tr key={l.id} style={{ borderBottom: '1px solid rgba(148,163,184,0.12)' }}>
                      <td style={{ padding: '0.45rem', fontFamily: 'monospace' }}>
                        {l.ended_at ? new Date(l.ended_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--'}
                      </td>
                      <td style={{ padding: '0.45rem', fontFamily: 'monospace' }}>{l.account_label}</td>
                      <td style={{ padding: '0.45rem' }}><strong>{l.condo_name}</strong> ({l.caller_id})</td>
                      <td style={{ padding: '0.45rem', fontFamily: 'monospace' }}>{l.wait_seconds}s</td>
                      <td style={{ padding: '0.45rem', fontFamily: 'monospace' }}>{fmtDuration(l.duration_seconds)}</td>
                      <td style={{ padding: '0.45rem' }}>
                        <span className={`voip-pill ${l.status === 'answered' || l.status === 'transferred' ? 'voip-pill-ok' : 'voip-pill-err'}`}>
                          {l.status}
                        </span>
                      </td>
                      <td style={{ padding: '0.45rem', color: 'var(--muted)' }}>{l.note || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
