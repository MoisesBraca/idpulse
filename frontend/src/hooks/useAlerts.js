import { useState, useEffect, useRef, useMemo } from 'react';
import { getLocal, setLocal } from '../utils/storage';

let _audioCtx = null;
function getAudioCtx() {
  if (!_audioCtx) {
    _audioCtx = new (window.AudioContext || window.webkitAudioContext)();
  }
  return _audioCtx;
}

/**
 * mode: 'http' | 'sip' | 'vpn'
 */
function playAlertSound(mode = 'http') {
  try {
    const ctx = getAudioCtx();
    if (!ctx || ctx.state === 'closed') return;
    ctx.resume();

    const compressor = ctx.createDynamicsCompressor();
    compressor.threshold.value = -6;
    compressor.knee.value = 0;
    compressor.ratio.value = 20;
    compressor.attack.value = 0;
    compressor.release.value = 0.1;
    compressor.connect(ctx.destination);

    if (mode === 'vpn') {
      // 3 toques duplos graves/médios (estilo radar/alerta de rede) — bem distinto de facial e SIP
      const pulses = [0, 0.22, 0.58, 0.80, 1.16, 1.38];
      pulses.forEach((offset, idx) => {
        const start = ctx.currentTime + offset;
        const end = start + 0.16;
        const freq = idx % 2 === 0 ? 330 : 520;

        const osc = ctx.createOscillator();
        osc.type = 'triangle';
        osc.frequency.setValueAtTime(freq, start);

        const gain = ctx.createGain();
        gain.gain.setValueAtTime(0, start);
        gain.gain.linearRampToValueAtTime(0.95, start + 0.015);
        gain.gain.setValueAtTime(0.95, end - 0.02);
        gain.gain.linearRampToValueAtTime(0, end);

        osc.connect(gain);
        gain.connect(compressor);
        osc.start(start);
        osc.stop(end);
      });
      return;
    }

    const isSip = mode === 'sip';
    const cycles = isSip ? 2 : 4;
    const duration = isSip ? 0.3 : 0.6;
    const lowHz  = isSip ? 600 : 400;
    const highHz = isSip ? 900 : 1200;
    const volume = 0.9;

    for (let i = 0; i < cycles; i++) {
      const start = ctx.currentTime + i * duration;
      const mid   = start + duration / 2;
      const end   = start + duration;

      const osc = ctx.createOscillator();
      osc.type = isSip ? 'sine' : 'sawtooth';
      osc.frequency.setValueAtTime(lowHz, start);
      osc.frequency.linearRampToValueAtTime(highHz, mid);
      osc.frequency.linearRampToValueAtTime(lowHz, end);

      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0, start);
      gain.gain.linearRampToValueAtTime(volume, start + 0.02);
      gain.gain.setValueAtTime(volume, end - 0.02);
      gain.gain.linearRampToValueAtTime(0, end);

      osc.connect(gain);
      gain.connect(compressor);
      osc.start(start);
      osc.stop(end);
    }
  } catch { /* audio not available */ }
}

function formatElapsed(seconds) {
  if (!seconds || seconds < 1) return '';
  const hrs = Math.floor(seconds / 3600);
  const mins = Math.floor((seconds % 3600) / 60);
  const secs = seconds % 60;
  if (hrs > 0) return `${hrs}h ${mins}min`;
  if (mins > 0) return `${mins}min ${secs}s`;
  return `${secs}s`;
}

function sendDesktopNotification(title, body) {
  try {
    if (typeof Notification === 'undefined') return;
    if (Notification.permission === 'granted') {
      new Notification(title, { body });
    } else if (Notification.permission === 'default') {
      Notification.requestPermission().then((perm) => {
        if (perm === 'granted') new Notification(title, { body });
      });
    }
  } catch { /* notifications unavailable */ }
}

export default function useAlerts(devices, condos, addToast, voipStatus = null) {
  const [criticalAlerts, setCriticalAlerts] = useState({});
  const [acknowledgedAlerts, setAcknowledgedAlerts] = useState(() => getLocal('controlid_acks', {}));
  const [silencedCondos, setSilencedCondos] = useState(() => getLocal('controlid_silenced_condos', []));

  const offlineSince = useRef({});
  const lastAlarmAt = useRef({});
  const prevStatuses = useRef({});
  const prevSipStatuses = useRef({});
  const prevGlobalVoipStatus = useRef(undefined);

  const condoNameById = useMemo(() => {
    const map = {};
    (condos || []).forEach(c => { map[c.id] = c.name; });
    return map;
  }, [condos]);

  // Redundância inteligente de links/VPNs:
  // Só suprime os alarmes das faciais do condomínio se TODOS os links VPN com supressão ativa daquele local estiverem offline.
  // Se houver 2 links e cair apenas 1, o alerta do link caído toca normalmente, mas as faciais continuam monitoradas.
  const suppressedCondoIds = useMemo(() => {
    const vpnsByCondo = new Map();
    (devices || []).forEach(d => {
      if (d.type === 'vpn' && d.suppress_condo_alerts !== false) {
        if (!vpnsByCondo.has(d.condo_id)) vpnsByCondo.set(d.condo_id, []);
        vpnsByCondo.get(d.condo_id).push(d);
      }
    });
    const set = new Set();
    for (const [condoId, list] of vpnsByCondo.entries()) {
      if (list.length > 0 && list.every(v => v.status === 'offline')) {
        set.add(condoId);
      }
    }
    return set;
  }, [devices]);

  const offlineVoipServers = useMemo(() => {
    return (devices || [])
      .filter(d => d.type === 'voip' && d.status === 'offline')
      .map(d => ({
        ...d,
        condoName: condoNameById[d.condo_id] || 'Base',
        offlineSeconds: criticalAlerts[d.id] || 0,
      }));
  }, [devices, condoNameById, criticalAlerts]);

  const voipSuppressingSip = useMemo(() => {
    const globalDown = Boolean(voipStatus?.enabled && voipStatus?.status === 'offline' && voipStatus?.suppressSip !== false);
    const devDown = (devices || []).some(
      d => d.type === 'voip' && d.status === 'offline' && d.suppress_condo_alerts !== false
    );
    return globalDown || devDown;
  }, [devices, voipStatus]);

  useEffect(() => {
    if (!voipStatus?.enabled) {
      prevGlobalVoipStatus.current = undefined;
      return;
    }
    const prev = prevGlobalVoipStatus.current;
    if (prev !== undefined && prev !== voipStatus.status) {
      if (voipStatus.status === 'offline') {
        addToast('vpn', `SERVIDOR VOIP OFFLINE — ${voipStatus.host}:${voipStatus.port}`, null, null);
        sendDesktopNotification(
          '🚨 SERVIDOR VOIP OFFLINE',
          `${voipStatus.host}:${voipStatus.port} não respondeu SIP OPTIONS.`
        );
        playAlertSound('vpn');
        window.idpulse?.flashAttention?.();
      } else if (voipStatus.status === 'online') {
        addToast('online', `SERVIDOR VOIP RESTABELECIDO — ${voipStatus.host}:${voipStatus.port}`, null, null);
      }
    }
    prevGlobalVoipStatus.current = voipStatus.status;
  }, [voipStatus, addToast]);

  const massOutage = useMemo(() => {
    const offlineNetCondos = new Set();
    const sipOnlyCondos = new Set();
    let offlineVpnsCount = 0;
    let sipOnlyCount = 0;

    (devices || []).forEach(d => {
      if (d.status === 'offline') {
        if (d.type === 'vpn') offlineVpnsCount++;
        if (d.type === 'vpn' || d.type === 'facial' || d.type === 'centralizadora') {
          if (d.condo_id) offlineNetCondos.add(d.condo_id);
        }
      } else if (d.type === 'facial' && d.sip_enabled && d.sip_registered === false) {
        sipOnlyCount++;
        if (d.condo_id) sipOnlyCondos.add(d.condo_id);
      }
    });

    const isBaseNetworkOutage = offlineVpnsCount >= 3 || offlineNetCondos.size >= 4;
    const isMassVoipOnlyOutage = !isBaseNetworkOutage && sipOnlyCondos.size >= 3;

    return {
      isBaseNetworkOutage,
      offlineNetCondosCount: offlineNetCondos.size,
      offlineVpnsCount,
      isMassVoipOnlyOutage,
      sipOnlyCondosCount: sipOnlyCondos.size,
      sipOnlyCount,
    };
  }, [devices]);

  const offlineVpns = useMemo(() => {
    return (devices || [])
      .filter(d => d.type === 'vpn' && d.status === 'offline')
      .map(d => {
        const affectedCount = (devices || []).filter(
          x => x.condo_id === d.condo_id && x.type !== 'vpn'
        ).length;
        return {
          ...d,
          condoName: condoNameById[d.condo_id] || 'Condomínio',
          offlineSeconds: criticalAlerts[d.id] || 0,
          affectedCount,
        };
      });
  }, [devices, condoNameById, criticalAlerts]);

  useEffect(() => {
    if (!devices || devices.length === 0) return;

    devices.forEach(d => {
      const isVpn = d.type === 'vpn';
      const isVoip = d.type === 'voip';
      const condoName = condoNameById[d.condo_id] || 'Local';
      const isSuppressedByVpn = !isVpn && !isVoip && suppressedCondoIds.has(d.condo_id);

      const prevHttp = prevStatuses.current[d.id];
      if (prevHttp !== undefined && prevHttp !== d.status) {
        if (isVoip) {
          if (d.status === 'offline') {
            addToast('vpn', `SERVIDOR VOIP OFFLINE — ${d.name} (${d.ip}:${d.port || '5060'})`, d.condo_id, d.id);
            sendDesktopNotification(
              `🚨 SERVIDOR VOIP OFFLINE`,
              `${d.name} (${d.ip}:${d.port || '5060'}) não respondeu SIP OPTIONS.`
            );
            window.idpulse?.flashAttention?.();
          } else if (d.status === 'online') {
            const prevSince = offlineSince.current[d.id];
            const durSec = prevSince ? Math.max(1, Math.round((Date.now() - prevSince) / 1000)) : 0;
            const durText = durSec > 0 ? ` • ficou fora por ${formatElapsed(durSec)}` : '';
            addToast('online', `SERVIDOR VOIP RESTABELECIDO — ${d.name}${durText}`, d.condo_id, d.id);
          }
        } else if (isVpn) {
          if (d.status === 'offline') {
            const affected = devices.filter(x => x.condo_id === d.condo_id && x.type !== 'vpn').length;
            const impactText = affected > 0 ? ` • ${affected} aparelho${affected > 1 ? 's' : ''} impactado${affected > 1 ? 's' : ''}` : '';
            addToast('vpn', `VPN OFFLINE — ${condoName}: ${d.name} (${d.ip})${impactText}`, d.condo_id, d.id);
            sendDesktopNotification(
              `🚨 VPN OFFLINE — ${condoName}`,
              `${d.name} (${d.ip}) perdeu resposta de ping${impactText}.`
            );
            window.idpulse?.flashAttention?.();
          } else if (d.status === 'online') {
            const prevSince = offlineSince.current[d.id];
            const durSec = prevSince ? Math.max(1, Math.round((Date.now() - prevSince) / 1000)) : 0;
            const durText = durSec > 0 ? ` • ficou fora por ${formatElapsed(durSec)}` : '';
            addToast('online', `VPN RESTABELECIDA — ${condoName}: ${d.name}${durText}`, d.condo_id, d.id);
            sendDesktopNotification(
              `✅ VPN RESTABELECIDA — ${condoName}`,
              `${d.name} (${d.ip}) voltou a responder${durText}.`
            );
          }
        } else if (!isSuppressedByVpn) {
          if (d.status === 'offline') {
            addToast('offline', `LINK OFFLINE: ${d.name}`, d.condo_id, d.id);
          } else if (d.status === 'online') {
            addToast('online', `LINK RESTABELECIDO: ${d.name}`, d.condo_id, d.id);
          }
        }
      }
      prevStatuses.current[d.id] = d.status;

      if (!isVpn && !isVoip && d.sip_enabled) {
        const prevSip = prevSipStatuses.current[d.id];
        if (prevSip !== undefined && prevSip !== d.sip_registered && !isSuppressedByVpn && !voipSuppressingSip) {
          if (d.sip_registered === false) {
            addToast('sip', `FALHA SIP (${d.sip_ramal || 'N/A'}): ${d.name}`, d.condo_id, d.id);
          } else if (d.sip_registered === true) {
            addToast('online', `SIP OK (${d.sip_ramal || 'N/A'}): ${d.name}`, d.condo_id, d.id);
          }
        }
        prevSipStatuses.current[d.id] = d.sip_registered;
      } else {
        prevSipStatuses.current[d.id] = undefined;
      }
    });
  }, [devices, condoNameById, suppressedCondoIds, voipSuppressingSip, addToast]);

  useEffect(() => {
    const interval = setInterval(() => {
      const now = Date.now();
      const newCritical = {};
      const expiredAckIds = [];

      devices.forEach(d => {
        const isVpn = d.type === 'vpn';
        const isVoip = d.type === 'voip';
        const httpOffline = d.status === 'offline';
        const sipOffline = !isVpn && !isVoip && d.type !== 'nvr' && d.sip_enabled && d.sip_registered === false;
        const isSuppressedByVpn = !isVpn && !isVoip && suppressedCondoIds.has(d.condo_id);
        const isSuppressedByVoip = sipOffline && !httpOffline && voipSuppressingSip;

        if (httpOffline || sipOffline) {
          const serverSince = d.offline_since ? new Date(d.offline_since).getTime() : NaN;
          if (!Number.isNaN(serverSince)) {
            offlineSince.current[d.id] = serverSince;
          } else if (!offlineSince.current[d.id]) {
            offlineSince.current[d.id] = now;
          }

          const elapsed = Math.max(0, now - offlineSince.current[d.id]);
          if (elapsed >= 30000) {
            newCritical[d.id] = Math.floor(elapsed / 1000);
            const ackUntil = acknowledgedAlerts[d.id];
            const isAck = ackUntil && now < ackUntil;
            if (ackUntil && now >= ackUntil) {
              expiredAckIds.push(d.id);
            }
            const lastAlarm = lastAlarmAt.current[d.id] || 0;
            const isSilenced =
              silencedCondos.includes(d.condo_id) ||
              silencedCondos.includes(String(d.condo_id)) ||
              silencedCondos.includes(Number(d.condo_id));

            if (!isAck && !isSuppressedByVpn && !isSuppressedByVoip && now - lastAlarm >= 30000) {
              lastAlarmAt.current[d.id] = now;
              if (!isSilenced) {
                if (isVpn || isVoip) playAlertSound('vpn');
                else playAlertSound(sipOffline && !httpOffline ? 'sip' : 'http');
              }
              if (isVpn) {
                const condoName = condoNameById[d.condo_id] || 'Local';
                addToast('vpn', `VPN FORA HÁ ${Math.floor(elapsed / 1000)}S — ${condoName} (${d.ip})`, d.condo_id, d.id);
              } else if (isVoip) {
                addToast('vpn', `VOIP FORA HÁ ${Math.floor(elapsed / 1000)}S — ${d.name} (${d.ip}:${d.port || '5060'})`, d.condo_id, d.id);
              } else {
                addToast('critical', `SINAL PERDIDO HÁ ${Math.floor(elapsed / 1000)}S: ${d.name}`, d.condo_id, d.id);
              }
            }
          }
        } else {
          delete offlineSince.current[d.id];
          delete lastAlarmAt.current[d.id];
        }
      });

      if (expiredAckIds.length > 0) {
        setAcknowledgedAlerts(prev => {
          const next = { ...prev };
          expiredAckIds.forEach(id => delete next[id]);
          setLocal('controlid_acks', next);
          return next;
        });
      }

      setCriticalAlerts(newCritical);
    }, 5000);
    return () => clearInterval(interval);
  }, [devices, acknowledgedAlerts, silencedCondos, suppressedCondoIds, voipSuppressingSip, condoNameById, addToast]);

  const acknowledgeAlert = (id) => {
    setAcknowledgedAlerts(prev => {
      const next = { ...prev, [id]: Date.now() + 3 * 60 * 1000 };
      setLocal('controlid_acks', next);
      return next;
    });
  };

  const toggleSilenceCondo = (id) => {
    setSilencedCondos(prev => {
      const isSil = prev.includes(id);
      const next = isSil ? prev.filter(x => x !== id) : [...prev, id];
      setLocal('controlid_silenced_condos', next);
      return next;
    });
  };

  return {
    criticalAlerts,
    acknowledgedAlerts,
    silencedCondos,
    offlineVpns,
    offlineVoipServers,
    massOutage,
    suppressedCondoIds,
    acknowledgeAlert,
    toggleSilenceCondo,
  };
}
