import { useState, useEffect, useRef, useCallback } from 'react';
import {
  X, RefreshCw, Maximize2, Minimize2, Volume2, VolumeX, PhoneCall, AlertTriangle, DoorOpen, Check,
} from 'lucide-react';
import api from '../api/client';

const MSE_CODECS = [
  'avc1.640029', // H.264 high 4.1
  'avc1.64002A', // H.264 high 4.2
  'avc1.640033', // H.264 high 5.1
  'hvc1.1.6.L153.B0', // H.265
  'mp4a.40.2', // AAC LC
  'mp4a.40.5', // AAC HE
  'flac',
  'opus',
];

function isLocalhostHost() {
  const host = window.location.hostname;
  return host === 'localhost' || host === '127.0.0.1' || host === '::1';
}

function getInitialMode() {
  if (isLocalhostHost()) return 'webrtc';
  if (typeof window !== 'undefined' && 'MediaSource' in window) return 'mse';
  return 'mp4';
}

function getSupportedMseCodecs() {
  if (typeof window === 'undefined' || !('MediaSource' in window)) return '';
  return MSE_CODECS
    .filter((c) => window.MediaSource.isTypeSupported(`video/mp4; codecs="${c}"`))
    .join(',');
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

export default function RtspPopupModal({ device, condoName, isAutoCall, token, role, onClose }) {
  const videoRef = useRef(null);
  const imgRef = useRef(null);
  const pcRef = useRef(null);
  const wsRef = useRef(null);
  const msUrlRef = useRef(null);

  const [mode, setMode] = useState(getInitialMode); // webrtc | mse | mp4 | mjpeg
  const [status, setStatus] = useState('connecting'); // connecting | live | error
  const [errorMsg, setErrorMsg] = useState('');
  const [expanded, setExpanded] = useState(false);
  const [muted, setMuted] = useState(true);
  const [retryKey, setRetryKey] = useState(0);
  const [doorState, setDoorState] = useState('idle'); // idle | confirm | opening | opened | error
  const [doorFeedback, setDoorFeedback] = useState('');

  const canOpenDoor = (role === 'admin' || role === 'operator') && !device?.hide_open_door;

  const handleDoorClick = async () => {
    if (!canOpenDoor || !device?.id) return;
    if (doorState === 'idle' || doorState === 'error') {
      setDoorState('confirm');
      setDoorFeedback('');
      return;
    }
    if (doorState !== 'confirm') return;

    setDoorState('opening');
    setDoorFeedback('');
    try {
      await api.post(`/devices/${device.id}/open-door`, {
        reason: isAutoCall ? 'Acionamento durante chamada SIP' : 'Acionamento remoto via vídeo ao vivo',
      });
      setDoorState('opened');
      setDoorFeedback('Porta acionada!');
      setTimeout(() => {
        setDoorState('idle');
        setDoorFeedback('');
      }, 3000);
    } catch (err) {
      setDoorState('error');
      setDoorFeedback(err.response?.data?.error || 'Falha ao abrir porta');
    }
  };

  useEffect(() => {
    if (doorState !== 'confirm') return undefined;
    const t = setTimeout(() => setDoorState('idle'), 4000);
    return () => clearTimeout(t);
  }, [doorState]);

  const cleanupMedia = useCallback(() => {
    if (pcRef.current) {
      try {
        pcRef.current.ontrack = null;
        pcRef.current.onconnectionstatechange = null;
        pcRef.current.close();
      } catch {
        // ignore
      }
      pcRef.current = null;
    }
    if (wsRef.current) {
      try {
        wsRef.current.onopen = null;
        wsRef.current.onmessage = null;
        wsRef.current.onerror = null;
        wsRef.current.onclose = null;
        wsRef.current.close();
      } catch {
        // ignore
      }
      wsRef.current = null;
    }
    if (msUrlRef.current) {
      try {
        URL.revokeObjectURL(msUrlRef.current);
      } catch {
        // ignore
      }
      msUrlRef.current = null;
    }
    if (imgRef.current) {
      try {
        imgRef.current.src = '';
      } catch {
        // ignore
      }
    }
    if (videoRef.current) {
      try {
        videoRef.current.pause();
        videoRef.current.srcObject = null;
        videoRef.current.removeAttribute('src');
        videoRef.current.load();
      } catch {
        // ignore
      }
    }
  }, []);

  // Encerra stream no go2rtc somente ao desmontar / trocar de aparelho
  useEffect(() => {
    const deviceId = device?.id;
    return () => {
      cleanupMedia();
      if (deviceId) {
        api.delete(`/rtsp/stream/${deviceId}`).catch(() => {});
      }
    };
  }, [device?.id, cleanupMedia]);

  // Modo 1: WebRTC (usado localmente na base)
  useEffect(() => {
    if (!device?.id || mode !== 'webrtc') return undefined;
    let cancelled = false;
    const deviceId = device.id;

    const connectWebRtc = async () => {
      cleanupMedia();
      setStatus('connecting');
      setErrorMsg('');

      const fallbackTimer = setTimeout(() => {
        if (!cancelled && pcRef.current && pcRef.current.connectionState !== 'connected') {
          cleanupMedia();
          setMode('MediaSource' in window ? 'mse' : 'mp4');
        }
      }, 4500);

      try {
        const pc = new RTCPeerConnection({ iceServers: [] });
        pcRef.current = pc;

        pc.addTransceiver('video', { direction: 'recvonly' });
        pc.addTransceiver('audio', { direction: 'recvonly' });

        pc.ontrack = (event) => {
          if (cancelled || !videoRef.current) return;
          clearTimeout(fallbackTimer);
          if (event.streams && event.streams[0]) {
            videoRef.current.srcObject = event.streams[0];
          } else {
            const ms = videoRef.current.srcObject instanceof MediaStream
              ? videoRef.current.srcObject
              : new MediaStream();
            ms.addTrack(event.track);
            videoRef.current.srcObject = ms;
          }
          setStatus('live');
        };

        pc.onconnectionstatechange = () => {
          if (cancelled) return;
          if (pc.connectionState === 'connected') {
            clearTimeout(fallbackTimer);
            setStatus('live');
          } else if (pc.connectionState === 'failed') {
            clearTimeout(fallbackTimer);
            cleanupMedia();
            setMode('MediaSource' in window ? 'mse' : 'mp4');
          }
        };

        const offer = await pc.createOffer();
        await pc.setLocalDescription(offer);
        await waitForIceGathering(pc, 1500);

        if (cancelled) {
          clearTimeout(fallbackTimer);
          return;
        }

        const { data } = await api.post(`/rtsp/webrtc/${deviceId}`, {
          sdp: pc.localDescription.sdp,
        });

        if (cancelled) {
          clearTimeout(fallbackTimer);
          return;
        }

        await pc.setRemoteDescription({ type: 'answer', sdp: data.sdp });
      } catch (err) {
        clearTimeout(fallbackTimer);
        if (cancelled) return;
        const msg = err.response?.data?.error || err.message || '';
        cleanupMedia();
        if (/jpeg|mjpeg|codecs not matched/i.test(msg)) {
          setMode('mjpeg');
          return;
        }
        setMode('MediaSource' in window ? 'mse' : 'mp4');
      }
    };

    connectWebRtc();

    return () => {
      cancelled = true;
      cleanupMedia();
    };
  }, [device?.id, mode, retryKey, cleanupMedia]);

  // Modo 2: MSE via WebSocket pela porta 3001 (baixa latência na rede sem precisar abrir porta extra)
  useEffect(() => {
    if (!device?.id || mode !== 'mse') return undefined;
    let cancelled = false;
    cleanupMedia();

    const authToken = token || localStorage.getItem('controlid_token') || '';
    const wsProto = window.location.protocol === 'https:' ? 'wss:' : 'ws:';
    const wsUrl = `${wsProto}//${window.location.host}/api/rtsp/ws/${device.id}?token=${encodeURIComponent(authToken)}`;

    const ms = new window.MediaSource();
    const objUrl = URL.createObjectURL(ms);
    msUrlRef.current = objUrl;

    if (videoRef.current) {
      videoRef.current.src = objUrl;
    }

    let sb = null;
    const queue = [];
    let gotFirstFrame = false;

    const fallbackTimer = setTimeout(() => {
      if (!cancelled && !gotFirstFrame) {
        cleanupMedia();
        setMode('mp4');
      }
    }, 6000);

    const flushQueue = () => {
      if (!sb || sb.updating || queue.length === 0) return;
      try {
        sb.appendBuffer(queue.shift());
      } catch {
        // se buffer encher, limpa o início
        try {
          if (sb.buffered.length > 0) {
            const start = sb.buffered.start(0);
            const end = sb.buffered.end(sb.buffered.length - 1);
            if (end - start > 5) sb.remove(start, end - 1);
          }
        } catch {
          // ignore
        }
      }
    };

    const liveKeepAlive = setInterval(() => {
      const v = videoRef.current;
      if (!v || !v.buffered || v.buffered.length === 0) return;
      const end = v.buffered.end(v.buffered.length - 1);
      // Mantém sempre colado ao vivo (máx ~0.7s de atraso)
      if (end - v.currentTime > 0.85) {
        try {
          v.currentTime = Math.max(0, end - 0.15);
        } catch {
          // ignore
        }
      }
      if (v.paused && gotFirstFrame) {
        v.play().catch(() => {});
      }
    }, 800);

    ms.addEventListener('sourceopen', () => {
      if (cancelled) return;
      const ws = new WebSocket(wsUrl);
      ws.binaryType = 'arraybuffer';
      wsRef.current = ws;

      ws.onopen = () => {
        if (cancelled) return;
        ws.send(JSON.stringify({ type: 'mse', value: getSupportedMseCodecs() }));
      };

      ws.onmessage = (ev) => {
        if (cancelled) return;
        if (typeof ev.data === 'string') {
          try {
            const msg = JSON.parse(ev.data);
            if (msg.type === 'mse' && msg.value) {
              if (!window.MediaSource.isTypeSupported(msg.value)) {
                clearTimeout(fallbackTimer);
                cleanupMedia();
                setMode('mjpeg');
                return;
              }
              sb = ms.addSourceBuffer(msg.value);
              sb.mode = 'segments';
              sb.addEventListener('updateend', () => {
                if (!cancelled) flushQueue();
              });
            } else if (msg.type === 'error') {
              clearTimeout(fallbackTimer);
              cleanupMedia();
              if (/jpeg|mjpeg|codecs not matched/i.test(msg.value || '')) {
                setMode('mjpeg');
              } else {
                setMode('mp4');
              }
            }
          } catch {
            // ignore
          }
          return;
        }

        if (!gotFirstFrame) {
          gotFirstFrame = true;
          clearTimeout(fallbackTimer);
          setStatus('live');
          videoRef.current?.play?.().catch(() => {});
        }
        queue.push(new Uint8Array(ev.data));
        flushQueue();
      };

      ws.onerror = () => {
        if (cancelled || gotFirstFrame) return;
        clearTimeout(fallbackTimer);
        cleanupMedia();
        setMode('mp4');
      };

      ws.onclose = () => {
        if (cancelled || gotFirstFrame) return;
        clearTimeout(fallbackTimer);
        cleanupMedia();
        setMode('mp4');
      };
    });

    return () => {
      cancelled = true;
      clearTimeout(fallbackTimer);
      clearInterval(liveKeepAlive);
      cleanupMedia();
    };
  }, [device?.id, mode, retryKey, token, cleanupMedia]);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') onClose?.();
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onClose]);

  if (!device) return null;

  const authToken = token || localStorage.getItem('controlid_token') || '';
  const streamBaseUrl = `/api/rtsp/stream/${device.id}?token=${encodeURIComponent(authToken)}&r=${retryKey}`;
  const mp4Url = `${streamBaseUrl}&format=mp4`;
  const mjpegUrl = `${streamBaseUrl}&format=mjpeg`;

  const handleManualRetry = () => {
    setStatus('connecting');
    setErrorMsg('');
    setMode(getInitialMode());
    setRetryKey((k) => k + 1);
  };

  return (
    <div
      className={`rtsp-popup-container ${expanded ? 'is-expanded' : ''}`}
      onClick={(e) => {
        if (expanded && e.target === e.currentTarget) onClose?.();
      }}
    >
      <div className="rtsp-popup-card">
        <div className="rtsp-popup-header">
          <div className="rtsp-popup-title-group">
            {isAutoCall ? (
              <span className="rtsp-live-pill is-call" title="Ligação em andamento">
                <PhoneCall size={11} /> CHAMADA
              </span>
            ) : (
              <span className={`rtsp-live-dot ${status === 'live' ? 'is-live' : ''}`} title="Vídeo ao vivo" />
            )}
            <div className="rtsp-popup-meta">
              <strong title={condoName || device.name}>{condoName || device.name}</strong>
              <span title={device.name}>
                {condoName ? device.name : ''}
                {device.sip_ramal ? `${condoName ? ' • ' : ''}Ramal ${device.sip_ramal}` : ''}
              </span>
            </div>
          </div>

          <div className="rtsp-popup-actions">
            {mode !== 'mjpeg' && (
              <button
                type="button"
                className="icon-btn icon-btn-sm"
                onClick={() => setMuted((m) => !m)}
                title={muted ? 'Ativar áudio' : 'Silenciar áudio'}
              >
                {muted ? <VolumeX size={13} /> : <Volume2 size={13} />}
              </button>
            )}
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={handleManualRetry}
              title="Reconectar vídeo"
            >
              <RefreshCw size={13} className={status === 'connecting' ? 'spin' : ''} />
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-sm"
              onClick={() => setExpanded((e) => !e)}
              title={expanded ? 'Modo compacto' : 'Expandir vídeo'}
            >
              {expanded ? <Minimize2 size={13} /> : <Maximize2 size={13} />}
            </button>
            <button
              type="button"
              className="icon-btn icon-btn-sm danger"
              onClick={onClose}
              title="Fechar vídeo (ESC)"
            >
              <X size={14} />
            </button>
          </div>
        </div>

        <div className="rtsp-video-stage">
          {mode === 'mjpeg' ? (
            <img
              key={`mjpeg-${device.id}-${retryKey}`}
              ref={imgRef}
              src={mjpegUrl}
              alt={`Vídeo ao vivo — ${device.name}`}
              className="rtsp-video-el"
              onLoad={() => setStatus('live')}
              onError={() => {
                setStatus('error');
                setErrorMsg('Não foi possível abrir o vídeo RTSP desta facial.');
              }}
            />
          ) : (
            <video
              key={`${mode}-${device.id}-${retryKey}`}
              ref={videoRef}
              src={mode === 'mp4' ? mp4Url : undefined}
              autoPlay
              playsInline
              muted={muted}
              className="rtsp-video-el"
              onPlaying={() => setStatus('live')}
              onLoadedData={() => setStatus('live')}
              onError={() => {
                if (mode === 'mp4') {
                  setStatus('connecting');
                  setMode('mjpeg');
                }
              }}
            />
          )}

          {status === 'connecting' && (
            <div className="rtsp-video-overlay">
              <RefreshCw size={24} className="spin" />
              <span>Conectando vídeo ao vivo...</span>
            </div>
          )}

          {status === 'error' && (
            <div className="rtsp-video-overlay is-error">
              <AlertTriangle size={24} />
              <span>{errorMsg}</span>
              <button
                type="button"
                className="primary-btn"
                style={{ marginTop: '0.5rem', padding: '0.4rem 0.85rem', fontSize: '0.8rem' }}
                onClick={handleManualRetry}
              >
                <RefreshCw size={13} /> Tentar novamente
              </button>
            </div>
          )}
        </div>

        {canOpenDoor && (
          <div className="rtsp-popup-footer">
            <button
              type="button"
              className={`rtsp-door-btn ${doorState === 'confirm' ? 'is-confirm' : doorState === 'opened' ? 'is-opened' : ''}`}
              onClick={handleDoorClick}
              disabled={doorState === 'opening'}
            >
              {doorState === 'opening' ? (
                <><RefreshCw size={14} className="spin" /> Acionando porta...</>
              ) : doorState === 'opened' ? (
                <><Check size={14} /> Porta acionada!</>
              ) : doorState === 'confirm' ? (
                <><DoorOpen size={14} /> Clique novamente para confirmar abertura</>
              ) : (
                <><DoorOpen size={14} /> Abrir Porta / Portão</>
              )}
            </button>
            {doorFeedback && doorState === 'error' && (
              <span className="rtsp-door-err">{doorFeedback}</span>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
