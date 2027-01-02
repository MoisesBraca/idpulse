import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Phone, PhoneIncoming, PhoneOff, Mic, MicOff, Pause, Play,
  ArrowRightLeft, Settings, History, Plus, Trash2, Volume2, Video, Delete,
  Headphones, Radio, CheckCircle2, Clock, Bot, Zap, FileText, Upload,
  ClipboardList, Wifi, Minimize2, Maximize2, Pin, DoorOpen, Grid3x3,
} from 'lucide-react';
import api from '../api/client';

const DISPOSITIONS = [
  { id: 'entrega', label: 'Entrega / iFood', icon: '📦', color: '#f59e0b' },
  { id: 'visitante', label: 'Visitante', icon: '🧑', color: '#3b82f6' },
  { id: 'prestador', label: 'Prestador', icon: '🔧', color: '#8b5cf6' },
  { id: 'morador', label: 'Morador', icon: '🏠', color: '#10b981' },
  { id: 'emergencia', label: 'Emergência', icon: '🚨', color: '#ef4444' },
  { id: 'outro', label: 'Outro / Engano', icon: '❔', color: '#64748b' },
];

const DISP_LABEL_MAP = Object.fromEntries(DISPOSITIONS.map((d) => [d.id, `${d.icon} ${d.label}`]));

const DEFAULT_AI_GREETING =
  'Olá! Portaria remota {condominio}. Por favor, diga em poucas palavras e pausadamente o que o senhor deseja, informando bloco e apartamento.';

const DEFAULT_AI_ACK =
  'Entendido! Já passei sua solicitação para o operador. Por favor, aguarde um instante.';

function getAiBadgeLabel(cfg) {
  if (!cfg?.enabled) return 'IA: OFF';
  if (cfg.scope === 'all') return 'IA: ON (Todos)';
  const count = Array.isArray(cfg.allowedCondoIds) ? cfg.allowedCondoIds.length : 0;
  return `IA: ON (${count} cond.)`;
}

function getAiPhaseDisplay(phase) {
  if (phase === 'listening') return { text: '🎙️ Ouvindo visitante...', cls: 'is-listening' };
  if (phase === 'processing') return { text: '🧠 Entendendo solicitação...', cls: 'is-processing' };
  if (phase === 'acknowledging') return { text: '🗣️ IA respondendo ao visitante...', cls: '' };
  if (phase === 'waiting') return { text: '🎵 Em espera ativa pela IA', cls: '' };
  return { text: '🗣️ IA falando saudação...', cls: '' };
}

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

function getSlaInfo(waitSec) {
  if (waitSec > 20) return { cls: 'voip-sla-crit', pill: 'voip-pill-err', label: 'SLA!' };
  if (waitSec > 10) return { cls: 'voip-sla-warn', pill: 'voip-pill-warn', label: 'Atenção' };
  return { cls: 'voip-sla-ok', pill: 'voip-pill-ok', label: 'OK' };
}

function getRtpInfo(jitterMs, lossPct) {
  const j = Number(jitterMs) || 0;
  const l = Number(lossPct) || 0;
  if (l > 2 || j > 55) return { pill: 'voip-pill-err', label: 'RTP Ruim' };
  if (l > 0.5 || j > 30) return { pill: 'voip-pill-warn', label: 'RTP Instável' };
  return { pill: 'voip-pill-ok', label: 'RTP Ótimo' };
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
  condos = [],
}) {
  const [subTab, setSubTab] = useState('live');
  const [dialInput, setDialInput] = useState('');
  const [selectedAccId, setSelectedAccId] = useState('');
  const [transferInput, setTransferInput] = useState('');
  const [showTransferBox, setShowTransferBox] = useState(false);
  const [hideVideo, setHideVideo] = useState(false);
  const [rtspFailed, setRtspFailed] = useState(false);
  const [noteDrafts, setNoteDrafts] = useState({});
  const [pressedKey, setPressedKey] = useState('');
  const [nowMs, setNowMs] = useState(() => Date.now());

  // Histórico & BI
  const [historyData, setHistoryData] = useState({ logs: [], metrics: {}, condos: [] });
  const [loadingHist, setLoadingHist] = useState(false);
  const [histDays, setHistDays] = useState(7);
  const [histCondo, setHistCondo] = useState('');
  const [histSearch, setHistSearch] = useState('');
  const [histFilter, setHistFilter] = useState('all');
  const [exportingPdf, setExportingPdf] = useState(false);
  const [clearConfirmScope, setClearConfirmScope] = useState(null); // null | 'missed' | 'older30' | 'all'
  const [clearingHist, setClearingHist] = useState(false);

  // Config IA (editável)
  const [aiDraft, setAiDraft] = useState(null);
  const [savingAi, setSavingAi] = useState(false);
  const [previewingAi, setPreviewingAi] = useState(false);
  const [aiCondoSearch, setAiCondoSearch] = useState('');
  const [aiGroqKeyInput, setAiGroqKeyInput] = useState('');
  const [testingGroq, setTestingGroq] = useState(false);
  const [groqTestResult, setGroqTestResult] = useState(null);
  const [localCondos, setLocalCondos] = useState([]);
  const previewAudioRef = useRef(null);
  const previewUrlRef = useRef(null);

  // Diretório rápido (editável por admin)
  const [dirDraft, setDirDraft] = useState(null);
  const [savingDir, setSavingDir] = useState(false);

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
  const dialInputRef = useRef(null);
  const [rtspConnected, setRtspConnected] = useState(false);
  const [rtspMode, setRtspMode] = useState('webrtc'); // webrtc | mjpeg
  const [videoOrientation, setVideoOrientation] = useState('portrait');
  const isStandaloneVoipWin = typeof window !== 'undefined' && window.location.search.includes('window=voip');
  const [compactMode, setCompactMode] = useState(() => {
    try { return localStorage.getItem('idpulse_voip_compact') === 'true'; } catch { return false; }
  });
  const [pinnedOnTop, setPinnedOnTop] = useState(() => {
    try { return localStorage.getItem('idpulse_voip_pinned') === 'true'; } catch { return false; }
  });
  const [compactSubPanel, setCompactSubPanel] = useState(''); // '' | 'dtmf' | 'transfer'
  const [doorConfirm, setDoorConfirm] = useState({ callId: null, step: 0 });
  const [doorOpening, setDoorOpening] = useState(false);
  const prevCallIdsRef = useRef(new Set());
  const histFilterParamsRef = useRef({ days: 7, condo: '' });

  const accounts = voipState?.accounts || [];
  const calls = voipState?.calls || [];
  const aiHeldCalls = calls.filter((c) => c.state === 'ai_held');
  const ringingCalls = calls.filter((c) => c.state === 'ringing');
  const heldCalls = calls.filter((c) => c.state === 'held');
  const activeCall = calls.find((c) => c.callId === voipState?.activeCallId) || null;
  const noteText = activeCall ? (noteDrafts[activeCall.callId] ?? activeCall.note ?? '') : '';
  const dtmfLog = activeCall?.dtmfHistory || '';
  const enabledAccounts = accounts.filter((a) => a.enabled);
  const registeredCount = accounts.filter((a) => a.regState === 'registered').length;
  const effectiveAccId = selectedAccId || (enabledAccounts[0]?.id ? String(enabledAccounts[0].id) : '');
  const aiConfig = voipState?.aiConfig || {
    enabled: false,
    mode: 'always_delay',
    delaySec: 8,
    repeatSec: 25,
    scope: 'selected',
    allowedCondoIds: [],
    greetingText: DEFAULT_AI_GREETING,
    audioSource: 'neural',
    voiceId: 'pt-BR-FranciscaNeural',
    conversationalEnabled: false,
    listenMaxSec: 12,
    silenceTimeoutMs: 1800,
    ackText: DEFAULT_AI_ACK,
    hasGroqApiKey: false,
    groqApiKeyMask: '',
  };
  const availableCondos = condos.length > 0 ? condos : localCondos;
  const autoAnswer = Boolean(voipState?.autoAnswer);
  const quickDirectory = voipState?.quickDirectory || [];
  const mutedCallers = voipState?.mutedCallers || [];
  const currentAiDraft = aiDraft || aiConfig;
  const currentDirDraft = dirDraft || quickDirectory;

  useEffect(() => {
    if (condos.length > 0 || localCondos.length > 0) return;
    let cancelled = false;
    api.get('/condos')
      .then(({ data }) => {
        if (!cancelled && Array.isArray(data)) setLocalCondos(data);
        else if (!cancelled && Array.isArray(data?.condos)) setLocalCondos(data.condos);
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [condos.length, localCondos.length, subTab]);

  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    try { localStorage.setItem('idpulse_voip_compact', compactMode ? 'true' : 'false'); } catch { /* ignora */ }
    if (isStandaloneVoipWin) {
      document.title = compactMode ? 'ID Pulse — Central VoIP (Compacto)' : 'ID Pulse — Central VoIP';
      window.idpulse?.setVoipCompact?.(compactMode);
    }
  }, [compactMode, isStandaloneVoipWin]);

  useEffect(() => {
    try { localStorage.setItem('idpulse_voip_pinned', pinnedOnTop ? 'true' : 'false'); } catch { /* ignora */ }
    if (isStandaloneVoipWin) {
      window.idpulse?.setVoipAlwaysOnTop?.(pinnedOnTop);
    }
  }, [pinnedOnTop, isStandaloneVoipWin]);

  // Limpeza do áudio de prévia ao desmontar
  useEffect(() => {
    return () => {
      if (previewAudioRef.current) {
        try { previewAudioRef.current.pause(); } catch { /* ignora */ }
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
    };
  }, []);

  // Carrega resumo inicial para os KPIs (SLA e Perdidas) sem setState síncrono
  useEffect(() => {
    let cancelled = false;
    api.get('/voip/history?limit=120&days=1')
      .then(({ data }) => {
        if (!cancelled && data) {
          setHistoryData({ logs: data.logs || [], metrics: data.metrics || {}, condos: data.condos || [] });
        }
      })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);

  // Mantém parâmetros atuais de filtro para recarga automática ao encerrar chamadas remotamente (BYE/CANCEL)
  useEffect(() => {
    histFilterParamsRef.current = {
      days: subTab === 'history' ? histDays : 1,
      condo: subTab === 'history' ? histCondo : '',
    };
  }, [subTab, histDays, histCondo]);

  useEffect(() => {
    const currentIds = new Set((voipState?.calls || []).map((c) => c.callId));
    const hadRemoved = Array.from(prevCallIdsRef.current).some((id) => !currentIds.has(id));
    prevCallIdsRef.current = currentIds;
    if (!hadRemoved) return undefined;

    let cancelled = false;
    const t = setTimeout(() => {
      const { days, condo } = histFilterParamsRef.current;
      const qs = new URLSearchParams({ limit: '150', days: String(days || 1) });
      if (condo) qs.set('condo', condo);
      api.get(`/voip/history?${qs.toString()}`)
        .then(({ data }) => {
          if (!cancelled && data) {
            setHistoryData({ logs: data.logs || [], metrics: data.metrics || {}, condos: data.condos || [] });
          }
        })
        .catch(() => {});
    }, 450);

    return () => {
      cancelled = true;
      clearTimeout(t);
    };
  }, [voipState?.calls]);

  // Vídeo RTSP automático pelo ramal SIP da facial (WebRTC + ICE + fallback MJPEG)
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

  const loadHistory = useCallback(async (daysOverride, condoOverride) => {
    const days = daysOverride ?? histDays;
    const condo = condoOverride !== undefined ? condoOverride : histCondo;
    setLoadingHist(true);
    try {
      const qs = new URLSearchParams({ limit: '150', days: String(days) });
      if (condo) qs.set('condo', condo);
      const { data } = await api.get(`/voip/history?${qs.toString()}`);
      setHistoryData({ logs: data.logs || [], metrics: data.metrics || {}, condos: data.condos || [] });
    } catch {
      // ignora
    } finally {
      setLoadingHist(false);
    }
  }, [histDays, histCondo]);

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

  const handleAssumeAi = useCallback((callId) => {
    setHideVideo(false);
    setRtspFailed(false);
    callAction(`/voip/calls/${encodeURIComponent(callId)}/assume`, {}, 'Atendimento assumido da IA sem cair a linha!');
  }, [callAction]);

  const handleReject = useCallback((callId) => {
    callAction(`/voip/calls/${encodeURIComponent(callId)}/reject`, {}, 'Chamada desviada');
  }, [callAction]);

  const handleMuteCaller = useCallback((call) => {
    if (!call?.callerId) return;
    callAction(
      '/voip/callers/mute',
      { callerId: call.callerId, minutes: 5, label: call.condoName || call.deviceName || '' },
      `Ramal ${call.callerId} silenciado por 5 minutos.`
    );
  }, [callAction]);

  const handleUnmuteCaller = useCallback((callerId) => {
    callAction('/voip/callers/unmute', { callerId }, `Ramal ${callerId} liberado!`);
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
    setNoteDrafts((prev) => {
      if (!(callId in prev)) return prev;
      const next = { ...prev };
      delete next[callId];
      return next;
    });
    callAction(`/voip/calls/${encodeURIComponent(callId)}/hangup`, {}, 'Chamada encerrada e salva');
    setTimeout(() => { loadHistory(); }, 400);
  }, [callAction, loadHistory]);

  const handleToggleMute = useCallback(() => {
    if (!activeCall) return;
    callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/mute`, { muted: !activeCall.muted });
  }, [activeCall, callAction]);

  const handleSetDisposition = useCallback((dispId) => {
    if (!activeCall) return;
    callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/disposition`, { disposition: dispId });
  }, [activeCall, callAction]);

  const handleToggleAiHeader = useCallback(async () => {
    try {
      const { data } = await api.put('/voip/ai-config', { enabled: !aiConfig.enabled });
      if (data?.accounts) setVoipState(data);
      addToast?.('success', `Pré-atendimento IA ${!aiConfig.enabled ? 'ATIVADO' : 'desativado'}.`);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao alterar IA.');
    }
  }, [aiConfig.enabled, setVoipState, addToast]);

  const handleToggleAutoAnswer = useCallback(() => {
    callAction(
      '/voip/auto-answer',
      { enabled: !autoAnswer },
      `Auto-Atender ${!autoAnswer ? 'ATIVADO (1s quando livre)' : 'desativado'}.`
    );
  }, [autoAnswer, callAction]);

  const handleKeypadPress = useCallback((key) => {
    setPressedKey(key);
    setTimeout(() => setPressedKey((cur) => (cur === key ? '' : cur)), 140);
    if (activeCall && activeCall.state === 'active') {
      callAction(`/voip/calls/${encodeURIComponent(activeCall.callId)}/dtmf`, { digit: key });
    } else {
      setDialInput((prev) => (prev + key).slice(0, 32));
    }
  }, [activeCall, callAction]);

  const activeDoorStep = activeCall && doorConfirm.callId === activeCall.callId ? doorConfirm.step : 0;
  const canOpenDoor = role === 'admin' || role === 'operator';
  const handleOpenActiveDoor = useCallback(async () => {
    if (!activeCall?.deviceId || !canOpenDoor) return;
    if (activeDoorStep === 0) {
      setDoorConfirm({ callId: activeCall.callId, step: 1 });
      return;
    }
    setDoorOpening(true);
    try {
      await api.post(`/devices/${activeCall.deviceId}/open-door`, {
        reason: 'Acionamento via Central VoIP Compacta',
      });
      setDoorConfirm({ callId: null, step: 0 });
      addToast?.('success', `Porta liberada em ${activeCall.condoName || activeCall.deviceName}!`);
    } catch (err) {
      setDoorConfirm({ callId: null, step: 0 });
      addToast?.('error', err.response?.data?.error || 'Não foi possível abrir a porta.');
    } finally {
      setDoorOpening(false);
    }
  }, [activeCall, canOpenDoor, activeDoorStep, addToast]);

  const handleDialOut = useCallback((targetOverride = '', accOverride = '') => {
    const num = (targetOverride || dialInput).trim();
    if (!num) return addToast?.('warning', 'Digite um ramal ou número para discar.');
    const useAcc = accOverride || effectiveAccId;
    if (!useAcc) return addToast?.('warning', 'Cadastre e ative uma conta SIP primeiro.');
    setHideVideo(false);
    setRtspFailed(false);
    callAction('/voip/dial', { accountId: Number(useAcc), target: num }, `Chamando ${num}...`);
    if (!targetOverride) setDialInput('');
  }, [dialInput, effectiveAccId, callAction, addToast]);

  const handleTransfer = useCallback((targetOverride = '') => {
    if (!activeCall) return;
    const target = (targetOverride || transferInput).trim();
    if (!target) return addToast?.('warning', 'Informe o ramal de destino para transferir.');
    callAction(
      `/voip/calls/${encodeURIComponent(activeCall.callId)}/transfer`,
      { target },
      `Transferida para ${target}`
    );
    if (!targetOverride) {
      setTransferInput('');
      setShowTransferBox(false);
    }
  }, [activeCall, transferInput, callAction, addToast]);

  const handleQuickDirClick = useCallback((item) => {
    if (activeCall && (activeCall.state === 'active' || activeCall.state === 'held')) {
      setTransferInput(item.ext);
      if (compactMode) {
        setCompactSubPanel('transfer');
      } else {
        setShowTransferBox(true);
      }
    } else {
      setDialInput(item.ext);
      requestAnimationFrame(() => dialInputRef.current?.focus());
    }
  }, [activeCall, compactMode]);

  const handleSaveNote = useCallback((val) => {
    if (!activeCall) return;
    const targetId = activeCall.callId;
    setNoteDrafts((prev) => ({ ...prev, [targetId]: val }));
    api.post(`/voip/calls/${encodeURIComponent(targetId)}/note`, { note: val }).catch(() => {});
  }, [activeCall]);

  // Atalhos + Integração total com o teclado físico
  useEffect(() => {
    const onKey = (e) => {
      const tag = (e.target?.tagName || '').toLowerCase();
      if (tag === 'input' || tag === 'textarea' || tag === 'select') return;
      if (e.ctrlKey || e.altKey || e.metaKey) return;
      const isLiveView = compactMode || subTab === 'live';

      if (e.key === 'F2') {
        if (aiHeldCalls.length > 0) {
          e.preventDefault();
          handleAssumeAi(aiHeldCalls[0].callId);
        } else if (ringingCalls.length > 0) {
          e.preventDefault();
          handleAnswer(ringingCalls[0].callId);
        }
      } else if (e.key === 'F4' && activeCall) {
        e.preventDefault();
        handleHangup(activeCall.callId);
      } else if (e.key.toLowerCase() === 'm' && activeCall) {
        e.preventDefault();
        handleToggleMute();
      } else if (e.key.toLowerCase() === 'e' && activeCall && activeCall.state === 'active') {
        e.preventDefault();
        handleHold(activeCall.callId);
      } else if (isLiveView && /^[0-9*#]$/.test(e.key)) {
        e.preventDefault();
        handleKeypadPress(e.key);
      } else if (isLiveView && !activeCall && e.key === 'Backspace') {
        e.preventDefault();
        setDialInput((prev) => prev.slice(0, -1));
      } else if (isLiveView && !activeCall && e.key === 'Escape') {
        e.preventDefault();
        setDialInput('');
      } else if (isLiveView && !activeCall && e.key === 'Enter' && tag !== 'button' && tag !== 'a' && dialInput.trim()) {
        e.preventDefault();
        handleDialOut();
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [compactMode, subTab, aiHeldCalls, ringingCalls, activeCall, dialInput, handleAnswer, handleAssumeAi, handleHangup, handleToggleMute, handleHold, handleKeypadPress, handleDialOut]);

  const handleSaveAiConfig = async (e) => {
    e.preventDefault();
    setSavingAi(true);
    try {
      const payload = { ...currentAiDraft };
      delete payload.hasGroqApiKey;
      delete payload.groqApiKeyMask;
      if (aiGroqKeyInput.trim()) {
        payload.groqApiKey = aiGroqKeyInput.trim();
      }
      const { data } = await api.put('/voip/ai-config', payload);
      if (data?.accounts) setVoipState(data);
      setAiDraft(null);
      setAiGroqKeyInput('');
      setGroqTestResult(null);
      addToast?.('success', 'Configuração da IA salva e áudio em cache atualizado!');
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao salvar configuração da IA.');
    } finally {
      setSavingAi(false);
    }
  };

  const handleTestGroqKey = async () => {
    setTestingGroq(true);
    setGroqTestResult(null);
    try {
      const { data } = await api.post('/voip/ai-config/test-groq', {
        apiKey: aiGroqKeyInput.trim() || undefined,
      });
      setGroqTestResult(data);
      if (data?.ok) {
        addToast?.('success', 'Conexão Groq OK! Whisper e Llama disponíveis.');
      } else {
        addToast?.('error', data?.error || 'Falha ao validar chave Groq.');
      }
    } catch (err) {
      const msg = err.response?.data?.error || 'Erro ao testar chave Groq.';
      setGroqTestResult({ ok: false, error: msg });
      addToast?.('error', msg);
    } finally {
      setTestingGroq(false);
    }
  };

  const handleClearGroqKey = async () => {
    try {
      const { data } = await api.put('/voip/ai-config', { clearGroqApiKey: true });
      if (data?.accounts) setVoipState(data);
      setAiGroqKeyInput('');
      setGroqTestResult(null);
      addToast?.('success', 'Chave API Groq removida.');
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao remover chave Groq.');
    }
  };

  const handleOpenDoorForCall = async (targetCall) => {
    if (!targetCall?.deviceId) return;
    try {
      await api.post(`/devices/${targetCall.deviceId}/open-door`, {
        reason: 'Acionamento rápido via card da IA',
      });
      addToast?.('success', `Porta acionada em ${targetCall.condoName || targetCall.deviceName}!`);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Não foi possível abrir a porta.');
    }
  };

  const handleUploadAiWav = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    if (file.size > 2.5 * 1024 * 1024) {
      addToast?.('error', 'Arquivo muito grande. Use um .WAV curto (máx. 2,5 MB).');
      e.target.value = '';
      return;
    }
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        const { data } = await api.post('/voip/ai-config/audio', { wavBase64: String(reader.result || '') });
        if (data?.accounts) setVoipState(data);
        setAiDraft(null);
        addToast?.('success', 'Áudio .WAV personalizado enviado e convertido para G.711 8 kHz!');
      } catch (err) {
        addToast?.('error', err.response?.data?.error || 'Erro ao processar arquivo .WAV.');
      } finally {
        e.target.value = '';
      }
    };
    reader.readAsDataURL(file);
  };

  const handlePreviewAiVoice = async () => {
    setPreviewingAi(true);
    try {
      if (previewAudioRef.current) {
        previewAudioRef.current.pause();
      }
      if (previewUrlRef.current) {
        URL.revokeObjectURL(previewUrlRef.current);
      }
      const res = await api.get('/voip/ai-config/preview', { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      previewUrlRef.current = url;
      const audio = new Audio(url);
      previewAudioRef.current = audio;
      audio.onended = () => setPreviewingAi(false);
      audio.onerror = () => {
        setPreviewingAi(false);
        addToast?.('error', 'Não foi possível reproduzir a prévia.');
      };
      await audio.play();
    } catch (err) {
      setPreviewingAi(false);
      addToast?.('error', err.response?.data?.error || 'Erro ao gerar prévia da voz IA.');
    }
  };

  const handleSaveDirectory = async () => {
    setSavingDir(true);
    try {
      const { data } = await api.put('/voip/directory', { directory: currentDirDraft });
      if (data?.accounts) setVoipState(data);
      setDirDraft(null);
      addToast?.('success', 'Diretório rápido atualizado!');
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao salvar diretório.');
    } finally {
      setSavingDir(false);
    }
  };

  const handleExportPdf = async () => {
    setExportingPdf(true);
    try {
      const qs = new URLSearchParams({ days: String(histDays) });
      if (histCondo) qs.set('condo', histCondo);
      const res = await api.get(`/voip/report/pdf?${qs.toString()}`, { responseType: 'blob' });
      const url = URL.createObjectURL(res.data);
      const a = document.createElement('a');
      a.href = url;
      const condoSlug = histCondo
        ? `-${histCondo.toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '').slice(0, 28)}`
        : '';
      a.download = `relatorio-voip${condoSlug}-${histDays}d.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      URL.revokeObjectURL(url);
      addToast?.('success', 'Relatório PDF gerado com sucesso!');
    } catch {
      addToast?.('error', 'Erro ao gerar relatório PDF VoIP.');
    } finally {
      setExportingPdf(false);
    }
  };

  const handleDeleteHistoryItem = async (id) => {
    try {
      await api.delete(`/voip/history/${id}`);
      addToast?.('success', 'Registro excluído do histórico.');
      loadHistory();
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao excluir registro.');
    }
  };

  const handleClearHistory = async (scopeKey) => {
    setClearingHist(true);
    try {
      const qs = new URLSearchParams();
      if (scopeKey === 'older30') {
        qs.set('scope', 'older');
        qs.set('days', '30');
      } else {
        qs.set('scope', scopeKey);
      }
      if (histCondo) qs.set('condo', histCondo);
      const { data } = await api.delete(`/voip/history?${qs.toString()}`);
      setClearConfirmScope(null);
      addToast?.('success', `Histórico limpo (${data?.deleted ?? 0} registro(s) removido(s)).`);
      loadHistory();
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao limpar histórico.');
    } finally {
      setClearingHist(false);
    }
  };

  const handleConsultTransfer = () => {
    const target = transferInput.trim();
    if (!target) return addToast?.('warning', 'Informe o ramal para consultar.');
    handleDialOut(target, activeCall?.accountId ? String(activeCall.accountId) : '');
    setTransferInput('');
    setShowTransferBox(false);
    addToast?.('success', `Consultando ${target} — chamada anterior mantida em espera (Hold).`);
  };

  const handleCompleteAttendedTransfer = (sourceCallId, targetCallId) => {
    callAction(
      `/voip/calls/${encodeURIComponent(sourceCallId)}/attended-transfer`,
      { targetCallId },
      'Transferência assistida concluída!'
    );
  };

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

  const instructionLines = String(activeCall?.voipInstructions || '')
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);

  const histSearchNorm = histSearch.trim().toLowerCase();
  const filteredLogs = (historyData.logs || []).filter((l) => {
    if (histFilter === 'via_ai' && !l.via_ai) return false;
    if (histFilter === 'missed' && (l.status === 'answered' || l.status === 'transferred')) return false;
    if (histFilter === 'sla_miss' && (Number(l.wait_seconds) || 0) <= 15) return false;
    if (histSearchNorm) {
      const hay = `${l.condo_name || ''} ${l.caller_id || ''} ${l.device_name || ''} ${l.account_label || ''} ${l.note || ''}`.toLowerCase();
      if (!hay.includes(histSearchNorm)) return false;
    }
    return true;
  });

  const metrics = historyData.metrics || {};
  const totalAnsweredBi = Math.max(1, Number(metrics.answered) || 0);

  if (compactMode) {
    const primaryRingId = !activeCall && aiHeldCalls.length === 0 && ringingCalls.length > 0 ? ringingCalls[0].callId : null;
    const primaryAiId = !activeCall && aiHeldCalls.length > 0 ? aiHeldCalls[0].callId : null;
    const otherQueue = [
      ...aiHeldCalls.filter((c) => c.callId !== primaryAiId).map((c) => ({ ...c, _qType: 'ai' })),
      ...ringingCalls
        .filter((c) => c.callId !== activeCall?.callId && c.callId !== primaryRingId)
        .map((c) => ({ ...c, _qType: 'ringing' })),
      ...heldCalls.filter((c) => c.callId !== activeCall?.callId).map((c) => ({ ...c, _qType: 'held' })),
    ];
    const opStatus = voipState?.operatorStatus || 'available';
    const isDnd = opStatus === 'dnd';
    const flatKeypad = keypadRows.flat();
    const recentLogs = (historyData.logs || []).slice(0, 3);
    const compatibleHeldCall = activeCall && activeCall.state === 'active'
      ? heldCalls.find((c) => c.accountId === activeCall.accountId) || null
      : null;

    return (
      <div className="voip-compact-shell">
        {/* Topbar Compacta */}
        <div className="voip-compact-header">
          <div className="voip-compact-brand">
            <span className={`voip-dot ${wsConnected && registeredCount > 0 ? 'voip-dot-live' : ''}`} style={!(wsConnected && registeredCount > 0) ? { background: '#ef4444' } : undefined} />
            <span className="voip-compact-title">ID Pulse • VoIP</span>
            <span className={`voip-pill ${registeredCount > 0 ? 'voip-pill-ok' : 'voip-pill-err'}`} style={{ padding: '0.15rem 0.42rem', fontSize: '0.68rem' }}>
              {registeredCount}/{accounts.length}
            </span>
          </div>
          <div className="voip-compact-hbtns">
            <button
              type="button"
              className={`voip-compact-hbtn ${aiConfig.enabled ? 'is-pri' : ''}`}
              onClick={handleToggleAiHeader}
              title={`Pré-atendimento IA — ${getAiBadgeLabel(aiConfig)}`}
            >
              IA
            </button>
            <button
              type="button"
              className={`voip-compact-hbtn ${autoAnswer ? 'is-ok' : ''}`}
              onClick={handleToggleAutoAnswer}
              title="Auto-Atender quando livre"
            >
              Auto
            </button>
            <button
              type="button"
              className={`voip-compact-hbtn ${isDnd ? 'is-err' : ''}`}
              onClick={() => callAction('/voip/operator-status', { status: isDnd ? 'available' : 'dnd' }, isDnd ? 'DND desativado' : 'DND ativado')}
              title="Não Perturbe (DND)"
            >
              DND
            </button>
            {isStandaloneVoipWin && window.idpulse?.setVoipAlwaysOnTop && (
              <button
                type="button"
                className={`voip-compact-hbtn ${pinnedOnTop ? 'is-ok' : ''}`}
                onClick={() => setPinnedOnTop((v) => !v)}
                title={pinnedOnTop ? 'Soltar janela do topo' : 'Fixar Sempre no Topo'}
                aria-label="Sempre no Topo"
              >
                <Pin size={13} />
              </button>
            )}
            <button
              type="button"
              className="voip-compact-hbtn"
              onClick={() => setCompactMode(false)}
              title="Expandir para Modo Completo"
              aria-label="Expandir"
            >
              <Maximize2 size={13} />
            </button>
          </div>
        </div>

        {/* Faixa compacta de contas SIP */}
        {accounts.length > 0 && (
          <div className="voip-compact-accounts">
            {accounts.map((a) => (
              <span
                key={a.id}
                className={`voip-compact-accpill ${a.regState === 'registered' ? 'is-ok' : a.regState === 'registering' ? 'is-warn' : 'is-err'}`}
                title={`${a.username} • ${a.server}:${a.port} (${a.transport})`}
              >
                <span className="voip-compact-accdot" />
                <span className="truncate">{a.label || a.username}</span>
              </span>
            ))}
          </div>
        )}

        {/* Corpo Compacto */}
        <div className="voip-compact-body">
          {activeCall ? (
            <>
              <div className="voip-compact-card">
                <div className="voip-compact-callhead">
                  <div style={{ minWidth: 0 }}>
                    <div className="voip-compact-condo">{activeCall.condoName || 'Atendimento VoIP'}</div>
                    <div className="voip-compact-sub">{activeCall.deviceName || 'Ramal'} • R.{activeCall.callerId}</div>
                  </div>
                  <div style={{ textAlign: 'right', flexShrink: 0 }}>
                    <div className={`voip-compact-timer ${activeCall.state === 'held' ? 'is-warn' : ''}`}>
                      {fmtDuration((nowMs - (activeCall.answerStartMs || activeCall.waitStartMs || nowMs)) / 1000)}
                    </div>
                    <div className="voip-compact-rtp">
                      {activeCall.state === 'held'
                        ? 'EM ESPERA'
                        : `${activeCall.rtpJitterMs || 0}ms • ${activeCall.rtpLossPct || 0}%`}
                    </div>
                  </div>
                </div>

                {activeCall.aiSummary && (
                  <div className="voip-compact-aisummary">
                    <div className="voip-ai-chips">
                      <span className="voip-ai-badge" style={{ padding: '1px 6px', fontSize: '0.64rem' }}>🤖 IA</span>
                      {activeCall.aiSummary.intent && <span className="voip-ai-chip is-intent">{activeCall.aiSummary.intent}</span>}
                      {activeCall.aiSummary.bloco && <span className="voip-ai-chip">Bl. {activeCall.aiSummary.bloco}</span>}
                      {activeCall.aiSummary.apto && <span className="voip-ai-chip">Ap. {activeCall.aiSummary.apto}</span>}
                    </div>
                    {activeCall.aiSummary.transcript && (
                      <div style={{ fontStyle: 'italic' }}>“{activeCall.aiSummary.transcript}”</div>
                    )}
                  </div>
                )}

                {instructionLines.length > 0 && (
                  <div className="voip-compact-note">
                    {instructionLines.slice(0, 2).join(' • ')}
                  </div>
                )}

                {activeCall.hasRtsp && activeCall.deviceId && (
                  !hideVideo ? (
                    <div className="voip-compact-video">
                      {rtspMode === 'mjpeg' ? (
                        <img
                          src={`/api/rtsp/stream/${activeCall.deviceId}?format=mjpeg&token=${encodeURIComponent(token)}`}
                          alt={activeCall.deviceName}
                          onError={() => setRtspFailed(true)}
                        />
                      ) : (
                        <video ref={videoRef} autoPlay playsInline muted />
                      )}
                      <span className="voip-video-badge"><span className="voip-dot voip-dot-live" /> AO VIVO</span>
                      <button type="button" className="voip-video-hide-btn" onClick={() => setHideVideo(true)}>Ocultar</button>
                    </div>
                  ) : (
                    <button type="button" className="voip-compact-showvid" onClick={() => { setRtspFailed(false); setHideVideo(false); }}>
                      <Video size={13} /> Mostrar câmera RTSP
                    </button>
                  )
                )}

                {activeCall.deviceId && canOpenDoor && !activeCall.hideOpenDoor && (
                  <button
                    type="button"
                    disabled={doorOpening}
                    onClick={handleOpenActiveDoor}
                    className={`voip-compact-door ${activeDoorStep === 1 ? 'is-confirm' : ''}`}
                  >
                    <DoorOpen size={15} />
                    {doorOpening
                      ? 'Acionando...'
                      : activeDoorStep === 1
                        ? 'Confirmar Abertura (2ª etapa)'
                        : 'Abrir Porta / Portão'}
                  </button>
                )}
              </div>

              {/* Barra de 5 ações rápidas */}
              <div className="voip-compact-actions">
                <button
                  type="button"
                  className={`voip-compact-act ${activeCall.muted ? 'is-err' : ''}`}
                  onClick={handleToggleMute}
                >
                  {activeCall.muted ? <MicOff size={15} /> : <Mic size={15} />}
                  <span>{activeCall.muted ? 'Mudo' : 'Mic'}</span>
                </button>
                <button
                  type="button"
                  className={`voip-compact-act ${activeCall.state === 'held' ? 'is-warn' : ''}`}
                  onClick={() => (activeCall.state === 'held' ? handleResume(activeCall.callId) : handleHold(activeCall.callId))}
                >
                  {activeCall.state === 'held' ? <Play size={15} /> : <Pause size={15} />}
                  <span>{activeCall.state === 'held' ? 'Voltar' : 'Espera'}</span>
                </button>
                <button
                  type="button"
                  className={`voip-compact-act ${compactSubPanel === 'dtmf' ? 'is-pri' : ''}`}
                  onClick={() => setCompactSubPanel((p) => (p === 'dtmf' ? '' : 'dtmf'))}
                >
                  <Grid3x3 size={15} />
                  <span>DTMF</span>
                </button>
                <button
                  type="button"
                  className={`voip-compact-act ${compactSubPanel === 'transfer' ? 'is-pri' : ''}`}
                  onClick={() => setCompactSubPanel((p) => (p === 'transfer' ? '' : 'transfer'))}
                >
                  <ArrowRightLeft size={15} />
                  <span>Transf.</span>
                </button>
                <button
                  type="button"
                  className="voip-compact-act is-err"
                  onClick={() => handleHangup(activeCall.callId)}
                >
                  <PhoneOff size={15} />
                  <span>Desligar</span>
                </button>
              </div>

              {compatibleHeldCall && (
                <button
                  type="button"
                  className="voip-compact-door"
                  style={{ background: '#10b981', color: '#06120d' }}
                  onClick={() => handleCompleteAttendedTransfer(compatibleHeldCall.callId, activeCall.callId)}
                >
                  <ArrowRightLeft size={14} /> Concluir Transf. Assistida ({compatibleHeldCall.condoName} → {activeCall.callerId})
                </button>
              )}

              {compactSubPanel === 'dtmf' && (
                <div className="voip-compact-subpanel">
                  <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem' }}>
                    <strong>Teclado DTMF</strong>
                    <span className="mono" style={{ color: 'var(--primary)' }}>{dtmfLog || '—'}</span>
                  </div>
                  <div className="voip-compact-keypad">
                    {flatKeypad.map(([k, sub]) => (
                      <button
                        key={k}
                        type="button"
                        className={`voip-compact-key ${pressedKey === k ? 'is-pressed' : ''}`}
                        onClick={() => handleKeypadPress(k)}
                      >
                        <span>{k}</span>
                        {sub ? <span className="voip-compact-key-sub">{sub}</span> : <span className="voip-compact-key-sub">&nbsp;</span>}
                      </button>
                    ))}
                  </div>
                </div>
              )}

              {compactSubPanel === 'transfer' && (
                <div className="voip-compact-subpanel">
                  <div style={{ fontSize: '0.72rem', fontWeight: 700 }}>Transferência Rápida</div>
                  <div style={{ display: 'flex', gap: 6 }}>
                    <input
                      className="voip-input"
                      style={{ padding: '0.4rem 0.55rem', fontSize: '0.76rem' }}
                      placeholder="Ramal destino..."
                      value={transferInput}
                      onChange={(e) => setTransferInput(e.target.value)}
                    />
                    <button type="button" className="voip-compact-btn-pri" onClick={() => { handleTransfer(); setCompactSubPanel(''); }}>
                      Cega
                    </button>
                    <button type="button" className="voip-compact-btn-sec" onClick={() => { handleConsultTransfer(); setCompactSubPanel(''); }}>
                      Cons.
                    </button>
                  </div>
                  {quickDirectory.length > 0 && (
                    <div className="voip-compact-dirgrid">
                      {quickDirectory.slice(0, 6).map((item, idx) => (
                        <button
                          key={`${item.ext}-${idx}`}
                          type="button"
                          className="voip-compact-dirbtn"
                          onClick={() => setTransferInput(item.ext)}
                          title={`Preencher ${item.name} (${item.ext})`}
                        >
                          <span className="truncate">{item.name}</span>
                          <span className="mono muted">{item.ext}</span>
                        </button>
                      ))}
                    </div>
                  )}
                </div>
              )}

              {/* Tabulação 1-clique */}
              <div className="voip-compact-disp">
                {DISPOSITIONS.slice(0, 4).map((d) => (
                  <button
                    key={d.id}
                    type="button"
                    className={`voip-compact-dispbtn ${activeCall.disposition === d.id ? 'is-selected' : ''}`}
                    onClick={() => handleSetDisposition(d.id)}
                  >
                    {d.label.split(' ')[0]}
                  </button>
                ))}
              </div>
            </>
          ) : aiHeldCalls.length > 0 ? (
            (() => {
              const ac = aiHeldCalls[0];
              const phaseInfo = getAiPhaseDisplay(ac.aiPhase);
              const chat = Array.isArray(ac.aiChat) ? ac.aiChat : [];
              const summary = ac.aiSummary || null;
              return (
                <div className="voip-ai-card">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                    <span className="voip-ai-badge">🤖 Atendida pela IA</span>
                    <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', fontWeight: 700, color: '#ddd6fe' }}>
                      {fmtDuration((nowMs - (ac.waitStartMs || nowMs)) / 1000)}
                    </span>
                  </div>
                  <div>
                    <div className="voip-compact-condo" style={{ fontSize: '0.96rem' }}>{ac.condoName || 'Chamada SIP'}</div>
                    <div className="voip-compact-sub">{ac.deviceName || 'Ramal'} • R.{ac.callerId}</div>
                  </div>
                  <div className={`voip-ai-phase ${phaseInfo.cls}`}>
                    <span>{phaseInfo.text}</span>
                  </div>
                  {summary && (
                    <div className="voip-ai-chips">
                      {summary.intent && <span className="voip-ai-chip is-intent">{summary.intent}</span>}
                      {summary.bloco && <span className="voip-ai-chip">Bl. {summary.bloco}</span>}
                      {summary.apto && <span className="voip-ai-chip">Ap. {summary.apto}</span>}
                      {summary.visitorName && <span className="voip-ai-chip">{summary.visitorName}</span>}
                    </div>
                  )}
                  {chat.length > 0 && (
                    <div className="voip-ai-chat" style={{ maxHeight: 120 }}>
                      {chat.map((msg, idx) => (
                        <div
                          key={`${ac.callId}-cchat-${idx}`}
                          className={`voip-ai-bubble ${msg.role === 'visitor' ? 'is-visitor' : msg.role === 'system' ? 'is-system' : 'is-ai'}`}
                        >
                          <strong>{msg.role === 'visitor' ? '👤 ' : msg.role === 'system' ? 'ℹ️ ' : '🤖 '}</strong>
                          <span>{msg.text}</span>
                        </div>
                      ))}
                    </div>
                  )}
                  <div style={{ display: 'flex', gap: 6 }}>
                    <button type="button" className="voip-assume-btn" style={{ flex: 1 }} onClick={() => handleAssumeAi(ac.callId)}>
                      <Headphones size={13} /> Assumir (F2)
                    </button>
                    {ac.deviceId && canOpenDoor && !ac.hideOpenDoor && (
                      <button
                        type="button"
                        className="voip-compact-btn-sec"
                        style={{ padding: '0.4rem 0.6rem', whiteSpace: 'nowrap' }}
                        onClick={() => handleOpenDoorForCall(ac)}
                      >
                        <DoorOpen size={13} /> Abrir
                      </button>
                    )}
                  </div>
                </div>
              );
            })()
          ) : ringingCalls.length > 0 ? (
            (() => {
              const rc = ringingCalls[0];
              const waitSec = Math.max(0, (nowMs - (rc.waitStartMs || nowMs)) / 1000);
              const sla = getSlaInfo(waitSec);
              return (
                <div className="voip-compact-ringcard">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <span className="voip-pill voip-pill-ok">Chamada Recebida</span>
                    <span className={`voip-pill ${sla.pill}`}>{fmtDuration(waitSec)} • {sla.label}</span>
                  </div>
                  <div style={{ textAlign: 'center', padding: '0.75rem 0' }}>
                    <div className="voip-compact-condo" style={{ fontSize: '1.05rem' }}>{rc.condoName || 'Chamada SIP'}</div>
                    <div className="voip-compact-sub">{rc.deviceName || 'Ramal'} • R.{rc.callerId}</div>
                    <div style={{ fontSize: '0.7rem', color: 'var(--primary)', fontFamily: 'monospace', marginTop: 4 }}>{rc.accountLabel}</div>
                  </div>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 8 }}>
                    <button type="button" className="voip-compact-answer" onClick={() => handleAnswer(rc.callId)}>
                      <Phone size={15} /> Atender (F2)
                    </button>
                    <button type="button" className="voip-compact-reject" onClick={() => handleReject(rc.callId)}>
                      <PhoneOff size={15} /> Desviar
                    </button>
                  </div>
                </div>
              );
            })()
          ) : (
            <>
              <div className={`voip-compact-ready ${isDnd ? 'is-dnd' : ''}`}>
                <span className="voip-compact-ready-dot" />
                <span>{isDnd ? 'Não Perturbe ativo — chamadas desviadas' : 'Aguardando chamadas • F2 atende'}</span>
              </div>

              <div className="voip-compact-card" style={{ gap: '0.55rem' }}>
                <select
                  className="voip-select"
                  style={{ padding: '0.45rem 0.65rem', fontSize: '0.76rem' }}
                  value={effectiveAccId}
                  onChange={(e) => setSelectedAccId(e.target.value)}
                >
                  {enabledAccounts.length === 0 && <option value="">Sem conta SIP ativa</option>}
                  {enabledAccounts.map((a) => (
                    <option key={a.id} value={a.id}>{a.label} • {a.username}</option>
                  ))}
                </select>

                <div style={{ display: 'flex', gap: 6 }}>
                  <input
                    ref={dialInputRef}
                    className="voip-input mono"
                    style={{ padding: '0.48rem 0.65rem', fontSize: '0.92rem' }}
                    placeholder="Ramal ou número..."
                    value={dialInput}
                    onChange={(e) => setDialInput(e.target.value)}
                    onKeyDown={(e) => { if (e.key === 'Enter' && dialInput.trim()) handleDialOut(); }}
                  />
                  <button
                    type="button"
                    className="voip-compact-hbtn"
                    style={{ padding: '0 0.62rem', height: 'auto' }}
                    onClick={() => setDialInput((v) => v.slice(0, -1))}
                    aria-label="Apagar"
                  >
                    <Delete size={14} />
                  </button>
                </div>

                <div className="voip-compact-keypad">
                  {flatKeypad.map(([k, sub]) => (
                    <button
                      key={k}
                      type="button"
                      className={`voip-compact-key ${pressedKey === k ? 'is-pressed' : ''}`}
                      onClick={() => handleKeypadPress(k)}
                    >
                      <span>{k}</span>
                      {sub ? <span className="voip-compact-key-sub">{sub}</span> : <span className="voip-compact-key-sub">&nbsp;</span>}
                    </button>
                  ))}
                </div>

                <button type="button" className="voip-compact-answer" onClick={() => handleDialOut()}>
                  <Phone size={15} /> Ligar
                </button>
              </div>

              {quickDirectory.length > 0 && (
                <div className="voip-compact-section">
                  <div className="voip-compact-section-title">Atalhos rápidos</div>
                  <div className="voip-compact-dirgrid">
                    {quickDirectory.slice(0, 4).map((item, idx) => (
                      <button
                        key={`${item.ext}-${idx}`}
                        type="button"
                        className="voip-compact-dirbtn"
                        onClick={() => handleQuickDirClick(item)}
                        title={`Preencher ${item.name} (${item.ext}) no discador`}
                      >
                        <span className="truncate">{item.name}</span>
                        <span className="mono muted">{item.ext}</span>
                      </button>
                    ))}
                  </div>
                </div>
              )}

              <div className="voip-compact-recent">
                <div className="voip-compact-section-title" style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Últimas ligações</span>
                  <button
                    type="button"
                    className="voip-compact-link"
                    onClick={() => { setCompactMode(false); setSubTab('history'); loadHistory(); }}
                  >
                    Ver tudo
                  </button>
                </div>
                {recentLogs.length === 0 ? (
                  <div className="voip-compact-sub" style={{ padding: '0.2rem 0' }}>Nenhuma ligação registrada hoje.</div>
                ) : (
                  recentLogs.map((l) => {
                    const isMissed = l.status !== 'answered' && l.status !== 'transferred';
                    return (
                      <div key={l.id} className="voip-compact-recent-row">
                        <div style={{ minWidth: 0 }}>
                          <div className="voip-compact-qname truncate">{l.condo_name || l.caller_id || 'Chamada'}</div>
                          <div className="voip-compact-sub">
                            R.{l.caller_id || '—'} • {l.via_ai ? 'IA • ' : ''}{isMissed ? 'Perdida' : fmtDuration(l.duration_seconds || 0)}
                          </div>
                        </div>
                        {l.caller_id && (
                          <button
                            type="button"
                            className="voip-compact-btn-sec"
                            title="Retornar ligação"
                            onClick={() => handleDialOut(l.caller_id)}
                          >
                            <Phone size={12} />
                          </button>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </>
          )}

          {/* Fila Compacta (IA / Tocando / Espera) */}
          {otherQueue.length > 0 && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {otherQueue.slice(0, 4).map((q) => (
                <div key={q.callId} className={`voip-compact-queueitem ${q._qType === 'ai' ? 'is-ai' : q._qType === 'ringing' ? 'is-ring' : ''}`}>
                  <div style={{ minWidth: 0 }}>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 5 }}>
                      <span className={`voip-pill ${q._qType === 'ai' ? 'voip-pill-ok' : q._qType === 'ringing' ? 'voip-pill-err' : 'voip-pill-warn'}`} style={{ padding: '0.1rem 0.35rem', fontSize: '0.65rem' }}>
                        {q._qType === 'ai' ? 'IA' : q._qType === 'ringing' ? 'TOCANDO' : 'ESPERA'}
                      </span>
                      <span className="voip-compact-qname truncate">{q.condoName || 'Chamada'}</span>
                    </div>
                    <div className="voip-compact-sub">
                      {q._qType === 'ai' && q.aiSummary
                        ? `${q.aiSummary.intent || 'IA'}${q.aiSummary.bloco ? ` • Bl. ${q.aiSummary.bloco}` : ''}${q.aiSummary.apto ? ` Ap. ${q.aiSummary.apto}` : ''}`
                        : `${q.deviceName || `R.${q.callerId}`} • ${fmtDuration((nowMs - (q.waitStartMs || nowMs)) / 1000)}`}
                    </div>
                  </div>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 5, flexShrink: 0 }}>
                    {q._qType === 'ringing' && (
                      <button
                        type="button"
                        className="voip-compact-btn-sec"
                        style={{ padding: '0.32rem 0.45rem', color: '#f87171', borderColor: 'rgba(239,68,68,0.35)' }}
                        title="Desviar / Interromper toque"
                        aria-label="Desviar / Interromper toque"
                        onClick={() => handleReject(q.callId)}
                      >
                        <PhoneOff size={12} />
                      </button>
                    )}
                    <button
                      type="button"
                      className="voip-compact-btn-pri"
                      onClick={() => {
                        if (q._qType === 'ai') handleAssumeAi(q.callId);
                        else if (q._qType === 'ringing') handleAnswer(q.callId);
                        else handleResume(q.callId);
                      }}
                    >
                      {q._qType === 'ai' ? 'Assumir' : q._qType === 'ringing' ? 'Atender' : 'Retomar'}
                    </button>
                  </div>
                </div>
              ))}
            </div>
          )}
        </div>

        {/* Rodapé Mini-Mixer sempre visível */}
        <div className="voip-compact-mixer">
          <label className="voip-compact-slider">
            <div>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Volume2 size={12} /> Fone</span>
              <span className="mono">{Math.round((speakerVolume ?? 1) * 100)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="150"
              value={Math.round((speakerVolume ?? 1) * 100)}
              onChange={(e) => updateSpeakerVolume?.(Number(e.target.value) / 100)}
            />
          </label>
          <label className="voip-compact-slider">
            <div>
              <span style={{ display: 'inline-flex', alignItems: 'center', gap: 4 }}><Mic size={12} /> Mic</span>
              <span className="mono">{Math.round((micGain ?? 1) * 100)}%</span>
            </div>
            <input
              type="range"
              min="0"
              max="200"
              value={Math.round((micGain ?? 1) * 100)}
              onChange={(e) => updateMicGain?.(Number(e.target.value) / 100)}
            />
          </label>
        </div>
      </div>
    );
  }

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
              <div className="voip-brand-sub">Multi-conta SIP • Pré-atendimento IA • Gravação delegada à nuvem PxTalk</div>
            </div>
          </div>

          <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
            <button
              type="button"
              className="voip-toggle-pill"
              onClick={() => setCompactMode(true)}
              title="Alternar para Modo Compacto lateral (380×640)"
            >
              <Minimize2 size={13} /> Compacto
            </button>

            <button
              type="button"
              className={`voip-toggle-pill ${aiConfig.enabled ? 'is-ai-on' : ''}`}
              onClick={handleToggleAiHeader}
              title="Atende automaticamente e segura na espera com aviso de voz em português (respeita filtro por condomínio)"
            >
              <Bot size={13} /> {getAiBadgeLabel(aiConfig)}
            </button>

            <button
              type="button"
              className={`voip-toggle-pill ${autoAnswer ? 'is-auto-on' : ''}`}
              onClick={handleToggleAutoAnswer}
              title="Atende em 1s direto no headset quando o posto estiver livre"
            >
              <Zap size={13} /> Auto-Atender: {autoAnswer ? 'ON' : 'OFF'}
            </button>

            <select
              className="voip-select"
              style={{ width: 'auto', minWidth: 168, padding: '0.38rem 0.65rem' }}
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
              <option value="available">🟢 Disponível</option>
              <option value="break">🟡 Pausa / Intervalo</option>
              <option value="dnd">🔴 Não Perturbe</option>
            </select>

            <div className="filter-chips" style={{ margin: 0 }}>
              <button type="button" className={`filter-chip ${subTab === 'live' ? 'active' : ''}`} onClick={() => setSubTab('live')}>
                <PhoneIncoming size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Console {ringingCalls.length + aiHeldCalls.length > 0 ? `(${ringingCalls.length + aiHeldCalls.length})` : ''}
              </button>
              <button type="button" className={`filter-chip ${subTab === 'ai' ? 'active' : ''}`} onClick={() => setSubTab('ai')}>
                <Bot size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                IA &amp; Diretório
              </button>
              <button type="button" className={`filter-chip ${subTab === 'accounts' ? 'active' : ''}`} onClick={() => setSubTab('accounts')}>
                <Settings size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Contas ({accounts.length})
              </button>
              <button type="button" className={`filter-chip ${subTab === 'history' ? 'active' : ''}`} onClick={() => { setSubTab('history'); loadHistory(); }}>
                <History size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} />
                Histórico &amp; BI
              </button>
            </div>
          </div>
        </div>

        {/* Faixa de Contas SIP + Atalhos */}
        <div className="voip-accounts-strip">
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
            {accounts.length === 0 ? (
              <span style={{ color: 'var(--muted)', fontSize: '0.76rem' }}>
                Nenhuma conta SIP cadastrada — abra <strong>Contas</strong> para configurar seus ramais PxTalk.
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
            <span><span className="voip-kbd">F2</span> Atender/Assumir</span>
            <span><span className="voip-kbd">M</span> Mudo</span>
            <span><span className="voip-kbd">E</span> Espera</span>
            <span><span className="voip-kbd">F4</span> Desligar</span>
          </div>
        </div>
      </div>

      {/* Faixa de 5 KPIs em Tempo Real */}
      {subTab === 'live' && (
        <div className="voip-kpis-5">
          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Contas Online</div>
              <div className="voip-kpi-val" style={{ color: registeredCount > 0 ? '#34d399' : 'var(--muted)' }}>
                {registeredCount}/{accounts.length}
              </div>
            </div>
            <div className="voip-kpi-icon" style={{ color: '#34d399', background: 'rgba(16,185,129,0.12)' }}><Radio size={16} /></div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">SLA &le; 15s</div>
              <div className="voip-kpi-val" style={{ color: (metrics.slaPct ?? 100) >= 85 ? '#34d399' : '#fbbf24' }}>
                {metrics.slaPct ?? 100}%
              </div>
            </div>
            <div className="voip-kpi-icon" style={{ color: '#60a5fa', background: 'rgba(59,130,246,0.12)' }}><CheckCircle2 size={16} /></div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Fila / Retidas IA</div>
              <div className="voip-kpi-val" style={{ color: aiHeldCalls.length > 0 ? '#c4b5fd' : ringingCalls.length > 0 ? '#fbbf24' : 'var(--text)' }}>
                {ringingCalls.length} / {aiHeldCalls.length}
              </div>
            </div>
            <div className="voip-kpi-icon" style={{ color: '#c4b5fd', background: 'rgba(139,92,246,0.16)' }}><Bot size={16} /></div>
          </div>

          <div className="voip-kpi-card">
            <div>
              <div className="voip-kpi-label">Atendimento Ativo</div>
              <div className="voip-kpi-val" style={{ color: activeCall ? '#34d399' : 'var(--muted)' }}>
                {activeCall ? fmtDuration((nowMs - (activeCall.answerStartMs || nowMs)) / 1000) : 'Livre'}
              </div>
            </div>
            <div className="voip-kpi-icon" style={activeCall ? { color: '#34d399', background: 'rgba(16,185,129,0.14)' } : undefined}>
              <Clock size={16} />
            </div>
          </div>

          <button
            type="button"
            className="voip-kpi-card"
            style={{ cursor: 'pointer', textAlign: 'left', border: (metrics.missed || 0) > 0 ? '1px solid rgba(239,68,68,0.45)' : undefined }}
            onClick={() => { setHistFilter('missed'); setSubTab('history'); loadHistory(); }}
            title="Abrir chamadas perdidas para retorno rápido"
          >
            <div>
              <div className="voip-kpi-label">Perdidas p/ Retorno</div>
              <div className="voip-kpi-val" style={{ color: (metrics.missed || 0) > 0 ? '#f87171' : 'var(--muted)' }}>
                {metrics.missed || 0}
              </div>
            </div>
            <div className="voip-kpi-icon" style={(metrics.missed || 0) > 0 ? { color: '#f87171', background: 'rgba(239,68,68,0.16)' } : undefined}>
              <PhoneOff size={16} />
            </div>
          </button>
        </div>
      )}

      {/* SUB-ABA 1: CONSOLE PRINCIPAL */}
      {subTab === 'live' && (
        <>
        {mutedCallers.length > 0 && (
          <div style={{
            display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between',
            gap: '0.5rem', padding: '0.55rem 0.8rem', marginBottom: '0.65rem', borderRadius: 10,
            background: 'rgba(245,158,11,0.12)', border: '1px solid rgba(245,158,11,0.45)',
            fontSize: '0.76rem', color: '#fde68a',
          }}>
            <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: '0.45rem' }}>
              <strong>Ramais em quarentena (anti-loop):</strong>
              {mutedCallers.map((m) => {
                const leftSec = Math.max(0, Math.ceil(((m.untilMs || 0) - nowMs) / 1000));
                const leftTxt = leftSec >= 60 ? `${Math.ceil(leftSec / 60)}m` : `${leftSec}s`;
                return (
                  <span key={m.callerKey} style={{
                    display: 'inline-flex', alignItems: 'center', gap: 6, padding: '2px 8px',
                    borderRadius: 999, background: 'rgba(15,23,42,0.7)', border: '1px solid rgba(245,158,11,0.4)',
                  }}>
                    <span className="mono">{m.callerId}</span>
                    {m.label ? <span style={{ opacity: 0.8 }}>({m.label})</span> : null}
                    <span style={{ opacity: 0.85 }}>{leftTxt}</span>
                    <button
                      type="button"
                      onClick={() => handleUnmuteCaller(m.callerId)}
                      style={{
                        border: 'none', borderRadius: 999, padding: '1px 7px', cursor: 'pointer',
                        background: '#f59e0b', color: '#090d16', fontWeight: 700, fontSize: '0.68rem',
                      }}
                    >
                      Liberar
                    </button>
                  </span>
                );
              })}
            </div>
          </div>
        )}
        <div className="voip-console-grid">
          {/* Coluna 1: IA Held + Fila com Semáforo SLA + Hold + Diretório Rápido */}
          <div style={{ display: 'flex', flexDirection: 'column', gap: '0.75rem' }}>
            {/* Atendidas pela IA */}
            {aiHeldCalls.length > 0 && (
              <div className="voip-panel">
                <div className="voip-panel-head">
                  <span className="voip-panel-title"><Bot size={15} color="#c4b5fd" /> Atendidas pela IA</span>
                  <span className="voip-ai-badge">{aiHeldCalls.length} em espera</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {aiHeldCalls.map((c) => {
                    const phaseInfo = getAiPhaseDisplay(c.aiPhase);
                    const chat = Array.isArray(c.aiChat) ? c.aiChat : [];
                    const summary = c.aiSummary || null;
                    return (
                      <div key={c.callId} className="voip-ai-card">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6 }}>
                          <span className="voip-ai-badge">🤖 Atendido pelo sistema de IA</span>
                          <span style={{ fontFamily: 'monospace', fontSize: '0.72rem', fontWeight: 700, color: '#ddd6fe' }}>
                            {fmtDuration((nowMs - c.waitStartMs) / 1000)}
                          </span>
                        </div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--text)' }}>{c.condoName}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                          {c.deviceName} • Ramal <strong>{c.callerId}</strong> • {c.accountLabel}
                        </div>
                        <div className={`voip-ai-phase ${phaseInfo.cls}`}>
                          <span>{phaseInfo.text}</span>
                        </div>
                        {summary && (
                          <div className="voip-ai-chips">
                            {summary.intent && <span className="voip-ai-chip is-intent">{summary.intent}</span>}
                            {summary.bloco && <span className="voip-ai-chip">Bloco {summary.bloco}</span>}
                            {summary.apto && <span className="voip-ai-chip">Apto {summary.apto}</span>}
                            {summary.visitorName && <span className="voip-ai-chip">{summary.visitorName}</span>}
                          </div>
                        )}
                        {chat.length > 0 && (
                          <div className="voip-ai-chat">
                            {chat.map((msg, idx) => (
                              <div
                                key={`${c.callId}-chat-${idx}`}
                                className={`voip-ai-bubble ${msg.role === 'visitor' ? 'is-visitor' : msg.role === 'system' ? 'is-system' : 'is-ai'}`}
                              >
                                <strong>{msg.role === 'visitor' ? '👤 Visitante: ' : msg.role === 'system' ? 'ℹ️ ' : '🤖 IA: '}</strong>
                                <span>{msg.text}</span>
                              </div>
                            ))}
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: '0.45rem' }}>
                          <button type="button" className="voip-assume-btn" style={{ flex: 1 }} onClick={() => handleAssumeAi(c.callId)}>
                            <Headphones size={13} /> Assumir Atendimento
                          </button>
                          {c.deviceId && canOpenDoor && !c.hideOpenDoor && (
                            <button
                              type="button"
                              className="secondary-btn"
                              style={{ fontSize: '0.74rem', padding: '0.42rem 0.65rem', whiteSpace: 'nowrap' }}
                              onClick={() => handleOpenDoorForCall(c)}
                            >
                              <DoorOpen size={13} /> Abrir
                            </button>
                          )}
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}

            {/* Fila Tocando com Semáforo SLA */}
            <div className="voip-panel">
              <div className="voip-panel-head">
                <span className="voip-panel-title"><PhoneIncoming size={15} color="#fbbf24" /> Fila de Chamadas</span>
                <span className={`voip-pill ${ringingCalls.length > 0 ? 'voip-pill-warn' : ''}`}>
                  {ringingCalls.length} tocando
                </span>
              </div>

              {ringingCalls.length === 0 ? (
                <div style={{
                  textAlign: 'center', padding: '1.35rem 0.7rem', color: 'var(--muted)', fontSize: '0.76rem',
                  border: '1px dashed rgba(148,163,184,0.2)', borderRadius: 11, background: 'rgba(11,15,23,0.45)',
                }}>
                  <CheckCircle2 size={20} style={{ opacity: 0.4, marginBottom: 4 }} />
                  <div>Fila limpa — aguardando ligações.</div>
                </div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.55rem' }}>
                  {ringingCalls.map((c, idx) => {
                    const waitSec = Math.max(0, Math.floor((nowMs - c.waitStartMs) / 1000));
                    const sla = getSlaInfo(waitSec);
                    const aiLeft = c.aiScheduledAtMs ? Math.max(0, Math.ceil((c.aiScheduledAtMs - nowMs) / 1000)) : null;
                    return (
                      <div key={c.callId} className={`voip-ring-card ${sla.cls}`}>
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', fontSize: '0.72rem', gap: 6 }}>
                          <span className={`voip-pill ${sla.pill}`} style={{ padding: '1px 7px', fontFamily: 'monospace' }}>
                            {waitSec}s • {sla.label}
                          </span>
                          <span style={{ color: 'var(--muted)', fontFamily: 'monospace', fontSize: '0.67rem' }}>{c.accountLabel}</span>
                        </div>
                        <div style={{ fontSize: '0.86rem', fontWeight: 700, color: 'var(--text)' }}>{c.condoName}</div>
                        <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                          {c.deviceName} • Ramal <strong>{c.callerId}</strong>
                        </div>
                        {aiLeft !== null ? (
                          <div style={{ fontSize: '0.7rem', color: '#c4b5fd', fontWeight: 600 }}>
                            🤖 IA assume automaticamente em {aiLeft}s
                          </div>
                        ) : aiConfig.enabled && c.aiSkipReason && (
                          <div style={{ fontSize: '0.69rem', color: 'var(--muted)' }}>
                            {c.aiSkipReason === 'condo_not_selected'
                              ? 'ℹ️ IA desativada p/ este condomínio'
                              : c.aiSkipReason === 'no_condo_match'
                                ? 'ℹ️ IA ignorou (ramal sem condomínio vinculado)'
                                : c.aiSkipReason === 'operator_free'
                                  ? 'ℹ️ IA em modo "só quando ocupado"'
                                  : ''}
                          </div>
                        )}
                        <div style={{ display: 'flex', gap: '0.45rem', marginTop: '0.2rem' }}>
                          <button
                            type="button"
                            className="voip-corner-answer"
                            style={{ padding: '0.4rem 0.6rem', fontSize: '0.74rem' }}
                            onClick={() => handleAnswer(c.callId)}
                          >
                            <Phone size={13} /> {activeCall ? 'Segurar e Atender' : `Atender${idx === 0 ? ' (F2)' : ''}`}
                          </button>
                          <button
                            type="button"
                            className="voip-corner-reject"
                            style={{ padding: '0.4rem 0.55rem', fontSize: '0.73rem' }}
                            onClick={() => handleReject(c.callId)}
                          >
                            Desviar
                          </button>
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ padding: '0.4rem 0.5rem', fontSize: '0.7rem', whiteSpace: 'nowrap' }}
                            onClick={() => handleMuteCaller(c)}
                            title="Bloquear temporariamente este ramal por 5 minutos se estiver em loop"
                          >
                            Silenciar 5m
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Em Espera Manual (Hold) */}
            {heldCalls.length > 0 && (
              <div className="voip-panel">
                <div className="voip-panel-head">
                  <span className="voip-panel-title"><Pause size={14} color="#60a5fa" /> Em Espera (Hold)</span>
                  <span className="voip-pill">{heldCalls.length}</span>
                </div>
                <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
                  {heldCalls.map((c) => (
                    <div
                      key={c.callId}
                      style={{
                        display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: '0.5rem',
                        padding: '0.55rem 0.65rem', borderRadius: 10, background: '#0b0f17', border: '1px solid rgba(59,130,246,0.3)',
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
                      <div style={{ display: 'flex', gap: '0.35rem', flexShrink: 0, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
                        {activeCall && activeCall.state === 'active' && activeCall.accountId === c.accountId && (
                          <button
                            type="button"
                            className="primary-btn"
                            style={{ padding: '0.3rem 0.55rem', fontSize: '0.7rem', background: 'linear-gradient(135deg,#10b981,#059669)', color: '#fff' }}
                            title="Concluir transferência assistida ligando as duas chamadas"
                            onClick={() => handleCompleteAttendedTransfer(c.callId, activeCall.callId)}
                          >
                            <ArrowRightLeft size={11} /> Concluir Transf.
                          </button>
                        )}
                        <button
                          type="button"
                          className="primary-btn"
                          style={{ padding: '0.3rem 0.6rem', fontSize: '0.72rem', flexShrink: 0 }}
                          onClick={() => handleResume(c.callId)}
                        >
                          <Play size={11} /> Retomar
                        </button>
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}

            {/* Diretório Rápido */}
            <div className="voip-panel">
              <div className="voip-panel-head">
                <span className="voip-panel-title"><Phone size={13} /> Diretório Rápido</span>
                <span style={{ fontSize: '0.69rem', color: 'var(--muted)' }}>
                  {activeCall ? 'clique: preenche transf.' : 'clique: preenche discador'}
                </span>
              </div>
              {quickDirectory.length === 0 ? (
                <div style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Configure em IA &amp; Diretório.</div>
              ) : (
                <div className="voip-dir-grid">
                  {quickDirectory.map((item, idx) => (
                    <button
                      key={`${item.ext}-${idx}`}
                      type="button"
                      className="voip-dir-btn"
                      onClick={() => handleQuickDirClick(item)}
                      title={activeCall ? `Preencher transferência para ${item.name} (${item.ext})` : `Preencher ${item.name} (${item.ext}) no discador`}
                    >
                      <strong style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', width: '100%' }}>
                        {item.name}
                      </strong>
                      <span className="voip-dir-ext">{item.ext}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>
          </div>

          {/* Coluna 2: Stage de Atendimento Ativo */}
          <div className={`voip-panel ${activeCall ? 'voip-stage-active' : ''}`}>
            {!activeCall ? (
              <div style={{ textAlign: 'center', padding: '3.2rem 1.25rem', color: 'var(--muted)', display: 'flex', flexDirection: 'column', alignItems: 'center', gap: '0.65rem' }}>
                <div style={{
                  width: 60, height: 60, borderRadius: 18,
                  background: 'rgba(163, 230, 53, 0.08)', border: '1px solid rgba(163, 230, 53, 0.2)',
                  color: 'var(--primary)', display: 'flex', alignItems: 'center', justifyContent: 'center',
                }}>
                  <Headphones size={28} />
                </div>
                <div style={{ fontSize: '1rem', fontWeight: 700, color: 'var(--text)' }}>Posto Livre — Pronto para Atender</div>
                <div style={{ fontSize: '0.8rem', maxWidth: 380, lineHeight: 1.5 }}>
                  Quando uma chamada chegar, ela sobe no canto direito e na fila ao lado. Se a <strong>IA</strong> estiver ligada, ela segura novas chamadas automaticamente enquanto você atende.
                </div>
              </div>
            ) : (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                    <span className={`voip-pill ${activeCall.state === 'dialing' ? 'voip-pill-warn' : 'voip-pill-ok'}`}>
                      <span className="voip-dot voip-dot-live" />
                      {activeCall.state === 'dialing' ? 'CHAMANDO...' : 'EM ATENDIMENTO'}
                    </span>
                    <span className="voip-pill" style={{ fontFamily: 'monospace' }}>{activeCall.accountLabel}</span>
                    {activeCall.handledByAi && (
                      <span className="voip-ai-badge">🤖 Assumida da IA</span>
                    )}
                    {activeCall.state === 'active' && (() => {
                      const rtp = getRtpInfo(activeCall.rtpJitterMs, activeCall.rtpLossPct);
                      return (
                        <span className={`voip-pill ${rtp.pill}`} style={{ fontFamily: 'monospace', fontSize: '0.68rem' }}>
                          <Wifi size={11} /> {rtp.label} • {activeCall.rtpJitterMs || 0}ms • {Number(activeCall.rtpLossPct || 0).toFixed(1)}%
                        </span>
                      );
                    })()}
                  </div>

                  <button
                    type="button"
                    className="primary-btn"
                    style={{ background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff', padding: '0.42rem 0.85rem', fontSize: '0.76rem', borderRadius: 10 }}
                    onClick={() => handleHangup(activeCall.callId)}
                  >
                    <PhoneOff size={14} /> Encerrar (F4)
                  </button>
                </div>

                {/* Resumo da IA preservado após assumir a chamada */}
                {(activeCall.aiSummary || (Array.isArray(activeCall.aiChat) && activeCall.aiChat.length > 0)) && (
                  <div className="voip-ai-summary-bar">
                    <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', gap: 6, flexWrap: 'wrap' }}>
                      <span className="voip-ai-badge">🤖 Resumo da IA</span>
                      {activeCall.aiSummary && (
                        <div className="voip-ai-chips">
                          {activeCall.aiSummary.intent && <span className="voip-ai-chip is-intent">{activeCall.aiSummary.intent}</span>}
                          {activeCall.aiSummary.bloco && <span className="voip-ai-chip">Bloco {activeCall.aiSummary.bloco}</span>}
                          {activeCall.aiSummary.apto && <span className="voip-ai-chip">Apto {activeCall.aiSummary.apto}</span>}
                          {activeCall.aiSummary.visitorName && <span className="voip-ai-chip">{activeCall.aiSummary.visitorName}</span>}
                        </div>
                      )}
                    </div>
                    {activeCall.aiSummary?.transcript && (
                      <div style={{ fontSize: '0.75rem', color: 'var(--text)', lineHeight: 1.4 }}>
                        <strong>Visitante:</strong> “{activeCall.aiSummary.transcript}”
                      </div>
                    )}
                  </div>
                )}

                {/* Split View RTSP adaptativo */}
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
                          src={`/api/rtsp/stream/${activeCall.deviceId}?format=mjpeg&token=${encodeURIComponent(token)}`}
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
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.6rem', minWidth: 0, justifyContent: 'space-between' }}>
                      {/* Hero de Voz + Equalizer */}
                      <div className="voip-voice-hero" style={isPortraitSplit ? { padding: '0.7rem 0.85rem' } : undefined}>
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', minWidth: 0 }}>
                          {!isPortraitSplit && (
                            <div className="voip-avatar-ring">
                              <Phone size={22} />
                            </div>
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ fontSize: '0.98rem', fontWeight: 800, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                              {activeCall.condoName}
                            </div>
                            <div style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: 2 }}>
                              {activeCall.deviceName} • Ramal <strong style={{ color: 'var(--text)', fontFamily: 'monospace' }}>{activeCall.callerId}</strong>
                            </div>
                            <div style={{ display: 'flex', alignItems: 'center', gap: 6, marginTop: 5, flexWrap: 'wrap' }}>
                              <span className="voip-pill" style={{ fontSize: '0.66rem', padding: '1px 7px' }}>{activeCall.partner || 'Próprio'}</span>
                              <span style={{ fontSize: '0.68rem', color: activeCall.muted ? '#fbbf24' : '#34d399', fontWeight: 600 }}>
                                {activeCall.muted ? 'Microfone Mutado' : 'Áudio G.711 Ativo'}
                              </span>
                            </div>
                          </div>
                        </div>

                        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end', gap: 5, flexShrink: 0 }}>
                          <div className="voip-timer-big" style={isPortraitSplit ? { fontSize: '1.4rem' } : undefined}>
                            {fmtDuration((nowMs - (activeCall.answerStartMs || nowMs)) / 1000)}
                          </div>
                          <div className={`voip-eq ${activeCall.muted || activeCall.state !== 'active' ? 'muted' : ''}`}>
                            <span /><span /><span /><span /><span />
                          </div>
                        </div>
                      </div>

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
                            <button type="button" className="secondary-btn" style={{ fontSize: '0.72rem', padding: '0.22rem 0.6rem' }} onClick={() => setHideVideo(false)}>
                              Mostrar Câmera
                            </button>
                          )}
                        </div>
                      )}

                      {activeCall.dtmfHistory && (
                        <div style={{ fontSize: '0.73rem', color: 'var(--muted)', fontFamily: 'monospace' }}>
                          DTMF enviado: <strong style={{ color: 'var(--primary)' }}>{activeCall.dtmfHistory}</strong>
                        </div>
                      )}

                      {/* Controles de Voz */}
                      <div className="voip-actions-grid">
                        <button type="button" className={`voip-action-btn ${activeCall.muted ? 'is-active' : ''}`} onClick={handleToggleMute}>
                          {activeCall.muted ? <MicOff size={15} /> : <Mic size={15} />}
                          <span>{activeCall.muted ? 'Mutado (M)' : 'Mudo (M)'}</span>
                        </button>
                        <button type="button" className="voip-action-btn" onClick={() => handleHold(activeCall.callId)} disabled={activeCall.state !== 'active'}>
                          <Pause size={15} />
                          <span>Espera (E)</span>
                        </button>
                        <button type="button" className={`voip-action-btn ${showTransferBox ? 'is-active' : ''}`} onClick={() => setShowTransferBox((v) => !v)}>
                          <ArrowRightLeft size={15} />
                          <span>Transferir</span>
                        </button>
                      </div>

                      {showTransferBox && (
                        <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                          <input
                            type="text"
                            className="voip-input"
                            style={{ flex: 1, minWidth: 140 }}
                            placeholder="Ramal destino (ex: 1002)"
                            value={transferInput}
                            onChange={(e) => setTransferInput(e.target.value)}
                            onKeyDown={(e) => e.key === 'Enter' && handleTransfer()}
                          />
                          <button
                            type="button"
                            className="secondary-btn"
                            style={{ padding: '0.45rem 0.7rem', fontSize: '0.76rem', flexShrink: 0 }}
                            title="Liga para o destino antes de transferir (mantém a chamada atual em espera)"
                            onClick={handleConsultTransfer}
                          >
                            Consultar
                          </button>
                          <button type="button" className="primary-btn" style={{ padding: '0.45rem 0.85rem', fontSize: '0.76rem', flexShrink: 0 }} onClick={() => handleTransfer()}>
                            Transferir
                          </button>
                        </div>
                      )}

                      {/* Procedimentos & Contatos Rápidos do Condomínio */}
                      <div className="voip-proc-box">
                        <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', color: 'var(--text)', fontWeight: 700 }}>
                          <span style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                            <ClipboardList size={13} color="#a3e635" /> Procedimentos &amp; Contatos do Condomínio
                          </span>
                        </div>
                        {instructionLines.length > 0 ? (
                          <ul style={{ margin: 0, paddingLeft: '1.1rem', color: 'var(--muted)', display: 'flex', flexDirection: 'column', gap: 2 }}>
                            {instructionLines.map((line, i) => <li key={i}>{line}</li>)}
                          </ul>
                        ) : (
                          <div style={{ color: 'var(--muted)', fontSize: '0.7rem' }}>
                            Nenhum procedimento cadastrado ainda — edite o condomínio para adicionar regras e contatos.
                          </div>
                        )}
                        {Array.isArray(activeCall.voipContacts) && activeCall.voipContacts.length > 0 && (
                          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', paddingTop: 4, borderTop: '1px solid rgba(148,163,184,0.12)' }}>
                            {activeCall.voipContacts.map((ct, idx) => (
                              <button
                                key={idx}
                                type="button"
                                className="voip-contact-chip"
                                onClick={() => {
                                  if (!ct.ext) return;
                                  setTransferInput(ct.ext);
                                  setShowTransferBox(true);
                                }}
                                title={`Preencher ${ct.role ? `${ct.role} ` : ''}${ct.name} (${ct.ext}) para consultar ou transferir`}
                              >
                                <Phone size={11} />
                                {ct.role ? `${ct.role}: ` : ''}{ct.name || ct.ext}{ct.ext ? ` (${ct.ext})` : ''}
                              </button>
                            ))}
                          </div>
                        )}
                      </div>

                      {/* Tabulação 1-Clique */}
                      <div className="voip-proc-box">
                        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                          <strong style={{ color: 'var(--text)' }}>Tabulação 1-Clique</strong>
                          <span style={{ fontSize: '0.69rem', color: 'var(--primary)' }}>
                            {activeCall.disposition ? DISP_LABEL_MAP[activeCall.disposition] : 'Selecione o motivo'}
                          </span>
                        </div>
                        <div className="voip-disp-grid">
                          {DISPOSITIONS.map((d) => (
                            <button
                              key={d.id}
                              type="button"
                              className={`voip-disp-btn ${activeCall.disposition === d.id ? 'is-selected' : ''}`}
                              onClick={() => handleSetDisposition(d.id)}
                            >
                              {d.icon} {d.label}
                            </button>
                          ))}
                        </div>
                      </div>

                      {/* Controles de Volume em Tempo Real */}
                      <div style={{
                        display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '0.6rem',
                        padding: '0.45rem 0.65rem', borderRadius: 10,
                        background: '#0b0f17', border: '1px solid rgba(148,163,184,0.14)',
                        fontSize: '0.72rem',
                      }}>
                        <label style={{ display: 'flex', alignItems: 'center', gap: 6, color: 'var(--muted)' }}>
                          <Volume2 size={13} style={{ flexShrink: 0, color: '#34d399' }} />
                          <input
                            type="range" min={0} max={2} step={0.05}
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
                            type="range" min={0} max={2} step={0.05}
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
                    <div className={isPortraitSplit ? 'voip-active-split' : undefined} style={!isPortraitSplit ? { display: 'flex', flexDirection: 'column', gap: '0.6rem' } : undefined}>
                      {videoElBlock}
                      {controlsBlock}
                    </div>
                  );
                })()}
              </>
            )}
          </div>

          {/* Coluna 3: Teclado 3x4 */}
          <div className="voip-panel">
            <div className="voip-panel-head">
              <span className="voip-panel-title"><Phone size={14} /> {activeCall ? 'Teclado DTMF' : 'Discador'}</span>
              <span className={`voip-pill ${activeCall ? 'voip-pill-ok' : ''}`}>{activeCall ? 'Em ligação' : 'Livre'}</span>
            </div>

            <select className="voip-select" value={effectiveAccId} onChange={(e) => setSelectedAccId(e.target.value)}>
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
                ref={dialInputRef}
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
              <button type="button" className="voip-dial-btn" onClick={() => handleDialOut()}>
                <Phone size={15} /> Ligar
              </button>
            )}
          </div>
        </div>
        </>
      )}

      {/* SUB-ABA 2: IA & DIRETÓRIO RÁPIDO */}
      {subTab === 'ai' && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: '0.9rem', alignItems: 'start' }}>
          <form onSubmit={handleSaveAiConfig} className="voip-panel">
            <div className="voip-panel-head">
              <span className="voip-panel-title"><Bot size={16} color="#c4b5fd" /> Pré-Atendimento Automático com IA</span>
              <span className={`voip-pill ${currentAiDraft.enabled ? 'voip-pill-ok' : ''}`}>
                {currentAiDraft.enabled ? 'ATIVO' : 'DESATIVADO'}
              </span>
            </div>

            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.8rem', cursor: 'pointer' }}>
              <input
                type="checkbox"
                checked={Boolean(currentAiDraft.enabled)}
                onChange={(e) => setAiDraft({ ...currentAiDraft, enabled: e.target.checked })}
              />
              <span>Ativar pré-atendimento automático com IA (segura a chamada em espera com aviso falado)</span>
            </label>

            <div className="form-grid-2">
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Quando a IA deve atender?</label>
                <select
                  className="voip-select"
                  value={currentAiDraft.mode}
                  onChange={(e) => setAiDraft({ ...currentAiDraft, mode: e.target.value })}
                >
                  <option value="always_delay">Sempre após X segundos tocando (Recomendado)</option>
                  <option value="busy_delay">Quando operador ocupado (após X seg)</option>
                  <option value="busy_instant">Imediatamente quando ocupado</option>
                </select>
                {(currentAiDraft.mode === 'busy_delay' || currentAiDraft.mode === 'busy_instant') && (
                  <div style={{ fontSize: '0.69rem', color: '#fde68a', marginTop: 4, lineHeight: 1.35 }}>
                    Neste modo a IA só atende se você já estiver em outra ligação. Para atender após 8s mesmo livre, use <strong>Sempre após X segundos tocando</strong>.
                  </div>
                )}
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label>Origem do Áudio</label>
                <select
                  className="voip-select"
                  value={currentAiDraft.audioSource === 'custom_wav' ? 'custom_wav' : 'neural'}
                  onChange={(e) => setAiDraft({ ...currentAiDraft, audioSource: e.target.value })}
                >
                  <option value="neural">Voz Neural Natural PT-BR (Grátis)</option>
                  <option value="custom_wav">Áudio .WAV personalizado</option>
                </select>
              </div>
              {currentAiDraft.audioSource !== 'custom_wav' && (
                <div className="form-group" style={{ marginBottom: 0, gridColumn: '1 / -1' }}>
                  <label>Voz Neural PT-BR</label>
                  <select
                    className="voip-select"
                    value={currentAiDraft.voiceId || 'pt-BR-FranciscaNeural'}
                    onChange={(e) => setAiDraft({ ...currentAiDraft, voiceId: e.target.value })}
                  >
                    <option value="pt-BR-FranciscaNeural">Francisca (Feminina, natural PT-BR)</option>
                    <option value="pt-BR-AntonioNeural">Antônio (Masculina, natural PT-BR)</option>
                    <option value="pt-BR-ThalitaMultilingualNeural">Thalita (Feminina jovem, PT-BR)</option>
                  </select>
                </div>
              )}
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Atraso antes da IA atender</span>
                  <strong style={{ fontFamily: 'monospace' }}>{currentAiDraft.delaySec}s</strong>
                </label>
                <input
                  type="range" min={2} max={30} step={1}
                  value={currentAiDraft.delaySec}
                  onChange={(e) => setAiDraft({ ...currentAiDraft, delaySec: Number(e.target.value) })}
                  style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                />
              </div>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label style={{ display: 'flex', justifyContent: 'space-between' }}>
                  <span>Repetir aviso a cada</span>
                  <strong style={{ fontFamily: 'monospace' }}>{currentAiDraft.repeatSec}s</strong>
                </label>
                <input
                  type="range" min={10} max={60} step={5}
                  value={currentAiDraft.repeatSec}
                  onChange={(e) => setAiDraft({ ...currentAiDraft, repeatSec: Number(e.target.value) })}
                  style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                />
              </div>
            </div>

            {/* Bloco: Condomínios atendidos pela IA */}
            {(() => {
              const selectedIds = Array.isArray(currentAiDraft.allowedCondoIds) ? currentAiDraft.allowedCondoIds.map(Number) : [];
              const q = aiCondoSearch.trim().toLowerCase();
              const filteredCondos = availableCondos.filter((c) => {
                if (!q) return true;
                return String(c.name || '').toLowerCase().includes(q) || String(c.partner || '').toLowerCase().includes(q);
              });
              const scope = currentAiDraft.scope === 'all' ? 'all' : 'selected';
              return (
                <div className="voip-ai-condo-box">
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                    <strong style={{ fontSize: '0.78rem', color: 'var(--text)' }}>Condomínios atendidos pela IA</strong>
                    <span className={`voip-pill ${scope === 'all' || selectedIds.length === 0 ? 'voip-pill-warn' : 'voip-pill-ok'}`}>
                      {scope === 'all' ? 'Todos' : `${selectedIds.length} selecionado(s)`}
                    </span>
                  </div>
                  <div className="voip-ai-scope-grid">
                    <button
                      type="button"
                      className={`voip-ai-scope-btn ${scope === 'selected' ? 'is-active' : ''}`}
                      onClick={() => setAiDraft({ ...currentAiDraft, scope: 'selected' })}
                    >
                      Apenas selecionados<br />
                      <span style={{ fontSize: '0.68rem', fontWeight: 400, opacity: 0.85 }}>Recomendado (piloto)</span>
                    </button>
                    <button
                      type="button"
                      className={`voip-ai-scope-btn ${scope === 'all' ? 'is-warn' : ''}`}
                      onClick={() => setAiDraft({ ...currentAiDraft, scope: 'all' })}
                    >
                      Todos os condomínios<br />
                      <span style={{ fontSize: '0.68rem', fontWeight: 400, opacity: 0.85 }}>Modo global</span>
                    </button>
                  </div>
                  {scope === 'selected' ? (
                    <>
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <input
                          type="text"
                          className="voip-input"
                          placeholder="Buscar condomínio ou parceiro..."
                          value={aiCondoSearch}
                          onChange={(e) => setAiCondoSearch(e.target.value)}
                          style={{ flex: 1, fontSize: '0.74rem', padding: '0.35rem 0.55rem' }}
                        />
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ fontSize: '0.72rem', padding: '0.32rem 0.55rem' }}
                          onClick={() => setAiDraft({ ...currentAiDraft, allowedCondoIds: [] })}
                        >
                          Limpar
                        </button>
                      </div>
                      {selectedIds.length === 0 && (
                        <div className="voip-ai-warn-box">
                          <strong>Nenhum condomínio selecionado</strong> — a IA não atenderá nenhuma chamada automaticamente até você marcar pelo menos 1.
                        </div>
                      )}
                      <div className="voip-ai-condo-list">
                        {filteredCondos.length === 0 ? (
                          <div style={{ padding: '0.6rem', fontSize: '0.72rem', color: 'var(--muted)', textAlign: 'center' }}>
                            Nenhum condomínio encontrado.
                          </div>
                        ) : filteredCondos.map((c) => {
                          const cid = Number(c.id);
                          const isChecked = selectedIds.includes(cid);
                          return (
                            <label key={cid} className="voip-ai-condo-item">
                              <span style={{ display: 'flex', alignItems: 'center', gap: 8, minWidth: 0 }}>
                                <input
                                  type="checkbox"
                                  checked={isChecked}
                                  onChange={(e) => {
                                    const nextIds = e.target.checked
                                      ? Array.from(new Set([...selectedIds, cid]))
                                      : selectedIds.filter((id) => id !== cid);
                                    setAiDraft({ ...currentAiDraft, scope: 'selected', allowedCondoIds: nextIds });
                                  }}
                                />
                                <span style={{ minWidth: 0 }}>
                                  <strong style={{ display: 'block', color: 'var(--text)', fontSize: '0.75rem' }}>{c.name}</strong>
                                  {c.partner && <span style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>{c.partner}</span>}
                                </span>
                              </span>
                              <span style={{ fontFamily: 'monospace', fontSize: '0.68rem', color: isChecked ? '#34d399' : 'var(--muted)' }}>
                                {isChecked ? 'IA ON' : 'Manual'}
                              </span>
                            </label>
                          );
                        })}
                      </div>
                    </>
                  ) : (
                    <div className="voip-ai-warn-box">
                      <strong>Modo global ativo</strong> — todos os condomínios cadastrados (e ramais não vinculados) poderão ser atendidos pela IA.
                    </div>
                  )}
                </div>
              );
            })()}

            <div className="form-group" style={{ marginBottom: 0 }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap', marginBottom: 4 }}>
                <label style={{ marginBottom: 0 }}>Frase de saudação da IA (PT-BR — use {'{condominio}'} se quiser)</label>
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ fontSize: '0.68rem', padding: '0.2rem 0.5rem' }}
                  onClick={() => setAiDraft({ ...currentAiDraft, greetingText: DEFAULT_AI_GREETING })}
                >
                  Usar frase p/ conversação
                </button>
              </div>
              <textarea
                rows={3}
                className="voip-input"
                maxLength={600}
                value={currentAiDraft.greetingText}
                onChange={(e) => setAiDraft({ ...currentAiDraft, greetingText: e.target.value })}
              />
              {voipState?.aiVoiceName && (
                <div style={{ fontSize: '0.7rem', color: 'var(--muted)', marginTop: 4 }}>
                  Áudio em cache: <strong>{voipState.aiVoiceName}</strong>
                </div>
              )}
              {voipState?.aiVoiceFallback && currentAiDraft.audioSource !== 'custom_wav' && (
                <div style={{
                  marginTop: 6, padding: '0.5rem 0.7rem', borderRadius: 9,
                  background: 'rgba(239,68,68,0.12)', border: '1px solid rgba(239,68,68,0.4)',
                  fontSize: '0.72rem', color: '#fecaca', lineHeight: 1.4,
                }}>
                  <strong>Voz PT-BR indisponível neste momento</strong> — usando tom de espera (chime). Verifique a internet para Voz Neural ou envie um arquivo <strong>.WAV</strong> pronto abaixo.
                </div>
              )}
            </div>

            {/* Bloco: IA Conversacional (Escuta + Chat via Groq Grátis) */}
            <div className="voip-ai-condo-box">
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                <strong style={{ fontSize: '0.78rem', color: 'var(--text)' }}>IA Conversacional (Escuta + Chat)</strong>
                <span className={`voip-pill ${aiConfig.hasGroqApiKey ? 'voip-pill-ok' : ''}`}>
                  {aiConfig.hasGroqApiKey ? `Groq: ${aiConfig.groqApiKeyMask}` : 'Sem chave Groq'}
                </span>
              </div>
              <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: '0.76rem', cursor: 'pointer' }}>
                <input
                  type="checkbox"
                  checked={Boolean(currentAiDraft.conversationalEnabled)}
                  onChange={(e) => setAiDraft({ ...currentAiDraft, conversationalEnabled: e.target.checked })}
                />
                <span>Ativar IA Conversacional (ouve o visitante após a saudação e mostra o resumo no Chat)</span>
              </label>
              <div className="form-group" style={{ marginBottom: 0 }}>
                <label style={{ fontSize: '0.72rem' }}>
                  Chave API Groq gratuita (console.groq.com)
                </label>
                <div style={{ display: 'flex', gap: '0.4rem', flexWrap: 'wrap' }}>
                  <input
                    type="password"
                    className="voip-input"
                    placeholder={aiConfig.hasGroqApiKey ? 'Deixe em branco para manter a chave salva' : 'gsk_...'}
                    value={aiGroqKeyInput}
                    onChange={(e) => setAiGroqKeyInput(e.target.value)}
                    style={{ flex: 1, minWidth: 160, fontSize: '0.74rem', padding: '0.35rem 0.55rem' }}
                  />
                  <button
                    type="button"
                    className="secondary-btn"
                    disabled={testingGroq}
                    style={{ fontSize: '0.72rem', padding: '0.32rem 0.6rem' }}
                    onClick={handleTestGroqKey}
                  >
                    {testingGroq ? 'Testando...' : 'Testar Groq'}
                  </button>
                  {aiConfig.hasGroqApiKey && (
                    <button
                      type="button"
                      className="secondary-btn"
                      style={{ fontSize: '0.72rem', padding: '0.32rem 0.55rem', color: '#fca5a5' }}
                      onClick={handleClearGroqKey}
                    >
                      Remover
                    </button>
                  )}
                </div>
                {groqTestResult && (
                  <div style={{ fontSize: '0.7rem', marginTop: 4, color: groqTestResult.ok ? '#34d399' : '#fca5a5' }}>
                    {groqTestResult.ok
                      ? `OK! Whisper: ${groqTestResult.hasWhisper ? '✓' : '—'} • Llama: ${groqTestResult.hasLlama ? '✓' : '—'}`
                      : `Erro: ${groqTestResult.error}`}
                  </div>
                )}
              </div>
              {currentAiDraft.conversationalEnabled && (
                <>
                  <div className="form-grid-2">
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem' }}>
                        <span>Tempo máx. escuta</span>
                        <strong style={{ fontFamily: 'monospace' }}>{currentAiDraft.listenMaxSec || 12}s</strong>
                      </label>
                      <input
                        type="range" min={6} max={20} step={1}
                        value={currentAiDraft.listenMaxSec || 12}
                        onChange={(e) => setAiDraft({ ...currentAiDraft, listenMaxSec: Number(e.target.value) })}
                        style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.72rem' }}>
                        <span>Silêncio p/ encerrar fala</span>
                        <strong style={{ fontFamily: 'monospace' }}>{((currentAiDraft.silenceTimeoutMs || 1800) / 1000).toFixed(1)}s</strong>
                      </label>
                      <input
                        type="range" min={1000} max={4000} step={200}
                        value={currentAiDraft.silenceTimeoutMs || 1800}
                        onChange={(e) => setAiDraft({ ...currentAiDraft, silenceTimeoutMs: Number(e.target.value) })}
                        style={{ width: '100%', accentColor: 'var(--primary)', cursor: 'pointer' }}
                      />
                    </div>
                  </div>
                  <div className="form-group" style={{ marginBottom: 0 }}>
                    <label style={{ fontSize: '0.72rem' }}>Frase de confirmação (fallback se o LLM não gerar)</label>
                    <input
                      type="text"
                      className="voip-input"
                      maxLength={300}
                      value={currentAiDraft.ackText || DEFAULT_AI_ACK}
                      onChange={(e) => setAiDraft({ ...currentAiDraft, ackText: e.target.value })}
                    />
                  </div>
                </>
              )}
            </div>

            {(aiDraft || aiGroqKeyInput.trim()) && (
              <div className="voip-unsaved-badge">
                ● Alterações não salvas — clique em Salvar para aplicar
              </div>
            )}

            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
              <button type="submit" className="primary-btn" disabled={savingAi} style={{ fontSize: '0.78rem' }}>
                {savingAi ? 'Gerando áudio...' : 'Salvar e Gerar Áudio'}
              </button>
              <button type="button" className="secondary-btn" disabled={previewingAi} style={{ fontSize: '0.78rem' }} onClick={handlePreviewAiVoice}>
                <Volume2 size={14} /> {previewingAi ? 'Reproduzindo...' : 'Ouvir prévia real'}
              </button>
              {role === 'admin' && (
                <label className="secondary-btn" style={{ fontSize: '0.76rem', cursor: 'pointer', display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  <Upload size={13} /> Enviar .WAV
                  <input type="file" accept=".wav,audio/wav" onChange={handleUploadAiWav} style={{ display: 'none' }} />
                </label>
              )}
            </div>

            <div style={{
              marginTop: 4, padding: '0.6rem 0.75rem', borderRadius: 10,
              background: 'rgba(245,158,11,0.1)', border: '1px solid rgba(245,158,11,0.35)',
              fontSize: '0.73rem', color: '#fde68a', lineHeight: 1.45,
            }}>
              <strong>Dica PxTalk (grupo de toque):</strong> quando os 4 PCs tocam juntos, o primeiro posto que a IA atender segura a chamada nele. Use atraso de <strong>5s a 8s</strong> para dar chance a um operador livre atender antes.
            </div>
          </form>

          {/* Editor de Diretório Rápido */}
          <div className="voip-panel">
            <div className="voip-panel-head">
              <span className="voip-panel-title"><Phone size={15} /> Diretório Rápido</span>
              {role === 'admin' && (
                <button
                  type="button"
                  className="secondary-btn"
                  style={{ fontSize: '0.72rem', padding: '0.26rem 0.6rem' }}
                  onClick={() => setDirDraft([...currentDirDraft, { name: '', ext: '' }])}
                  disabled={currentDirDraft.length >= 12}
                >
                  <Plus size={12} /> Adicionar
                </button>
              )}
            </div>
            <div style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
              Aparece fixo no Console e no Modo Compacto: clique para preencher o ramal no discador (ou na transferência) e confirme em Ligar / Transferir.
            </div>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '0.45rem' }}>
              {currentDirDraft.map((item, idx) => (
                <div key={idx} style={{ display: 'grid', gridTemplateColumns: '1fr 120px auto', gap: '0.4rem', alignItems: 'center' }}>
                  <input
                    type="text"
                    className="voip-input"
                    disabled={role !== 'admin'}
                    placeholder="Nome (ex: Posto 2)"
                    value={item.name}
                    onChange={(e) => {
                      const next = currentDirDraft.map((d, i) => (i === idx ? { ...d, name: e.target.value } : d));
                      setDirDraft(next);
                    }}
                  />
                  <input
                    type="text"
                    className="voip-input"
                    disabled={role !== 'admin'}
                    placeholder="Ramal"
                    style={{ fontFamily: 'monospace' }}
                    value={item.ext}
                    onChange={(e) => {
                      const next = currentDirDraft.map((d, i) => (i === idx ? { ...d, ext: e.target.value } : d));
                      setDirDraft(next);
                    }}
                  />
                  {role === 'admin' && (
                    <button
                      type="button"
                      className="icon-btn icon-btn-sm danger"
                      onClick={() => setDirDraft(currentDirDraft.filter((_, i) => i !== idx))}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              ))}
            </div>

            {role === 'admin' && (
              <button type="button" className="primary-btn" disabled={savingDir} style={{ justifyContent: 'center', marginTop: 4 }} onClick={handleSaveDirectory}>
                {savingDir ? 'Salvando...' : 'Salvar Diretório Rápido'}
              </button>
            )}
          </div>
        </div>
      )}

      {/* SUB-ABA 3: CONTAS SIP & ÁUDIO */}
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
                          title="Alternar entre UDP e TCP"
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
                    <input className="voip-input" required placeholder="Ex: 35.215.254.207" value={accServer} onChange={(e) => setAccServer(e.target.value)} />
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
                    type="range" min={0} max={2} step={0.05}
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
                    type="range" min={0} max={2} step={0.05}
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

      {/* SUB-ABA 4: HISTÓRICO, CALLBACK & BI */}
      {subTab === 'history' && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
          <div className="voip-kpis-5">
            {[
              { lbl: 'Total', val: metrics.total || 0 },
              { lbl: 'SLA ≤ 15s', val: `${metrics.slaPct ?? 100}%`, color: '#34d399' },
              { lbl: 'Retidas pela IA', val: metrics.viaAiCount || 0, color: '#c4b5fd' },
              { lbl: 'Perdidas', val: metrics.missed || 0, color: '#f87171' },
              { lbl: 'TME / TMA', val: `${metrics.avgWaitSec || 0}s / ${fmtDuration(metrics.avgDurationSec || 0)}` },
            ].map((k) => (
              <div key={k.lbl} className="voip-kpi-card">
                <div>
                  <div className="voip-kpi-label">{k.lbl}</div>
                  <div className="voip-kpi-val" style={{ fontSize: k.lbl === 'TME / TMA' ? '0.96rem' : undefined, color: k.color }}>{k.val}</div>
                </div>
              </div>
            ))}
          </div>

          <div className="voip-history-grid">
            {/* Resumo por Tabulação + Exportar PDF */}
            <div className="voip-panel">
              <div className="voip-panel-head">
                <span className="voip-panel-title">Resumo por Tabulação (BI)</span>
                <select
                  className="voip-select"
                  style={{ width: 'auto', padding: '0.26rem 0.55rem', fontSize: '0.73rem' }}
                  value={histDays}
                  onChange={(e) => {
                    const d = Number(e.target.value);
                    setHistDays(d);
                    loadHistory(d, histCondo);
                  }}
                >
                  <option value={1}>Hoje (24h)</option>
                  <option value={7}>7 dias</option>
                  <option value={30}>30 dias</option>
                </select>
              </div>
              <select
                className="voip-select"
                style={{ fontSize: '0.74rem', padding: '0.32rem 0.55rem' }}
                value={histCondo}
                onChange={(e) => {
                  const val = e.target.value;
                  setHistCondo(val);
                  loadHistory(histDays, val);
                }}
              >
                <option value="">Todos os condomínios</option>
                {(historyData.condos || []).map((cn) => (
                  <option key={cn} value={cn}>{cn}</option>
                ))}
              </select>
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                {DISPOSITIONS.map((d) => {
                  const cnt = Number(metrics.dispositions?.[d.id] || 0);
                  const pct = Math.round((cnt / totalAnsweredBi) * 100);
                  return (
                    <div key={d.id} style={{ display: 'flex', flexDirection: 'column', gap: 3 }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', fontSize: '0.74rem' }}>
                        <span>{d.icon} {d.label}</span>
                        <strong style={{ fontFamily: 'monospace' }}>{cnt} ({pct}%)</strong>
                      </div>
                      <div className="voip-bi-bar-track">
                        <div className="voip-bi-bar-fill" style={{ width: `${pct}%`, background: d.color }} />
                      </div>
                    </div>
                  );
                })}
              </div>
              <button type="button" className="primary-btn" disabled={exportingPdf} style={{ justifyContent: 'center', marginTop: 6 }} onClick={handleExportPdf}>
                <FileText size={14} /> {exportingPdf ? 'Gerando PDF...' : histCondo ? `Exportar PDF (${histCondo})` : 'Exportar PDF Síndico'}
              </button>
              <div style={{ fontSize: '0.7rem', color: 'var(--muted)' }}>
                Gravações de áudio ficam armazenadas diretamente na nuvem PxTalk.
              </div>
            </div>

            {/* Tabela de Histórico + Callback + Exclusão Admin */}
            <div className="voip-panel" style={{ overflowX: 'auto' }}>
              <div className="voip-panel-head" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
                <span className="voip-panel-title">Histórico &amp; Retorno Rápido</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.45rem', alignItems: 'center' }}>
                  <input
                    type="text"
                    className="voip-input"
                    style={{ width: 170, padding: '0.28rem 0.55rem', fontSize: '0.73rem' }}
                    placeholder="Buscar ramal, local ou obs..."
                    value={histSearch}
                    onChange={(e) => setHistSearch(e.target.value)}
                  />
                  <div className="filter-chips" style={{ margin: 0 }}>
                    {[
                      { id: 'all', label: 'Todas' },
                      { id: 'via_ai', label: `🤖 Só IA${metrics.viaAiCount ? ` (${metrics.viaAiCount})` : ''}` },
                      { id: 'missed', label: 'Perdidas' },
                      { id: 'sla_miss', label: 'SLA > 15s' },
                    ].map((f) => (
                      <button key={f.id} type="button" className={`filter-chip ${histFilter === f.id ? 'active' : ''}`} onClick={() => setHistFilter(f.id)}>
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>
              </div>

              {role === 'admin' && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.4rem', alignItems: 'center', justifyContent: 'space-between', padding: '0.45rem 0.6rem', borderRadius: 9, background: '#0b0f17', border: '1px solid rgba(148,163,184,0.14)', fontSize: '0.72rem' }}>
                  {clearConfirmScope ? (
                    <>
                      <span style={{ color: '#fecaca', fontWeight: 600 }}>
                        Confirmar limpeza ({clearConfirmScope === 'missed' ? 'só perdidas' : clearConfirmScope === 'older30' ? 'anteriores a 30d' : 'TODO o histórico'}{histCondo ? ` de ${histCondo}` : ''})?
                      </span>
                      <div style={{ display: 'flex', gap: '0.4rem' }}>
                        <button
                          type="button"
                          className="primary-btn"
                          disabled={clearingHist}
                          style={{ padding: '0.24rem 0.65rem', fontSize: '0.71rem', background: 'linear-gradient(135deg,#ef4444,#dc2626)', color: '#fff' }}
                          onClick={() => handleClearHistory(clearConfirmScope)}
                        >
                          {clearingHist ? 'Apagando...' : 'Sim, apagar'}
                        </button>
                        <button
                          type="button"
                          className="secondary-btn"
                          style={{ padding: '0.24rem 0.55rem', fontSize: '0.71rem' }}
                          onClick={() => setClearConfirmScope(null)}
                        >
                          Cancelar
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <span style={{ color: 'var(--muted)' }}>Gerenciar histórico (Admin):</span>
                      <div style={{ display: 'flex', gap: '0.35rem', flexWrap: 'wrap' }}>
                        <button type="button" className="secondary-btn" style={{ padding: '0.22rem 0.55rem', fontSize: '0.7rem' }} onClick={() => setClearConfirmScope('missed')}>
                          <Trash2 size={11} /> Limpar Perdidas
                        </button>
                        <button type="button" className="secondary-btn" style={{ padding: '0.22rem 0.55rem', fontSize: '0.7rem' }} onClick={() => setClearConfirmScope('older30')}>
                          <Trash2 size={11} /> Limpar &gt;30d
                        </button>
                        <button type="button" className="secondary-btn" style={{ padding: '0.22rem 0.55rem', fontSize: '0.7rem', color: '#f87171', borderColor: 'rgba(239,68,68,0.35)' }} onClick={() => setClearConfirmScope('all')}>
                          <Trash2 size={11} /> Limpar Tudo
                        </button>
                      </div>
                    </>
                  )}
                </div>
              )}

              {loadingHist ? (
                <div style={{ color: 'var(--muted)', fontSize: '0.8rem' }}>Carregando histórico...</div>
              ) : filteredLogs.length === 0 ? (
                <div style={{ color: 'var(--muted)', fontSize: '0.8rem', textAlign: 'center', padding: '1.25rem' }}>
                  Nenhum atendimento encontrado para este filtro.
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.77rem' }}>
                  <thead>
                    <tr style={{ borderBottom: '1px solid var(--border)', color: 'var(--muted)', textAlign: 'left' }}>
                      <th style={{ padding: '0.45rem' }}>Data/Hora</th>
                      <th style={{ padding: '0.45rem' }}>Local / Ramal</th>
                      <th style={{ padding: '0.45rem' }}>Espera</th>
                      <th style={{ padding: '0.45rem' }}>Dur.</th>
                      <th style={{ padding: '0.45rem' }}>RTP</th>
                      <th style={{ padding: '0.45rem' }}>Motivo</th>
                      <th style={{ padding: '0.45rem' }}>Status</th>
                      <th style={{ padding: '0.45rem' }}>Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredLogs.map((l) => {
                      const isMissed = l.status !== 'answered' && l.status !== 'transferred';
                      const waitSec = Number(l.wait_seconds) || 0;
                      return (
                        <tr key={l.id} style={{ borderBottom: '1px solid rgba(148,163,184,0.12)' }}>
                          <td style={{ padding: '0.45rem', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                            {l.ended_at ? new Date(l.ended_at).toLocaleString('pt-BR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit' }) : '--'}
                          </td>
                          <td style={{ padding: '0.45rem' }}>
                            <div><strong>{l.condo_name}</strong> ({l.caller_id})</div>
                            <div style={{ fontSize: '0.68rem', color: 'var(--muted)' }}>
                              {l.account_label}{l.note ? ` • ${l.note}` : ''}
                            </div>
                          </td>
                          <td style={{ padding: '0.45rem', fontFamily: 'monospace', color: waitSec > 15 ? '#fbbf24' : '#34d399', whiteSpace: 'nowrap' }}>
                            {waitSec}s
                          </td>
                          <td style={{ padding: '0.45rem', fontFamily: 'monospace', whiteSpace: 'nowrap' }}>
                            {fmtDuration(l.duration_seconds)}
                          </td>
                          <td style={{ padding: '0.45rem', fontFamily: 'monospace', fontSize: '0.7rem', color: 'var(--muted)', whiteSpace: 'nowrap' }}>
                            {Number(l.duration_seconds) > 0 ? `${l.rtp_jitter_ms || 0}ms / ${Number(l.rtp_loss_pct || 0).toFixed(1)}%` : '—'}
                          </td>
                          <td style={{ padding: '0.45rem', whiteSpace: 'nowrap' }}>
                            {l.via_ai && <span className="voip-ai-badge" style={{ marginRight: 4 }}>IA</span>}
                            {l.disposition ? (DISP_LABEL_MAP[l.disposition] || l.disposition) : '—'}
                          </td>
                          <td style={{ padding: '0.45rem' }}>
                            <span className={`voip-pill ${isMissed ? 'voip-pill-err' : 'voip-pill-ok'}`}>
                              {l.status === 'answered' ? 'Atendida' : l.status === 'transferred' ? 'Transf.' : l.status === 'rejected' ? 'Desviada' : 'Perdida'}
                            </span>
                          </td>
                          <td style={{ padding: '0.45rem', whiteSpace: 'nowrap' }}>
                            <div style={{ display: 'inline-flex', gap: '0.3rem', alignItems: 'center' }}>
                              {isMissed && l.caller_id && (
                                <button
                                  type="button"
                                  className="secondary-btn"
                                  style={{ fontSize: '0.7rem', padding: '0.24rem 0.55rem', whiteSpace: 'nowrap' }}
                                  onClick={() => {
                                    setSubTab('live');
                                    handleDialOut(l.caller_id, l.account_id ? String(l.account_id) : '');
                                  }}
                                >
                                  <Phone size={11} /> Retornar
                                </button>
                              )}
                              {role === 'admin' && (
                                <button
                                  type="button"
                                  className="icon-btn icon-btn-sm danger"
                                  title="Excluir este registro"
                                  onClick={() => handleDeleteHistoryItem(l.id)}
                                >
                                  <Trash2 size={12} />
                                </button>
                              )}
                              {!isMissed && role !== 'admin' && '—'}
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              )}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
