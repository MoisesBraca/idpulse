import { useState, useEffect, useRef, useCallback } from 'react';

function downsampleTo8kPcm16(float32, inputSampleRate) {
  const ratio = inputSampleRate / 8000;
  const outLen = Math.max(1, Math.floor(float32.length / ratio));
  const out = new Int16Array(outLen);
  for (let i = 0; i < outLen; i++) {
    const start = Math.floor(i * ratio);
    const end = Math.min(float32.length, Math.floor((i + 1) * ratio));
    let sum = 0;
    let count = 0;
    for (let j = start; j < end; j++) {
      sum += float32[j];
      count++;
    }
    const sample = count > 0 ? sum / count : 0;
    const clamped = Math.max(-1, Math.min(1, sample));
    out[i] = clamped < 0 ? clamped * 0x8000 : clamped * 0x7fff;
  }
  return out;
}

export default function useVoipAudio({ enabled, token, isStandalone = false }) {
  const [voipState, setVoipState] = useState({
    operatorStatus: 'available',
    activeCallId: null,
    accounts: [],
    calls: [],
  });
  const [wsConnected, setWsConnected] = useState(false);
  const [standaloneActiveElsewhere, setStandaloneActiveElsewhere] = useState(false);
  const [audioDevices, setAudioDevices] = useState({ inputs: [], outputs: [] });
  const [micId, setMicId] = useState(() => localStorage.getItem('voip_mic_id') || '');
  const [speakerId, setSpeakerId] = useState(() => localStorage.getItem('voip_speaker_id') || '');
  const [ringerId, setRingerId] = useState(() => localStorage.getItem('voip_ringer_id') || '');
  const [speakerVolume, setSpeakerVolume] = useState(() => {
    const v = Number(localStorage.getItem('voip_speaker_vol'));
    return Number.isFinite(v) && v >= 0 && v <= 2 ? v : 1;
  });
  const [micGain, setMicGain] = useState(() => {
    const v = Number(localStorage.getItem('voip_mic_gain'));
    return Number.isFinite(v) && v >= 0 && v <= 2 ? v : 1;
  });

  const wsRef = useRef(null);
  const playCtxRef = useRef(null);
  const playGainRef = useRef(null);
  const speakerVolRef = useRef(speakerVolume);
  const micGainRef = useRef(micGain);
  const speakerIdRef = useRef(speakerId);
  const audioOwnedHereRef = useRef(true);
  const activeSourcesRef = useRef(new Set());
  const idleCloseTimerRef = useRef(null);
  const nextPlayTimeRef = useRef(0);
  const micCtxRef = useRef(null);
  const micStreamRef = useRef(null);
  const pcmQueueRef = useRef([]);
  const activeCallRef = useRef(null);
  const ringCtxsRef = useRef(new Set());
  const ringTimeoutsRef = useRef(new Set());

  const activeCall = voipState.calls.find((c) => c.callId === voipState.activeCallId) || null;
  const ringingCalls = voipState.calls.filter((c) => c.state === 'ringing');

  // Evita áudio/campainha duplicados quando a janela dedicada da Central VoIP está aberta
  useEffect(() => {
    if (!enabled) return undefined;
    if (isStandalone) {
      const beat = () => localStorage.setItem('idpulse_voip_standalone_ts', String(Date.now()));
      beat();
      const id = setInterval(beat, 2000);
      const onUnload = () => localStorage.removeItem('idpulse_voip_standalone_ts');
      window.addEventListener('beforeunload', onUnload);
      return () => {
        clearInterval(id);
        window.removeEventListener('beforeunload', onUnload);
        localStorage.removeItem('idpulse_voip_standalone_ts');
      };
    }
    const check = () => {
      const ts = Number(localStorage.getItem('idpulse_voip_standalone_ts') || 0);
      setStandaloneActiveElsewhere(Date.now() - ts < 5000);
    };
    check();
    window.addEventListener('storage', check);
    const id = setInterval(check, 2000);
    return () => {
      window.removeEventListener('storage', check);
      clearInterval(id);
    };
  }, [enabled, isStandalone]);

  const audioOwnedHere = isStandalone || !standaloneActiveElsewhere;

  useEffect(() => {
    speakerIdRef.current = speakerId;
  }, [speakerId]);

  useEffect(() => {
    audioOwnedHereRef.current = audioOwnedHere;
    const ws = wsRef.current;
    if (ws && ws.readyState === WebSocket.OPEN) {
      try {
        ws.send(JSON.stringify({ type: 'audio_role', wantAudio: audioOwnedHere }));
      } catch { /* ignora */ }
    }
  }, [audioOwnedHere]);

  const clearQueuedPlayback = useCallback(() => {
    for (const src of activeSourcesRef.current) {
      try {
        src.onended = null;
        src.stop();
        src.disconnect();
      } catch { /* ignora */ }
    }
    activeSourcesRef.current.clear();
    nextPlayTimeRef.current = 0;
  }, []);

  const closePlayContext = useCallback(() => {
    clearQueuedPlayback();
    if (playCtxRef.current) {
      try { playCtxRef.current.close(); } catch { /* ignora */ }
      playCtxRef.current = null;
      playGainRef.current = null;
    }
  }, [clearQueuedPlayback]);

  useEffect(() => {
    const prevId = activeCallRef.current?.callId;
    activeCallRef.current = activeCall;
    if (prevId !== activeCall?.callId) {
      clearQueuedPlayback();
    }
    if (activeCall && activeCall.state === 'active') {
      if (idleCloseTimerRef.current) {
        clearTimeout(idleCloseTimerRef.current);
        idleCloseTimerRef.current = null;
      }
    } else if (!idleCloseTimerRef.current && playCtxRef.current) {
      idleCloseTimerRef.current = setTimeout(() => {
        idleCloseTimerRef.current = null;
        closePlayContext();
      }, 3000);
    }
  }, [activeCall, clearQueuedPlayback, closePlayContext]);

  const refreshAudioDevices = useCallback(async () => {
    if (!navigator.mediaDevices?.enumerateDevices) return;
    try {
      const list = await navigator.mediaDevices.enumerateDevices();
      setAudioDevices({
        inputs: list.filter((d) => d.kind === 'audioinput'),
        outputs: list.filter((d) => d.kind === 'audiooutput'),
      });
    } catch {
      // ignora se sem permissão ainda
    }
  }, []);

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    const syncDevices = () => {
      if (!navigator.mediaDevices?.enumerateDevices) return;
      navigator.mediaDevices.enumerateDevices()
        .then((list) => {
          if (cancelled) return;
          setAudioDevices({
            inputs: list.filter((d) => d.kind === 'audioinput'),
            outputs: list.filter((d) => d.kind === 'audiooutput'),
          });
        })
        .catch(() => {});
    };
    syncDevices();
    navigator.mediaDevices?.addEventListener?.('devicechange', syncDevices);
    return () => {
      cancelled = true;
      navigator.mediaDevices?.removeEventListener?.('devicechange', syncDevices);
    };
  }, [enabled]);

  const updateMicId = useCallback((id) => {
    setMicId(id);
    localStorage.setItem('voip_mic_id', id);
  }, []);

  const updateSpeakerId = useCallback((id) => {
    setSpeakerId(id);
    speakerIdRef.current = id;
    localStorage.setItem('voip_speaker_id', id);
    if (playCtxRef.current && typeof playCtxRef.current.setSinkId === 'function' && id) {
      playCtxRef.current.setSinkId(id).catch(() => {});
    }
  }, []);

  const updateRingerId = useCallback((id) => {
    setRingerId(id);
    localStorage.setItem('voip_ringer_id', id);
  }, []);

  const updateSpeakerVolume = useCallback((val) => {
    const clamped = Math.max(0, Math.min(2, Number(val) || 0));
    setSpeakerVolume(clamped);
    speakerVolRef.current = clamped;
    localStorage.setItem('voip_speaker_vol', String(clamped));
    if (playGainRef.current) {
      playGainRef.current.gain.value = clamped;
    }
  }, []);

  const updateMicGain = useCallback((val) => {
    const clamped = Math.max(0, Math.min(2, Number(val) || 0));
    setMicGain(clamped);
    micGainRef.current = clamped;
    localStorage.setItem('voip_mic_gain', String(clamped));
  }, []);

  // Reproduz frames PCM16 @ 8kHz em baixa latência (interactive + taxa nativa + jitter rígido)
  const playPcm16Frame = useCallback((arrayBuf) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    if (idleCloseTimerRef.current) {
      clearTimeout(idleCloseTimerRef.current);
      idleCloseTimerRef.current = null;
    }
    if (!playCtxRef.current) {
      playCtxRef.current = new AudioCtx({ latencyHint: 'interactive' });
      const gainNode = playCtxRef.current.createGain();
      gainNode.gain.value = speakerVolRef.current;
      gainNode.connect(playCtxRef.current.destination);
      playGainRef.current = gainNode;
      const targetSink = speakerIdRef.current;
      if (targetSink && typeof playCtxRef.current.setSinkId === 'function') {
        playCtxRef.current.setSinkId(targetSink).catch(() => {});
      }
    }
    const ctx = playCtxRef.current;
    if (ctx.state === 'suspended') ctx.resume().catch(() => {});

    const int16 = new Int16Array(arrayBuf);
    if (int16.length === 0) return;
    const buffer = ctx.createBuffer(1, int16.length, 8000);
    const channel = buffer.getChannelData(0);
    for (let i = 0; i < int16.length; i++) {
      channel[i] = int16[i] / 32768;
    }

    const now = ctx.currentTime;
    if (nextPlayTimeRef.current - now > 0.12) {
      // Drift/acúmulo > 120ms: descarta buffers atrasados e ressincroniza em tempo real
      clearQueuedPlayback();
      nextPlayTimeRef.current = now + 0.025;
    } else if (nextPlayTimeRef.current < now) {
      nextPlayTimeRef.current = now + 0.025; // 25ms jitter buffer alvo
    }

    const src = ctx.createBufferSource();
    src.buffer = buffer;
    src.connect(playGainRef.current || ctx.destination);
    activeSourcesRef.current.add(src);
    src.onended = () => {
      activeSourcesRef.current.delete(src);
      try { src.disconnect(); } catch { /* ignora */ }
    };
    src.start(nextPlayTimeRef.current);
    nextPlayTimeRef.current += buffer.duration;
  }, [clearQueuedPlayback]);

  // Conexão WebSocket /ws/voip com reconexão automática
  useEffect(() => {
    if (!enabled || !token) return undefined;
    let closed = false;
    let retryTimer = null;
    let pingTimer = null;

    const connect = () => {
      if (closed) return;
      const proto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
      const url = `${proto}//${window.location.host}/ws/voip?token=${encodeURIComponent(token)}`;
      const ws = new WebSocket(url);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        setWsConnected(true);
        try {
          ws.send(JSON.stringify({ type: 'audio_role', wantAudio: audioOwnedHereRef.current }));
        } catch { /* ignora */ }
        pingTimer = setInterval(() => {
          if (ws.readyState === WebSocket.OPEN) {
            ws.send(JSON.stringify({ type: 'ping' }));
          }
        }, 20000);
      };

      ws.onmessage = (ev) => {
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'state' && msg.data) {
              setVoipState(msg.data);
            }
          } catch { /* ignora */ }
        } else if (ev.data instanceof ArrayBuffer && audioOwnedHereRef.current) {
          playPcm16Frame(ev.data);
        }
      };

      ws.onclose = () => {
        setWsConnected(false);
        if (pingTimer) clearInterval(pingTimer);
        if (!closed) {
          retryTimer = setTimeout(connect, 2500);
        }
      };

      ws.onerror = () => {
        try { ws.close(); } catch { /* ignora */ }
      };
    };

    connect();
    return () => {
      closed = true;
      if (retryTimer) clearTimeout(retryTimer);
      if (pingTimer) clearInterval(pingTimer);
      if (wsRef.current) {
        try { wsRef.current.close(); } catch { /* ignora */ }
        wsRef.current = null;
      }
    };
  }, [enabled, token, playPcm16Frame]);

  // Captura microfone do headset APENAS enquanto houver chamada ativa e não mutada
  const shouldCaptureMic = Boolean(enabled && audioOwnedHere && activeCall && activeCall.state === 'active' && !activeCall.muted);

  useEffect(() => {
    if (!shouldCaptureMic) return undefined;
    let cancelled = false;

    const startMic = async () => {
      if (!navigator.mediaDevices?.getUserMedia) return;
      try {
        const constraints = {
          audio: {
            deviceId: micId ? { exact: micId } : undefined,
            echoCancellation: true,
            noiseSuppression: true,
            autoGainControl: true,
            channelCount: 1,
          },
        };
        const stream = await navigator.mediaDevices.getUserMedia(constraints);
        if (cancelled) {
          stream.getTracks().forEach((t) => t.stop());
          return;
        }
        micStreamRef.current = stream;
        refreshAudioDevices();

        const AudioCtx = window.AudioContext || window.webkitAudioContext;
        const ctx = new AudioCtx({ latencyHint: 'interactive' });
        micCtxRef.current = ctx;
        const source = ctx.createMediaStreamSource(stream);
        const processor = ctx.createScriptProcessor(512, 1, 1);

        processor.onaudioprocess = (ev) => {
          const ws = wsRef.current;
          if (!ws || ws.readyState !== WebSocket.OPEN) return;
          const call = activeCallRef.current;
          if (!call || call.state !== 'active' || call.muted) return;

          const input = ev.inputBuffer.getChannelData(0);
          const gain = micGainRef.current;
          let scaled = input;
          if (gain !== 1) {
            scaled = new Float32Array(input.length);
            for (let i = 0; i < input.length; i++) {
              scaled[i] = Math.max(-1, Math.min(1, input[i] * gain));
            }
          }
          const pcm16 = downsampleTo8kPcm16(scaled, ctx.sampleRate);
          for (let i = 0; i < pcm16.length; i++) {
            pcmQueueRef.current.push(pcm16[i]);
          }
          // Limita fila do microfone a no máximo 60ms (480 amostras @ 8kHz), descartando excesso antigo
          if (pcmQueueRef.current.length > 480) {
            pcmQueueRef.current.splice(0, pcmQueueRef.current.length - 320);
          }
          // Envia pacotes exatos de 160 amostras (20ms @ 8kHz = 320 bytes), teto rígido 3.2KB (~200ms)
          while (pcmQueueRef.current.length >= 160) {
            const chunk = new Int16Array(pcmQueueRef.current.splice(0, 160));
            if (ws.bufferedAmount <= 3200) {
              ws.send(chunk.buffer);
            }
          }
        };

        const silentGain = ctx.createGain();
        silentGain.gain.value = 0;
        source.connect(processor);
        processor.connect(silentGain);
        silentGain.connect(ctx.destination);
      } catch {
        // sem permissão ou microfone indisponível
      }
    };

    startMic();
    return () => {
      cancelled = true;
      pcmQueueRef.current = [];
      if (micStreamRef.current) {
        micStreamRef.current.getTracks().forEach((t) => t.stop());
        micStreamRef.current = null;
      }
      if (micCtxRef.current) {
        micCtxRef.current.close().catch(() => {});
        micCtxRef.current = null;
      }
    };
  }, [shouldCaptureMic, micId, refreshAudioDevices]);

  // Campainha (toque duplo na caixa de som / headset quando há chamadas tocando)
  const isRinging = enabled && audioOwnedHere && ringingCalls.length > 0;
  const inActiveCall = Boolean(activeCall);

  const stopAllRingAudio = useCallback(() => {
    for (const timerId of ringTimeoutsRef.current) {
      clearTimeout(timerId);
    }
    ringTimeoutsRef.current.clear();
    for (const ctx of ringCtxsRef.current) {
      try {
        ctx.close();
      } catch { /* ignora */ }
    }
    ringCtxsRef.current.clear();
  }, []);

  const playToneBurst = useCallback(async (freq1, freq2, durSec, vol, sinkId) => {
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) return;
    let ctx = null;
    try {
      ctx = new AudioCtx();
      ringCtxsRef.current.add(ctx);
      if (sinkId && typeof ctx.setSinkId === 'function') {
        await ctx.setSinkId(sinkId).catch(() => {});
      }
      if (!ringCtxsRef.current.has(ctx)) {
        try { ctx.close(); } catch { /* ignora */ }
        return;
      }
      const gain = ctx.createGain();
      gain.gain.value = vol;
      gain.connect(ctx.destination);

      const o1 = ctx.createOscillator();
      o1.frequency.value = freq1;
      o1.connect(gain);
      const o2 = ctx.createOscillator();
      o2.frequency.value = freq2;
      o2.connect(gain);

      o1.start();
      o2.start();
      const stopTimer = setTimeout(() => {
        ringTimeoutsRef.current.delete(stopTimer);
        ringCtxsRef.current.delete(ctx);
        try {
          o1.stop();
          o2.stop();
          ctx.close();
        } catch { /* ignora */ }
      }, durSec * 1000);
      ringTimeoutsRef.current.add(stopTimer);
    } catch {
      if (ctx) {
        ringCtxsRef.current.delete(ctx);
        try { ctx.close(); } catch { /* ignora */ }
      }
    }
  }, []);

  useEffect(() => {
    if (!isRinging) {
      stopAllRingAudio();
      return undefined;
    }
    const triggerRing = () => {
      if (inActiveCall) {
        // Beep discreto de chamada em espera (não atrapalha a conversa!)
        playToneBurst(440, 440, 0.14, 0.05, speakerId);
      } else {
        // Campainha clássica de telefone (toque duplo)
        playToneBurst(440, 480, 0.35, 0.12, ringerId || speakerId);
        const secondBurst = setTimeout(() => {
          ringTimeoutsRef.current.delete(secondBurst);
          playToneBurst(440, 480, 0.35, 0.12, ringerId || speakerId);
        }, 480);
        ringTimeoutsRef.current.add(secondBurst);
      }
    };
    triggerRing();
    const id = setInterval(triggerRing, 3200);
    return () => {
      clearInterval(id);
      stopAllRingAudio();
    };
  }, [isRinging, inActiveCall, ringerId, speakerId, playToneBurst, stopAllRingAudio]);

  useEffect(() => {
    return () => {
      if (idleCloseTimerRef.current) {
        clearTimeout(idleCloseTimerRef.current);
        idleCloseTimerRef.current = null;
      }
      stopAllRingAudio();
      closePlayContext();
    };
  }, [stopAllRingAudio, closePlayContext]);

  const testRinger = useCallback(() => {
    playToneBurst(440, 480, 0.35, 0.14, ringerId || speakerId);
    setTimeout(() => playToneBurst(440, 480, 0.35, 0.14, ringerId || speakerId), 450);
  }, [playToneBurst, ringerId, speakerId]);

  return {
    voipState,
    setVoipState,
    wsConnected,
    audioOwnedHere,
    standaloneActiveElsewhere,
    audioDevices,
    micId,
    speakerId,
    ringerId,
    speakerVolume,
    micGain,
    updateMicId,
    updateSpeakerId,
    updateRingerId,
    updateSpeakerVolume,
    updateMicGain,
    refreshAudioDevices,
    testRinger,
  };
}
