import { useEffect, useRef, useState } from 'react';
import { PhoneIncoming, Phone, PhoneOff } from 'lucide-react';
import api from '../api/client';

function fmtSec(sec) {
  const s = Math.max(0, Math.floor(sec || 0));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

export default function VoipIncomingPopup({ voipState, setVoipState, onOpenVoip, addToast, isVoipView = false, suppressed = false }) {
  const [nowMs, setNowMs] = useState(() => Date.now());
  const notifiedIdsRef = useRef(new Set());
  const activeNotifsRef = useRef(new Map());

  const calls = voipState?.calls || [];
  const ringingCalls = calls.filter((c) => c.state === 'ringing');
  const hasActiveCall = Boolean(voipState?.activeCallId);

  useEffect(() => {
    if (ringingCalls.length === 0) return undefined;
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, [ringingCalls.length]);

  // Dispara notificação nativa do Windows (no canto do relógio) + flash na barra de tarefas para cada nova chamada
  useEffect(() => {
    if (suppressed) {
      for (const notif of activeNotifsRef.current.values()) {
        try { notif.close(); } catch { /* ignora */ }
      }
      activeNotifsRef.current.clear();
      notifiedIdsRef.current.clear();
      return;
    }

    const currentIds = new Set(ringingCalls.map((c) => c.callId));
    for (const id of Array.from(notifiedIdsRef.current)) {
      if (!currentIds.has(id)) {
        notifiedIdsRef.current.delete(id);
        const notif = activeNotifsRef.current.get(id);
        if (notif) {
          try { notif.close(); } catch { /* ignora */ }
          activeNotifsRef.current.delete(id);
        }
      }
    }

    ringingCalls.forEach((call) => {
      if (notifiedIdsRef.current.has(call.callId)) return;
      notifiedIdsRef.current.add(call.callId);

      window.idpulse?.flashAttention?.();

      if (typeof Notification !== 'undefined') {
        const showNotif = () => {
          try {
            const n = new Notification(`📞 Chamada: ${call.condoName}`, {
              body: `${call.deviceName} (Ramal ${call.callerId}) • ${call.accountLabel}`,
              silent: false,
            });
            activeNotifsRef.current.set(call.callId, n);
            n.onclose = () => {
              activeNotifsRef.current.delete(call.callId);
            };
            n.onclick = () => {
              onOpenVoip?.();
            };
          } catch { /* ignora */ }
        };

        if (Notification.permission === 'granted') {
          showNotif();
        } else if (Notification.permission !== 'denied') {
          Notification.requestPermission().then((p) => {
            if (p === 'granted') showNotif();
          }).catch(() => {});
        }
      }
    });
  }, [ringingCalls, onOpenVoip, suppressed]);

  useEffect(() => {
    const activeNotifs = activeNotifsRef.current;
    return () => {
      for (const notif of activeNotifs.values()) {
        try { notif.close(); } catch { /* ignora */ }
      }
      activeNotifs.clear();
    };
  }, []);

  if (suppressed || isVoipView || ringingCalls.length === 0) return null;

  const handleAnswer = async (callId) => {
    try {
      const { data } = await api.post(`/voip/calls/${encodeURIComponent(callId)}/answer`);
      if (data?.accounts) setVoipState(data);
      onOpenVoip?.();
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao atender chamada.');
    }
  };

  const handleReject = async (callId) => {
    try {
      const { data } = await api.post(`/voip/calls/${encodeURIComponent(callId)}/reject`);
      if (data?.accounts) setVoipState(data);
    } catch (err) {
      addToast?.('error', err.response?.data?.error || 'Erro ao desviar chamada.');
    }
  };

  return (
    <div className="voip-corner-stack" role="alert" aria-live="assertive">
      {ringingCalls.slice(0, 3).map((c, idx) => (
        <div key={c.callId} className="voip-corner-popup">
          <div className="voip-corner-header">
            <span className="voip-corner-badge">
              <PhoneIncoming size={13} /> Chamada Recebida
            </span>
            <span className="voip-corner-timer">{fmtSec((nowMs - c.waitStartMs) / 1000)}</span>
          </div>

          <div className="voip-corner-body">
            <div className="voip-corner-icon">
              <Phone size={20} />
            </div>
            <div style={{ minWidth: 0, flex: 1 }}>
              <div style={{ fontSize: '0.92rem', fontWeight: 700, color: 'var(--text)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.condoName}
              </div>
              <div style={{ fontSize: '0.76rem', color: 'var(--muted)', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                {c.deviceName} • Ramal <strong>{c.callerId}</strong>
              </div>
              <div style={{ fontSize: '0.7rem', color: 'var(--muted)', fontFamily: 'monospace', marginTop: 2 }}>
                {c.accountLabel}
              </div>
            </div>
          </div>

          <div className="voip-corner-actions">
            <button type="button" className="voip-corner-answer" onClick={() => handleAnswer(c.callId)}>
              <Phone size={14} /> {hasActiveCall ? 'Segurar e Atender' : `Atender${idx === 0 ? ' (F2)' : ''}`}
            </button>
            <button type="button" className="voip-corner-reject" onClick={() => handleReject(c.callId)}>
              <PhoneOff size={13} /> Desviar
            </button>
          </div>
        </div>
      ))}
    </div>
  );
}
