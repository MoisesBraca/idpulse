import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Phone, PhoneIncoming, PhoneOff, Mic, MicOff, Pause, Play,
  ArrowRightLeft, Settings, History, Plus, Trash2, Volume2, Video, Delete,
} from 'lucide-react';
import api from '../api/client';

function fmtDuration(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export default function VoipCenter({
  voipState,
  setVoipState,
  wsConnected,
  audioDevices,
  micId,
  speakerId,
  ringerId,
  updateMicId,
  updateSpeakerId,
  updateRingerId,
  testRinger,
  role,
  addToast,
  token,
}) {
  const [subTab, setSubTab] = useState('live'); // live | accounts | history
  const [dialInput, setDialInput] = useState('');
  const [selectedAccId, setSelectedAccId] = useState('');
  const [transferInput, setTransferInput] = useState('');
  const [showTransferBox, setShowTransferBox] = useState(false);
  const [noteText, setNoteText] = useState('');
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

  // Vídeo RTSP somente visualização (sem botão de abertura!)
  const videoRef = useRef(null);
  const pcRef = useRef(null);
  const [rtspConnected, setRtspConnected] = useState(false);

  const accounts = voipState?.accounts || [];
  const calls = voipState?.calls || [];
  const ringingCalls = calls.filter((c) => c.state === 'ringing');
  const heldCalls = calls.filter((c) => c.state === 'held');
  const activeCall = calls.find((c) => c.callId === voipState?.activeCallId) || null;
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const effectiveAccId = selectedAccId || (enabledAccounts[0]?.id ? String(enabledAccounts[0].id) : '');

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Conecta WebRTC somente visualização se a chamada ativa tiver deviceId vinculado no ID Pulse
  const activeDeviceId = activeCall?.hasRtsp ? activeCall.deviceId : null;
  useEffect(() => {
    if (!activeDeviceId || !token) return undefined;
    let cancelled = false;

    const startVideo = async () => {
      try {
        const pc = new RTCPeerConnection({ iceServers: [] });
        pcRef.current = pc;
        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.ontrack = (ev) => {
          if (videoRef.current && ev.streams[0]) {
            videoRef.current.srcObject = ev.streams[0];
            setRtspConnected(true);
          }
        };
        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        const { data } = await api.post(`/rtsp/webrtc/${activeDeviceId}`, { sdp: offer.sdp });
        if (cancelled || !data?.sdp) return;
        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      } catch {
        if (!cancelled) setRtspConnected(false);
      }
    };

    startVideo();
    return () => {
      cancelled = true;
      setRtspConnected(false);
      if (pcRef.current) {
        try { pcRef.current.close(); } catch { /* ignora */ }
        pcRef.current = null;
      }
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
      if (okMsg) addToast?.(okMsg, 'success');
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Erro na operação VoIP.', 'error');
    }
  }, [setVoipState, addToast]);

  const handleAnswer = useCallback((callId) => {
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
    setNoteText('');
    callAction(`/voip/calls/${encodeURIComponent(callId)}/hangup`, {}, 'Chamada encerrada');
  }, [callAction]);

  const handleToggleMute = useCallback(() => {
    if (!activeCall) return;
    callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/mute`, { muted: !activeCall.muted });
  }, [activeCall, callAction]);

  const handleKeypadPress = useCallback((key) => {
    if (activeCall && activeCall.state === 'active') {
      callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/dtmf`, { digit: key });
    } else {
      setDialInput((prev) => (prev + key).slice(0, 32));
    }
  }, [activeCall, callAction]);

  const handleDialOut = useCallback(() => {
    const num = dialInput.trim();
    if (!num) return addToast?.('Digite um ramal ou número para discar.', 'warning');
    if (!effectiveAccId) return addToast?.('Cadastre e ative uma conta SIP primeiro.', 'warning');
    callAction('/voip/dial', { accountId: Number(effectiveAccId), target: num }, `Chamando ${num}...`);
    setDialInput('');
  }, [dialInput, effectiveAccId, callAction, addToast]);

  const handleTransfer = useCallback(() => {
    if (!activeCall) return;
    const target = transferInput.trim();
    if (!target) return addToast?.('Informe o ramal de destino para transferir.', 'warning');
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

  // Atalhos de teclado protegidos (não disparam ao digitar em inputs)
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [ringingCalls, activeCall, handleAnswer, handleHangup, handleToggleMute, handleHold]);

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
      addToast?.('Conta SIP cadastrada! Registrando no servidor...', 'success');
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Erro ao cadastrar conta SIP.', 'error');
    } finally {
      setSavingAcc(false);
    }
  };

  const handleToggleAccount = async (acc) => {
    try {
      const { data } = await api.put(`/voip/accounts/${acc.id}`, { enabled: !acc.enabled });
      if (data?.state) setVoipState(data.state);
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Erro ao alterar conta.', 'error');
    }
  };

  const handleDeleteAccount = async (acc) => {
    try {
      const { data } = await api.delete(`/voip/accounts/${acc.id}`);
      if (data?.state) setVoipState(data.state);
      addToast?.(`Conta ${acc.username} removida.`, 'success');
    } catch (err) {
      addToast?.(err.response?.data?.error || 'Erro ao remover conta.', 'error');
    }
  };

  const keypadRows = [
    [['1', ''], ['2', 'ABC'], ['3', 'DEF']],
    [['4', 'GHI'], ['5', 'JKL'], ['6', 'MNO']],
    [['7', 'PQRS'], ['8', 'TUV'], ['9', 'WXYZ']],
    [['*', ''], ['0', '+'], ['#', '']],
  ];

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
      {/* Cabeçalho compacto */}
      <div style={{
        background: 'var(--card)',
        border: '1px solid var(--border)',
        borderRadius: 12,
        padding: '0.75rem 1rem',
        display: 'flex',
        flexDirection: 'column',
        gap: '0.6rem',
      }}>
        <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem' }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: '0.6rem', flexWrap: 'wrap' }}>
            <strong style={{ fontSize: '0.95rem', display: 'inline-flex', alignItems: 'center', gap: 6 }}>
              <Phone size={16} /> Central de Atendimento VoIP
            </strong>
            <span style={{
              fontSize: '0.72rem',
              padding: '2px 8px',
              borderRadius: 999,
              background: wsConnected ? 'rgba(16,185,129,0.16)' : 'rgba(239,68,68,0.18)',
              color: wsConnected ? '#34d399' : '#f87171',
              fontWeight: 600,
            }}>
              {wsConnected ? 'Motor Conectado' : 'Reconectando...'}
            </span>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
            <select
              className="calls-select"
              style={{ fontSize: '0.78rem', padding: '0.3rem 0.6rem' }}
              value={voipState?.operatorStatus || 'available'}
              onChange={(e) => callAction('/voip/operator-status', { status: e.target.value })}
            >
              <option value="available">🟢 Disponível (Fila ativa)</option>
              <option value="break">🟡 Pausa / Intervalo</option>
              <option value="dnd">🔴 Não Perturbe (Desvia fila)</option>
            </select>

            <div className="filter-chips" style={{ margin: 0 }}>
              <button type="button" className={`filter-chip ${subTab === 'live' ? 'active' : ''}`} onClick={() => setSubTab('live')}>
                <PhoneIncoming size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Atendimento {ringingCalls.length > 0 ? `(${ringingCalls.length})` : ''}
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

        {/* Chips das contas SIP + atalhos */}
        <div style={{
          display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
          gap: '0.5rem', paddingTop: '0.5rem', borderTop: '1px solid var(--border)', fontSize: '0.75rem',
        }}>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center' }}>
            {accounts.length === 0 ? (
              <span style={{ color: 'var(--muted)' }}>
                Nenhuma conta SIP cadastrada — abra <strong>Contas SIP</strong> para adicionar seu ramal PxTalk.
              </span>
            ) : (
              accounts.map((a) => (
                <span
                  key={a.id}
                  title={a.lastError || `${a.server}:${a.port}`}
                  style={{
                    display: 'inline-flex', alignItems: 'center', gap: 5,
                    padding: '2px 9px', borderRadius: 999,
                    background: 'rgba(15,23,42,0.45)', border: '1px solid var(--border)',
                  }}
                >
                  <span style={{
                    width: 7, height: 7, borderRadius: '50%',
                    background: a.regState === 'registered' ? '#10b981' : a.regState === 'registering' ? '#f59e0b' : '#ef4444',
                  }} />
                  <strong style={{ fontFamily: 'monospace' }}>{a.username}</strong>
                  <span style={{ color: 'var(--muted)' }}>{a.label}</span>
                  <span style={{
                    fontSize: '0.68rem',
                    color: a.regState === 'registered' ? '#34d399' : a.regState === 'registering' ? '#fbbf24' : '#f87171',
                  }}>
                    {a.regState === 'registered' ? 'OK' : a.regState === 'registering' ? '...' : 'Off'}
                  </span>
                </span>
              ))
            )}
          </div>
          <div style={{ color: 'var(--muted)', fontSize: '0.72rem' }}>
            Atalhos: <code>F2</code> Atender • <code>M</code> Mudo • <code>E</code> Espera • <code>F4</code> Desligar
          </div>
        </div>
      </div>

      {/* SUB-ABA 1: ATENDIMENTO AO VIVO (COMPACTO EM 3 COLUNAS) */}
      {subTab === 'live' && (
        <div style={{
          display: 'grid',
          gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
          gap: '0.85rem',
          alignItems: 'start',
        }}>
          {/* Coluna 1: Fila Tocando + Em Espera */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.8rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '0.6rem' }}>
                <strong style={{ fontSize: '0.84rem' }}>Chamadas Tocando</strong>
                <span style={{ fontSize: '0.72rem', color: ringingCalls.length ? '#fbbf24' : 'var(--muted)' }}>
                  {ringingCalls.length} na fila
                </span>
              </div>

              {ringingCalls.length === 0 ? (
                <div style={{ textAlign: 'center', padding: '1.25rem 0.5rem', color: 'var(--muted)', fontSize: '0.78rem', border: '1px dashed var(--border)', borderRadius: 8 }}>
                  Nenhuma chamada tocando no momento.
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                  {ringingCalls.map((c, idx) => (
                    <div
                      key={c.callId}
                      style={{
                        padding: '0.65rem', borderRadius: 10,
                        background: 'rgba(245,158,11,0.08)', border: '1px solid rgba(245,158,11,0.45)',
                        display: 'flex', flexDirection: 'column', gap: '0.4rem',
                      }}
                    >
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem' }}>
                        <strong style={{ color: '#fbbf24' }}>🔔 {fmtDuration((nowMs - c.waitStartMs) / 1000)}</strong>
                        <span style={{ color: 'var(--muted)', fontFamily: 'monospace' }}>{c.accountLabel}</span>
                      </div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>{c.condoName}</div>
                      <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>{c.deviceName} • Ramal {c.callerId}</div>
                      <div style={{ display: 'flex', gap: '0.4rem', marginTop: '0.2rem' }}>
                        <button
                          type="button"
                          className="primary-btn"
                          style={{ flex: 1, padding: '0.35rem 0.5rem', fontSize: '0.75rem', background: '#10b981' }}
                          onClick={() => handleAnswer(c.callId)}
                        >
                          {activeCall ? 'Segurar e Atender' : `Atender${idx === 0 ? ' (F2)' : ''}`}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ padding: '0.35rem 0.6rem', fontSize: '0.75rem' }}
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
              <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.8rem' }}>
                <strong style={{ fontSize: '0.82rem', display: 'block', marginBottom: '0.5rem' }}>
                  ⏸ Em Espera ({heldCalls.length})
                </strong>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  {heldCalls.map((c) => (
                    <div
                      key={c.callId}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                        padding: '0.5rem 0.6rem', borderRadius: 8, background: 'rgba(15,23,42,0.45)', border: '1px solid var(--border)',
                      }}
                    >
                      <div style={{ minWidth: 0 }}>
                        <div style={{ fontSize: '0.78rem', fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                          {c.condoName}
                        </div>
                        <div style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                          {c.deviceName} • {fmtDuration((nowMs - (c.answerStartMs || c.waitStartMs)) / 1000)}
                        </div>
                      </div>
                      <button
                        type="button"
                        className="primary-btn"
                        style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem' }}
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

          {/* Coluna 2: Atendimento Ativo (Visualização RTSP sem abrir porta + Controles de Voz) */}
          <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.85rem' }}>
            {!activeCall ? (
              <div style={{ textAlign: 'center', padding: '2.5rem 1rem', color: 'var(--muted)', fontSize: '0.82rem' }}>
                <Phone size={28} style={{ opacity: 0.4, marginBottom: '0.5rem' }} />
                <div style={{ fontWeight: 600, color: 'var(--text)', marginBottom: '0.25rem' }}>Posto livre</div>
                <div>Aperte <code>F2</code> para atender a fila ou disque pelo teclado 3×4 ao lado.</div>
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.7rem' }}>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: '0.5rem', borderBottom: '1px solid var(--border)', paddingBottom: '0.6rem' }}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: '0.4rem', flexWrap: 'wrap', fontSize: '0.72rem' }}>
                      <span style={{
                        padding: '2px 8px', borderRadius: 999, fontWeight: 700,
                        background: activeCall.state === 'dialing' ? 'rgba(59,130,246,0.2)' : 'rgba(16,185,129,0.2)',
                        color: activeCall.state === 'dialing' ? '#60a5fa' : '#34d399',
                      }}>
                        {activeCall.state === 'dialing'
                          ? 'CHAMANDO...'
                          : `EM LIGAÇÃO • ${fmtDuration((nowMs - (activeCall.answerStartMs || nowMs)) / 1000)}`}
                      </span>
                      <span style={{ color: 'var(--muted)', fontFamily: 'monospace' }}>{activeCall.accountLabel}</span>
                    </div>
                    <div style={{ fontSize: '0.92rem', fontWeight: 700, marginTop: '0.25rem' }}>{activeCall.condoName}</div>
                    <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                      {activeCall.deviceName} • Ramal {activeCall.callerId} • {activeCall.partner}
                    </div>
                  </div>
                  <button
                    type="button"
                    className="primary-btn"
                    style={{ background: '#ef4444', padding: '0.4rem 0.7rem', fontSize: '0.76rem', flexShrink: 0 }}
                    onClick={() => handleHangup(activeCall.callId)}
                  >
                    <PhoneOff size={13} /> Desligar (F4)
                  </button>
                </div>

                {/* Vídeo RTSP somente visualização (sem botões de abertura de porta!) */}
                {activeDeviceId && (
                  <div style={{
                    position: 'relative', borderRadius: 10, overflow: 'hidden',
                    background: '#000', aspectRatio: '16 / 9', border: '1px solid var(--border)',
                  }}>
                    <video
                      ref={videoRef}
                      autoPlay
                      playsInline
                      muted
                      style={{ width: '100%', height: '100%', objectFit: 'cover' }}
                    />
                    {!rtspConnected && (
                      <div style={{
                        position: 'absolute', inset: 0, display: 'flex', flexDirection: 'column',
                        alignItems: 'center', justifyContent: 'center', color: '#94a3b8', fontSize: '0.74rem', gap: 4,
                      }}>
                        <Video size={18} />
                        <span>Conectando visualização RTSP...</span>
                      </div>
                    )}
                  </div>
                )}

                {activeCall.dtmfHistory && (
                  <div style={{ fontSize: '0.72rem', color: 'var(--muted)', fontFamily: 'monospace' }}>
                    DTMF enviado: <strong style={{ color: 'var(--text)' }}>{activeCall.dtmfHistory}</strong>
                  </div>
                )}

                {/* Controles de Voz */}
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.45rem' }}>
                  <button
                    type="button"
                    className="secondary-btn"
                    style={activeCall.muted ? { borderColor: '#f59e0b', color: '#fbbf24' } : undefined}
                    onClick={handleToggleMute}
                  >
                    {activeCall.muted ? <MicOff size={13} /> : <Mic size={13} />} {activeCall.muted ? 'Mutado' : 'Mudo (M)'}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => handleHold(activeCall.callId)}
                    disabled={activeCall.state !== 'active'}
                  >
                    <Pause size={13} /> Espera (E)
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => setShowTransferBox((v) => !v)}
                  >
                    <ArrowRightLeft size={13} /> Transferir
                  </button>
                </div>

                {showTransferBox && (
                  <div style={{ display: 'flex', gap: '0.4rem' }}>
                    <input
                      type="text"
                      placeholder="Ramal destino (ex: 1002)"
                      value={transferInput}
                      onChange={(e) => setTransferInput(e.target.value)}
                      style={{ flex: 1, fontSize: '0.78rem', padding: '0.35rem 0.55rem' }}
                    />
                    <button type="button" className="primary-btn" style={{ fontSize: '0.76rem', padding: '0.35rem 0.7rem' }} onClick={handleTransfer}>
                      Enviar
                    </button>
                  </div>
                )}

                <input
                  type="text"
                  placeholder="Observação rápida do atendimento (opcional)..."
                  value={noteText}
                  onChange={(e) => handleSaveNote(e.target.value)}
                  style={{ width: '100%', fontSize: '0.78rem', padding: '0.4rem 0.6rem' }}
                />
              </div>
            )}
          </div>

          {/* Coluna 3: Teclado Telefônico Clássico 3x4 Compacto (Discador / DTMF) */}
          <div style={{
            background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12,
            padding: '0.8rem', display: 'flex', flexDirection: 'column', gap: '0.55rem', maxWidth: 280, width: '100%', justifySelf: 'center',
          }}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <strong style={{ fontSize: '0.82rem' }}>{activeCall ? 'Teclado DTMF' : 'Discador'}</strong>
              <span style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>{activeCall ? 'Em ligação' : 'Livre'}</span>
            </div>

            <select
              className="calls-select"
              style={{ width: '100%', fontSize: '0.76rem', padding: '0.32rem 0.5rem' }}
              value={effectiveAccId}
              onChange={(e) => setSelectedAccId(e.target.value)}
            >
              {enabledAccounts.length === 0 ? (
                <option value="">Sem conta ativa</option>
              ) : (
                enabledAccounts.map((a) => (
                  <option key={a.id} value={String(a.id)}>{a.username} • {a.label}</option>
                ))
              )}
            </select>

            <div style={{ display: 'flex', gap: '0.35rem' }}>
              <input
                type="text"
                placeholder="Ramal ou nº..."
                value={dialInput}
                onChange={(e) => setDialInput(e.target.value)}
                onKeyDown={(e) => e.key === 'Enter' && handleDialOut()}
                style={{ flex: 1, textAlign: 'center', fontFamily: 'monospace', fontWeight: 700, fontSize: '0.9rem', padding: '0.35rem 0.5rem' }}
              />
              <button
                type="button"
                className="secondary-btn"
                title="Apagar"
                style={{ padding: '0.35rem 0.55rem' }}
                onClick={() => setDialInput((v) => v.slice(0, -1))}
              >
                <Delete size={14} />
              </button>
            </div>

            {/* Grade 3x4 quadrada ergonômica */}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: '0.4rem', maxWidth: 196, width: '100%', margin: '0 auto' }}>
              {keypadRows.flat().map(([digit, sub]) => (
                <button
                  key={digit}
                  type="button"
                  onClick={() => handleKeypadPress(digit)}
                  style={{
                    aspectRatio: '1 / 1',
                    borderRadius: 12,
                    border: '1px solid var(--border)',
                    background: 'rgba(15,23,42,0.45)',
                    color: 'var(--text)',
                    display: 'flex',
                    flexDirection: 'column',
                    alignItems: 'center',
                    justifyContent: 'center',
                    cursor: 'pointer',
                    lineHeight: 1.1,
                  }}
                >
                  <span style={{ fontSize: '0.98rem', fontWeight: 700 }}>{digit}</span>
                  {sub && <span style={{ fontSize: '0.56rem', color: 'var(--muted)', marginTop: 2 }}>{sub}</span>}
                </button>
              ))}
            </div>

            {!activeCall && (
              <button
                type="button"
                className="primary-btn"
                style={{ width: '100%', maxWidth: 196, margin: '0.15rem auto 0', background: '#10b981', justifyContent: 'center', fontSize: '0.8rem' }}
                onClick={handleDialOut}
              >
                <Phone size={13} /> Ligar
              </button>
            )}
          </div>
        </div>
      )}

      {/* SUB-ABA 2: CONTAS SIP & ÁUDIO */}
      {subTab === 'accounts' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: '0.85rem', alignItems: 'start' }}>
          <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.85rem' }}>
            <strong style={{ fontSize: '0.88rem', display: 'block', marginBottom: '0.6rem' }}>Contas SIP Cadastradas (PxTalk / Outros)</strong>
            {accounts.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '1rem 0' }}>
                Nenhuma conta cadastrada ainda. Use o formulário ao lado para adicionar seu primeiro ramal SIP.
              </div>
            ) : (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {accounts.map((a) => (
                  <div
                    key={a.id}
                    style={{
                      display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                      padding: '0.6rem 0.75rem', borderRadius: 10, background: 'rgba(15,23,42,0.45)', border: '1px solid var(--border)',
                    }}
                  >
                    <div>
                      <div style={{ fontSize: '0.84rem', fontWeight: 700 }}>
                        {a.label} <code style={{ fontSize: '0.74rem', marginLeft: 4 }}>Ramal {a.username}</code>
                      </div>
                      <div style={{ fontSize: '0.73rem', color: 'var(--muted)', fontFamily: 'monospace' }}>
                        {a.server}:{a.port} ({a.transport}) •{' '}
                        <span style={{ color: a.regState === 'registered' ? '#34d399' : '#f87171' }}>
                          {a.regState === 'registered' ? 'Registrado' : (a.lastError || a.regState)}
                        </span>
                      </div>
                    </div>
                    {role === 'admin' && (
                      <div style={{ display: 'flex', gap: '0.35rem' }}>
                        <button type="button" className="secondary-btn" style={{ fontSize: '0.74rem', padding: '0.28rem 0.55rem' }} onClick={() => handleToggleAccount(a)}>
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

          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
            {role === 'admin' && (
              <form onSubmit={handleAddAccount} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.6rem' }}>
                <strong style={{ fontSize: '0.88rem' }}><Plus size={14} style={{ verticalAlign: '-2px' }} /> Nova Conta SIP</strong>
                <div className="form-grid-2">
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Nome / Identificação</label>
                    <input required placeholder="Ex: PxTalk Posto 1" value={accLabel} onChange={(e) => setAccLabel(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Parceiro (opcional)</label>
                    <input placeholder="Ex: Próprio" value={accPartner} onChange={(e) => setAccPartner(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Servidor SIP (IP / Host)</label>
                    <input required placeholder="Ex: sip.pxtalk.com.br" value={accServer} onChange={(e) => setAccServer(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Porta / Protocolo</label>
                    <div style={{ display: 'flex', gap: '0.35rem' }}>
                      <input type="number" value={accPort} onChange={(e) => setAccPort(e.target.value)} style={{ width: 80 }} />
                      <select value={accTransport} onChange={(e) => setAccTransport(e.target.value)} style={{ flex: 1 }}>
                        <option value="UDP">UDP</option>
                        <option value="TCP">TCP</option>
                      </select>
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Ramal / Usuário SIP</label>
                    <input required placeholder="Ex: 1001" value={accUser} onChange={(e) => setAccUser(e.target.value)} />
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label>Senha SIP</label>
                    <input required type="password" placeholder="Senha do ramal" value={accPass} onChange={(e) => setAccPass(e.target.value)} />
                  </div>
                </div>
                <button type="submit" className="primary-btn" disabled={savingAcc} style={{ justifyContent: 'center' }}>
                  {savingAcc ? 'Registrando...' : 'Salvar e Registrar Conta SIP'}
                </button>
              </form>
            )}

            {/* Dispositivos de Áudio (Headset + Campainha) */}
            <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.85rem', display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <strong style={{ fontSize: '0.88rem' }}>🎧 Headset &amp; Campainha</strong>
                <button type="button" className="secondary-btn" style={{ fontSize: '0.74rem', padding: '0.28rem 0.6rem' }} onClick={testRinger}>
                  <Volume2 size={13} /> Testar Toque
                </button>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Microfone (Headset USB)</label>
                <select value={micId} onChange={(e) => updateMicId(e.target.value)}>
                  <option value="">Padrão do Windows</option>
                  {audioDevices.inputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Microfone (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Fone da Conversa (Headset USB)</label>
                <select value={speakerId} onChange={(e) => updateSpeakerId(e.target.value)}>
                  <option value="">Padrão do Windows</option>
                  {audioDevices.outputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Saída (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Saída da Campainha (Toque)</label>
                <select value={ringerId} onChange={(e) => updateRingerId(e.target.value)}>
                  <option value="">Mesma saída da conversa</option>
                  {audioDevices.outputs.map((d) => (
                    <option key={d.deviceId} value={d.deviceId}>{d.label || `Saída (${d.deviceId.slice(0, 6)})`}</option>
                  ))}
                </select>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* SUB-ABA 3: HISTÓRICO & MÉTRICAS */}
      {subTab === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: '0.6rem' }}>
            {[
              { lbl: 'Total', val: historyData.metrics.total || 0 },
              { lbl: 'Atendidas', val: historyData.metrics.answered || 0 },
              { lbl: 'Perdidas / Desviadas', val: historyData.metrics.missed || 0 },
              { lbl: 'Espera Média', val: `${historyData.metrics.avgWaitSec || 0}s` },
              { lbl: 'Duração Média', val: fmtDuration(historyData.metrics.avgDurationSec || 0) },
            ].map((k) => (
              <div key={k.lbl} style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 10, padding: '0.65rem 0.85rem' }}>
                <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>{k.lbl}</div>
                <div style={{ fontSize: '1.25rem', fontWeight: 700, marginTop: 2 }}>{k.val}</div>
              </div>
            ))}
          </div>

          <div style={{ background: 'var(--card)', border: '1px solid var(--border)', borderRadius: 12, padding: '0.85rem', overflowX: 'auto' }}>
            {loadingHist ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>Carregando histórico...</div>
            ) : historyData.logs.length === 0 ? (
              <div style={{ color: 'var(--muted)', fontSize: '0.8rem', textAlign: 'center', padding: '1rem' }}>
                Nenhum atendimento registrado ainda.
              </div>
            ) : (
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.78rem' }}>
                <thead>
                  <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--muted)', textAlign: 'left' }}>
                    <th style={{ padding: '0.4rem' }}>Data/Hora</th>
                    <th style={{ padding: '0.4rem' }}>Conta</th>
                    <th style={{ padding: '0.4rem' }}>Local / Ramal</th>
                    <th style={{ padding: '0.4rem' }}>Espera</th>
                    <th style={{ padding: '0.4rem' }}>Duração</th>
                    <th style={{ padding: '0.4rem' }}>Status</th>
                    <th style={{ padding: '0.4rem' }}>Observação</th>
                  </tr>
                </thead>
                <tbody>
                  {historyData.logs.map((l) => (
                    <tr key={l.id} style={{ borderBottom: '1px solid rgba(148,163,184,0.12)' }}>
                      <td style={{ padding: '0.4rem', fontFamily: 'monospace' }}>
                        {l.ended_at ? new Date(l.ended_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--'}
                      </td>
                      <td style={{ padding: '0.4rem', fontFamily: 'monospace' }}>{l.account_label}</td>
                      <td style={{ padding: '0.4rem' }}><strong>{l.condo_name}</strong> ({l.caller_id})</td>
                      <td style={{ padding: '0.4rem', fontFamily: 'monospace' }}>{l.wait_seconds}s</td>
                      <td style={{ padding: '0.4rem', fontFamily: 'monospace' }}>{fmtDuration(l.duration_seconds)}</td>
                      <td style={{ padding: '0.4rem' }}>{l.status}</td>
                      <td style={{ padding: '0.4rem', color: 'var(--muted)' }}>{l.note || '—'}</td>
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
