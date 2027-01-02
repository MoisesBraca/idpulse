import { useState, useEffect, useRef, useCallback } from 'react';
import {
  Activity, Plus, Server, UserSquare2, Building2, Globe, ShieldAlert,
  AlertTriangle, Volume2, VolumeX, FileText, Trash, LogOut,
  Wifi, WifiOff, Menu, RefreshCw, Search, Pencil, KeyRound, Settings, Phone, PhoneCall, Tv, Headphones, Pin, PinOff, Clock, ClipboardCheck, ClipboardList, LayoutGrid, List, Radio,
} from 'lucide-react';

import './App.css';
import './voip.css';
import api from './api/client';
import useAuth from './hooks/useAuth';
import useToast from './hooks/useToast';
import useAlerts from './hooks/useAlerts';
import useDevices from './hooks/useDevices';
import useVoipAudio from './hooks/useVoipAudio';
import Login from './components/Login';
import ChangePassword from './components/ChangePassword';
import UserManager from './components/UserManager';
import DeviceCard from './components/DeviceCard';
import ToastContainer from './components/ToastContainer';
import ConfirmModal from './components/ConfirmModal';
import EventsModal from './components/EventsModal';
import CallMonitorBar from './components/CallMonitorBar';
import CallsAnalytics from './components/CallsAnalytics';
import SettingsModal from './components/SettingsModal';
import TvMode from './components/TvMode';
import AgentsManager from './components/AgentsManager';
import RtspPopupModal from './components/RtspPopupModal';
import PartnerReportModal from './components/PartnerReportModal';
import ShiftHandoverModal from './components/ShiftHandoverModal';
import LicenseGate from './components/LicenseGate';
import VoipCenter from './components/VoipCenter';
import ErrorBoundary from './components/ErrorBoundary';
import VoipIncomingPopup from './components/VoipIncomingPopup';
import { CondoModal, DeviceModal, SipDiagModal } from './components/Modals';

function parseTimeMinutes(hhmm, fallbackMin) {
  if (typeof hhmm !== 'string') return fallbackMin;
  const m = hhmm.trim().match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return fallbackMin;
  return Number(m[1]) * 60 + Number(m[2]);
}

function isWithinRemoteSchedule(condo, now = new Date()) {
  if (!condo || !condo.hybrid_enabled) return true;
  const day = now.getDay(); // 0=Dom, 6=Sab
  if (condo.remote_weekends_24h && (day === 0 || day === 6)) return true;

  const startMin = parseTimeMinutes(condo.remote_start, 19 * 60);
  const endMin = parseTimeMinutes(condo.remote_end, 7 * 60);
  if (startMin === endMin) return true;

  const nowMin = now.getHours() * 60 + now.getMinutes();
  if (startMin < endMin) {
    return nowMin >= startMin && nowMin < endMin;
  }
  // Atravessa a meia-noite (ex: 19:00 até 07:00)
  return nowMin >= startMin || nowMin < endMin;
}

const EMPTY_LIST = [];
const NOOP_TOAST = () => {};

export default function App() {
  const { user, token, handleLogin, handleLogout, updateUser, updateToken } = useAuth();
  const { toasts, addToast, dismissToast } = useToast();
  const isVoipStandalone = new URLSearchParams(window.location.search).get('window') === 'voip';
  // Enquanto o usuário precisa trocar a senha (ou na janela dedicada VoIP), não carrega o painel de monitoramento
  const mustChangePassword = Boolean(user?.mustChangePassword);
  const {
    condos, devices, agents, partners, voipStatus, licenseInfo, setLicenseInfo, appSettings, dataLoaded, lastUpdatedAt, isLoading,
    activeCondoId, setActiveCondoId,
    viewMode, setViewMode,
    refreshDeviceStatus,
    handleCondoSave,
    handleDeleteCondo,
    handleDeviceSave,
    handleDeleteDevice,
    handleRebootDevice,
    handleSaveAgent,
    handleDeleteAgent,
    handleSetAgentState,
    handleRefreshAgent,
    handleSavePartner,
    handleDeletePartner,
    handleCheckGlobalVoip,
  } = useDevices(mustChangePassword || isVoipStandalone ? null : token, isVoipStandalone ? NOOP_TOAST : addToast);

  const {
    criticalAlerts, acknowledgedAlerts, silencedCondos,
    offlineVpns, offlineVoipServers, massOutage, suppressedCondoIds,
    acknowledgeAlert, toggleSilenceCondo,
  } = useAlerts(
    isVoipStandalone ? EMPTY_LIST : devices,
    isVoipStandalone ? EMPTY_LIST : condos,
    isVoipStandalone ? NOOP_TOAST : addToast,
    isVoipStandalone ? null : voipStatus
  );

  const [showCondoModal, setShowCondoModal] = useState(false);
  const [editingCondo, setEditingCondo] = useState(null);
  const [showDeviceModal, setShowDeviceModal] = useState(false);
  const [editingDevice, setEditingDevice] = useState(null);
  const [showEventsModal, setShowEventsModal] = useState(false);
  const [showPartnerReportModal, setShowPartnerReportModal] = useState(false);
  const [showHandoverModal, setShowHandoverModal] = useState(false);
  const [showSettingsModal, setShowSettingsModal] = useState(false);
  const [showChangePassword, setShowChangePassword] = useState(false);
  const [tvMode, setTvMode] = useState(false);
  const [confirmDialog, setConfirmDialog] = useState(null);
  const [sidebarOpen, setSidebarOpen] = useState(false);
  const [sidebarPinned, setSidebarPinned] = useState(() => localStorage.getItem('idpulse_sidebar_pinned') === 'true');
  const [sidebarHovered, setSidebarHovered] = useState(false);
  const [sipDiagDevice, setSipDiagDevice] = useState(null);
  const [sipDiagResult, setSipDiagResult] = useState(null);
  const [sipDiagLoading, setSipDiagLoading] = useState(false);
  const [searchTerm, setSearchTerm] = useState('');
  const [statusFilter, setStatusFilter] = useState('all');
  const [layoutMode, setLayoutMode] = useState(() => localStorage.getItem('idpulse_layout_mode') || 'cards');
  const [nowTick, setNowTick] = useState(() => Date.now());
  const [bootLicense, setBootLicense] = useState(null);
  const [videoPopups, setVideoPopups] = useState([]); // [{ deviceId, isAutoCall }] (max 3 lado a lado)

  const activeLicense = licenseInfo || bootLicense;
  const feat = activeLicense?.features || {};
  const hasFeat = (k) => feat[k] !== false;
  const canUseVoip = Boolean(user && (user.role === 'admin' || user.role === 'operator'));
  const voipEnabledForUser = Boolean(
    token && !mustChangePassword && canUseVoip && hasFeat('voip_center') && (!activeLicense?.enforced || activeLicense?.active)
  );
  const voipAudio = useVoipAudio({ enabled: voipEnabledForUser, token, isStandalone: isVoipStandalone });
  const voipRingingCount = (voipAudio.voipState?.calls || []).filter((c) => c.state === 'ringing').length;

  const openVoipStandaloneWindow = useCallback(() => {
    if (window.idpulse?.openVoipWindow) {
      window.idpulse.openVoipWindow();
      return;
    }
    const w = window.open(
      `${window.location.origin}/?window=voip`,
      'idpulse_voip_window',
      'width=980,height=660,resizable=yes,scrollbars=yes'
    );
    if (!w) {
      setViewMode('voip');
    } else {
      w.focus();
    }
  }, [setViewMode]);

  useEffect(() => {
    let cancelled = false;
    const fetchStatus = () => {
      api.get('/license/status')
        .then(({ data }) => {
          if (cancelled || !data?.license) return;
          const lic = data.license;
          setBootLicense(lic);
          setLicenseInfo(lic);
          if (lic.enforced) {
            const f = lic.features || {};
            if (f.sip_calls === false) setViewMode((v) => (v === 'calls' ? 'monitor' : v));
            if (f.voip_center === false) setViewMode((v) => (v === 'voip' ? 'monitor' : v));
            if (f.agents === false) setViewMode((v) => (v === 'agents' ? 'monitor' : v));
            if (f.tv_mode === false) setTvMode(false);
            if (f.partner_reports === false) setShowPartnerReportModal(false);
            if (f.handover === false) setShowHandoverModal(false);
            if (f.rtsp_popup === false) setVideoPopups([]);
          }
        })
        .catch(() => {});
    };
    fetchStatus();
    // Reconsulta a cada 15s para refletir privilégios/desbloqueios automaticamente
    const id = setInterval(fetchStatus, 15000);
    return () => {
      cancelled = true;
      clearInterval(id);
    };
  }, [setLicenseInfo, setViewMode]);
  const MAX_VIDEO_POPUPS = 3;
  const [updateState, setUpdateState] = useState({ status: 'idle', version: null, percent: 0, error: null });
  const [updateBannerDismissed, setUpdateBannerDismissed] = useState(false);

  useEffect(() => {
    const id = setInterval(() => setNowTick(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  useEffect(() => {
    if (!window.idpulse?.onUpdateState) return undefined;
    window.idpulse.getUpdateState?.().then((st) => {
      if (st) setUpdateState(st);
    }).catch(() => {});
    const unsub = window.idpulse.onUpdateState((st) => {
      if (st) {
        setUpdateState(st);
        if (st.status === 'downloaded' || st.status === 'downloading') {
          setUpdateBannerDismissed(false);
        }
      }
    });
    return unsub;
  }, []);
  const dismissedCallDevicesRef = useRef(new Set());
  const prevInCallIdsRef = useRef(new Set());
  const autoCloseTimersRef = useRef(new Map());

  const openVideoPopup = useCallback((deviceId, isAutoCall = false) => {
    const existingTimer = autoCloseTimersRef.current.get(deviceId);
    if (existingTimer) {
      clearTimeout(existingTimer);
      autoCloseTimersRef.current.delete(deviceId);
    }
    setVideoPopups((prev) => {
      const idx = prev.findIndex((p) => p.deviceId === deviceId);
      if (idx !== -1) {
        const updated = [...prev];
        updated[idx] = { deviceId, isAutoCall: isAutoCall || prev[idx].isAutoCall };
        return updated;
      }
      const next = [...prev, { deviceId, isAutoCall }];
      return next.length > MAX_VIDEO_POPUPS ? next.slice(next.length - MAX_VIDEO_POPUPS) : next;
    });
  }, []);

  // Pop-up automático de vídeo RTSP quando uma facial com rtsp_popup_enabled entra em chamada SIP (acumula até 3 lado a lado)
  const rtspAllowed = feat.rtsp_popup !== false;
  useEffect(() => {
    if (isVoipStandalone || viewMode === 'voip' || voipAudio.standaloneActiveElsewhere || !rtspAllowed) return;
    const currentInCall = new Set(devices.filter(d => d.in_call).map(d => d.id));

    // Limpa lista de "fechados manualmente" quando a ligação daquela facial termina
    for (const id of Array.from(dismissedCallDevicesRef.current)) {
      if (!currentInCall.has(id)) {
        dismissedCallDevicesRef.current.delete(id);
      }
    }

    // Detecta todas as novas ligações em faciais habilitadas respeitando horário híbrido do condomínio
    const newlyCallingList = devices.filter((d) => {
      if (
        d.type !== 'facial' ||
        !d.rtsp_popup_enabled ||
        !d.in_call ||
        prevInCallIdsRef.current.has(d.id) ||
        dismissedCallDevicesRef.current.has(d.id)
      ) {
        return false;
      }
      const condo = condos.find(c => c.id === d.condo_id);
      return isWithinRemoteSchedule(condo);
    });

    if (newlyCallingList.length > 0) {
      newlyCallingList.forEach((d) => openVideoPopup(d.id, true));
    }

    prevInCallIdsRef.current = currentInCall;
  }, [isVoipStandalone, viewMode, voipAudio.standaloneActiveElsewhere, devices, condos, openVideoPopup, rtspAllowed]);

  // Auto-fechamento rápido (~1,5s): enquanto houver pop-up aberto por chamada, consulta apenas os 1-3 aparelhos ativos
  const autoPopupIdsKey = videoPopups
    .filter((p) => p.isAutoCall)
    .map((p) => p.deviceId)
    .sort((a, b) => a - b)
    .join(',');

  useEffect(() => {
    if (!token || !autoPopupIdsKey) return undefined;
    const autoIds = autoPopupIdsKey.split(',').map(Number).filter((n) => n > 0);
    if (autoIds.length === 0) return undefined;

    let cancelled = false;
    let inFlight = false;

    const pollLiveCall = async () => {
      if (cancelled || inFlight) return;
      inFlight = true;
      try {
        const { data } = await api.get('/calls/live-check', {
          params: { ids: autoIds.join(',') },
        });
        if (cancelled || !Array.isArray(data?.activeIds)) return;
        const stillActive = new Set(data.activeIds.map(Number));
        const endedIds = autoIds.filter((id) => !stillActive.has(id));
        if (endedIds.length > 0) {
          endedIds.forEach((id) => {
            const t = autoCloseTimersRef.current.get(id);
            if (t) {
              clearTimeout(t);
              autoCloseTimersRef.current.delete(id);
            }
          });
          setVideoPopups((curr) =>
            curr.filter((p) => !(p.isAutoCall && endedIds.includes(p.deviceId)))
          );
        }
      } catch {
        // Silencia erros transitórios para não fechar o vídeo indevidamente
      } finally {
        inFlight = false;
      }
    };

    const timer = setInterval(pollLiveCall, 1500);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
  }, [token, autoPopupIdsKey]);

  // Auto-fechamento individual (fallback pelo estado principal de devices): fecha 300ms após a ligação encerrar
  useEffect(() => {
    const activeIds = new Set(videoPopups.map((p) => p.deviceId));
    for (const [id, timerId] of autoCloseTimersRef.current.entries()) {
      if (!activeIds.has(id)) {
        clearTimeout(timerId);
        autoCloseTimersRef.current.delete(id);
      }
    }

    for (const popup of videoPopups) {
      if (!popup.isAutoCall) continue;
      const dev = devices.find((d) => d.id === popup.deviceId);
      const stillInCall = Boolean(dev && dev.in_call);

      if (stillInCall) {
        const t = autoCloseTimersRef.current.get(popup.deviceId);
        if (t) {
          clearTimeout(t);
          autoCloseTimersRef.current.delete(popup.deviceId);
        }
      } else if (!autoCloseTimersRef.current.has(popup.deviceId)) {
        const targetId = popup.deviceId;
        const t = setTimeout(() => {
          autoCloseTimersRef.current.delete(targetId);
          setVideoPopups((curr) => curr.filter((p) => !(p.deviceId === targetId && p.isAutoCall)));
        }, 300);
        autoCloseTimersRef.current.set(targetId, t);
      }
    }
  }, [devices, videoPopups]);

  useEffect(() => {
    const timers = autoCloseTimersRef.current;
    return () => {
      for (const t of timers.values()) clearTimeout(t);
      timers.clear();
    };
  }, []);

  // Sincroniza os dados do usuário com o servidor ao abrir (ex.: troca de senha exigida após atualização)
  useEffect(() => {
    if (!token) return;
    let cancelled = false;
    api.get('/me')
      .then(({ data }) => { if (!cancelled && data?.user) updateUser(data.user); })
      .catch((err) => {
        if (!cancelled && err.response?.status === 401) {
          handleLogout();
        }
      });
    return () => { cancelled = true; };
  }, [token, updateUser, handleLogout]);

  const handleCloseVideoPopup = useCallback((deviceId) => {
    const dev = devices.find(d => d.id === deviceId);
    if (dev?.in_call) {
      dismissedCallDevicesRef.current.add(dev.id);
    }
    const t = autoCloseTimersRef.current.get(deviceId);
    if (t) {
      clearTimeout(t);
      autoCloseTimersRef.current.delete(deviceId);
    }
    setVideoPopups((prev) => prev.filter((p) => p.deviceId !== deviceId));
  }, [devices]);

  const handleSipDiag = async (device) => {
    setSipDiagDevice(device);
    setSipDiagLoading(true);
    setSipDiagResult(null);
    try {
      const { data } = await api.post(`/devices/${device.id}/sip-diag`);
      setSipDiagResult(data);
    } catch (err) {
      setSipDiagResult({ success: false, step: "request", error: err.message });
    }
    setSipDiagLoading(false);
  };

  if (activeLicense?.enforced && !activeLicense?.active) {
    return (
      <LicenseGate
        license={activeLicense}
        onUpdated={(next) => {
          setBootLicense(next);
          setLicenseInfo(next);
          if (next?.active) window.location.reload();
        }}
      />
    );
  }
  if (!user || !token) return <Login onLogin={handleLogin} />;
  if (mustChangePassword) {
    return (
      <ChangePassword
        user={user}
        onDone={(u, newToken) => {
          updateUser(u);
          updateToken(newToken);
        }}
        onLogout={handleLogout}
      />
    );
  }
  if (showChangePassword) {
    return (
      <ChangePassword
        user={user}
        onDone={(u, newToken) => {
          updateUser(u);
          updateToken(newToken);
          setShowChangePassword(false);
          addToast('online', 'Senha alterada com sucesso!');
        }}
        onCancel={() => setShowChangePassword(false)}
      />
    );
  }
  if (tvMode) {
    return (
      <TvMode
        devices={devices}
        condos={condos}
        agents={agents}
        companyName={appSettings.companyName}
        concurrentThreshold={appSettings.concurrentAlertThreshold}
        onExit={() => {
          setTvMode(false);
          if (document.fullscreenElement) {
            document.exitFullscreen().catch(() => {});
          }
        }}
      />
    );
  }

  const deviceSeverity = (d) => {
    if (d.type === 'vpn' && d.status === 'offline') return 0;
    if (d.status === 'offline') return 1;
    if (d.sip_enabled && d.sip_registered === false) return 2;
    return 3;
  };

  const condoHealth = (cId) => {
    const list = devices.filter(d => d.condo_id === cId);
    if (list.some(d => d.type === 'vpn' && d.status === 'offline')) return 'vpn-offline';
    if (list.some(d => d.status === 'offline' || (d.sip_enabled && d.sip_registered === false))) return 'offline';
    return 'ok';
  };

  const activeCondo = condos.find(c => c.id === activeCondoId);
  const condoDevices = activeCondoId
    ? devices.filter(d => d.condo_id === activeCondoId)
    : devices;
  const normalizedSearch = searchTerm.trim().toLowerCase();
  const filteredDevices = condoDevices
    .filter(d => {
      if (statusFilter === 'online' && d.status !== 'online') return false;
      if (statusFilter === 'offline' && !(d.status === 'offline' || (d.sip_enabled && d.sip_registered === false))) return false;
      if (statusFilter === 'vpn' && d.type !== 'vpn') return false;
      if (statusFilter === 'voip' && d.type !== 'voip') return false;
      if (statusFilter === 'nvr' && d.type !== 'nvr') return false;
      if (normalizedSearch) {
        const condoName = (condos.find(c => c.id === d.condo_id)?.name || '').toLowerCase();
        const match =
          (d.name || '').toLowerCase().includes(normalizedSearch) ||
          (d.ip || '').toLowerCase().includes(normalizedSearch) ||
          condoName.includes(normalizedSearch);
        if (!match) return false;
      }
      return true;
    })
    .sort((a, b) => deviceSeverity(a) - deviceSeverity(b));
  const deviceCount = (cId) => devices.filter(d => d.condo_id === cId).length;

  const onlineCount = devices.filter(d => d.status === 'online').length;
  const offlineCount = devices.filter(d => d.status === 'offline').length;
  const criticalCount = Object.keys(criticalAlerts).length;

  const nav = (action) => { action(); setSidebarOpen(false); };

  const handleToastClick = (condoId, deviceId) => {
    setViewMode('monitor');
    setActiveCondoId(condoId);
    setTimeout(() => {
      const el = document.getElementById(`device-card-${deviceId}`);
      if (el) {
        el.scrollIntoView({ behavior: 'smooth', block: 'center' });
        // Optional: add a temporary highlight class to the element
        el.classList.add('highlight-pulse');
        setTimeout(() => el.classList.remove('highlight-pulse'), 2000);
      }
    }, 100); // give time for the list to render
  };

  const uniquePartners = (() => {
    const map = new Map();
    partners.forEach((p) => {
      const clean = String(p.name || '').trim().replace(/\s+/g, ' ');
      if (clean) map.set(clean.toLowerCase(), clean);
    });
    condos.forEach((c) => {
      const clean = String(c.partner || '').trim().replace(/\s+/g, ' ');
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!map.has(key)) map.set(key, clean);
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  })();

  // Modo janela dedicada da Central VoIP (?window=voip) — ajusta 100% ao tamanho da janela
  if (isVoipStandalone) {
    if (!canUseVoip || !hasFeat('voip_center')) {
      return (
        <div className="voip-standalone-root" style={{ display: 'flex', alignItems: 'center', justifyContent: 'center' }}>
          <div className="voip-panel" style={{ maxWidth: 420, textAlign: 'center' }}>
            <strong>Acesso restrito à Central VoIP</strong>
            <span style={{ fontSize: '0.82rem', color: 'var(--muted)' }}>
              {!canUseVoip
                ? 'Apenas Administradores e Operadores podem acessar a Central VoIP.'
                : 'Ative o privilégio Central VoIP na sua licença para utilizar este módulo.'}
            </span>
          </div>
        </div>
      );
    }
    return (
      <div className="voip-standalone-root">
        <ErrorBoundary label="a Central VoIP">
          <VoipCenter
            {...voipAudio}
            role={user.role}
            addToast={addToast}
            token={token}
            condos={condos}
          />
        </ErrorBoundary>
        <VoipIncomingPopup
          voipState={voipAudio.voipState}
          setVoipState={voipAudio.setVoipState}
          isVoipView={true}
          onOpenVoip={() => (window.idpulse?.openVoipWindow ? window.idpulse.openVoipWindow() : window.focus())}
          addToast={addToast}
        />
        <ToastContainer toasts={toasts} onDismiss={dismissToast} />
      </div>
    );
  }

  return (
    <div className="app-container">
      {confirmDialog && (
        <ConfirmModal
          message={confirmDialog.message}
          onCancel={() => setConfirmDialog(null)}
          onConfirm={async () => {
            const action = confirmDialog.action;
            setConfirmDialog(null);
            await action();
          }}
        />
      )}

      <button className="sidebar-toggle" onClick={() => setSidebarOpen(!sidebarOpen)}>
        <Menu size={18} />
      </button>
      <div className={`sidebar-backdrop ${sidebarOpen ? 'show' : ''}`} onClick={() => setSidebarOpen(false)} />

      {!sidebarPinned && (
        <div
          className="sidebar-hover-zone"
          onMouseEnter={() => setSidebarHovered(true)}
          title="Passe o mouse para abrir o menu lateral"
        >
          <span className="sidebar-hover-pill" />
        </div>
      )}

      <aside
        className={`sidebar ${sidebarOpen ? 'open' : ''} ${!sidebarPinned ? 'is-auto-hide' : ''} ${sidebarHovered ? 'is-hovered' : ''}`}
        onMouseEnter={() => setSidebarHovered(true)}
        onMouseLeave={() => setSidebarHovered(false)}
      >
        <div className="sidebar-header">
          <div className="sidebar-logo">
            <div className="sidebar-logo-icon"><Activity size={16} /></div>
            ID Pulse
            <span className="version-tag">v{import.meta.env.VITE_APP_VERSION}</span>
            <button
              type="button"
              className={`sidebar-pin-btn ${sidebarPinned ? 'is-pinned' : ''}`}
              onClick={() => {
                setSidebarPinned((prev) => {
                  const next = !prev;
                  localStorage.setItem('idpulse_sidebar_pinned', String(next));
                  if (!next) setSidebarHovered(false);
                  return next;
                });
              }}
              title={sidebarPinned ? 'Recolher menu automaticamente' : 'Fixar menu lateral aberto'}
            >
              {sidebarPinned ? <PinOff size={13} /> : <Pin size={13} />}
            </button>
          </div>
        </div>

        <div className="sidebar-nav">
          <div className="nav-section-label">Menu Principal</div>
          <ul className="condo-list" style={{ marginBottom: '1.25rem' }}>
            <li
              className={`condo-item ${viewMode === 'monitor' && !activeCondoId ? 'active' : ''}`}
              onClick={() => nav(() => { setViewMode('monitor'); setActiveCondoId(null); })}
            >
              <div className="condo-item-inner"><Globe size={14} /> Visão Geral</div>
              <span className="condo-count">{devices.length}</span>
            </li>
            {user.role === 'admin' && (
              <li
                className={`condo-item ${viewMode === 'users' ? 'active' : ''}`}
                onClick={() => nav(() => setViewMode('users'))}
              >
                <div className="condo-item-inner"><UserSquare2 size={14} /> Funcionários</div>
              </li>
            )}
            {canUseVoip && hasFeat('voip_center') && (
              <li
                className={`condo-item ${viewMode === 'voip' ? 'active' : ''}`}
                onClick={() => nav(() => openVoipStandaloneWindow())}
                title="Abre a Central VoIP em uma janela própria redimensionável"
              >
                <div className="condo-item-inner"><Phone size={14} /> Central VoIP</div>
                {voipRingingCount > 0 && (
                  <span className="condo-count" style={{ background: '#f59e0b', color: '#000', fontWeight: 700 }}>
                    {voipRingingCount}
                  </span>
                )}
              </li>
            )}
            {hasFeat('sip_calls') && (
              <li
                className={`condo-item ${viewMode === 'calls' ? 'active' : ''}`}
                onClick={() => nav(() => setViewMode('calls'))}
              >
                <div className="condo-item-inner"><PhoneCall size={14} /> Picos das Faciais</div>
              </li>
            )}
            {hasFeat('agents') && (
              <li
                className={`condo-item ${viewMode === 'agents' ? 'active' : ''}`}
                onClick={() => nav(() => setViewMode('agents'))}
              >
                <div className="condo-item-inner"><Headphones size={14} /> Mesas / Agentes</div>
                {agents.length > 0 && <span className="condo-count">{agents.length}</span>}
              </li>
            )}
            {hasFeat('partner_reports') && (
              <li className="condo-item" onClick={() => nav(() => setShowPartnerReportModal(true))}>
                <div className="condo-item-inner"><ClipboardCheck size={14} /> Relatório Parceiros</div>
              </li>
            )}
            {hasFeat('handover') && (
              <li className="condo-item" onClick={() => nav(() => setShowHandoverModal(true))}>
                <div className="condo-item-inner"><ClipboardList size={14} /> Passagem de Plantão</div>
              </li>
            )}
            <li className="condo-item" onClick={() => nav(() => setShowEventsModal(true))}>
              <div className="condo-item-inner"><FileText size={14} /> Histórico (Logs)</div>
            </li>
            {user.role === 'admin' && (
              <li className="condo-item" onClick={() => nav(() => setShowSettingsModal(true))}>
                <div className="condo-item-inner"><Settings size={14} /> Configurações</div>
              </li>
            )}
          </ul>

          <div className="nav-section-label">Condomínios</div>
          <ul className="condo-list">
            {condos.map(c => {
              const health = condoHealth(c.id);
              return (
                <li
                  key={c.id}
                  className={`condo-item ${viewMode === 'monitor' && activeCondoId === c.id ? 'active' : ''} ${health === 'vpn-offline' ? 'condo-vpn-alert' : ''}`}
                  onClick={() => nav(() => { setViewMode('monitor'); setActiveCondoId(c.id); })}
                >
                  <div className="condo-item-inner">
                    {health === 'vpn-offline' ? (
                      <ShieldAlert size={14} color="#fbbf24" />
                    ) : (
                      <Building2 size={14} />
                    )}
                    <span>{c.name}</span>
                    {health === 'offline' && <span className="condo-alert-dot" title="Aparelho offline" />}
                  </div>
                  <span className="condo-count">{deviceCount(c.id)}</span>
                </li>
              );
            })}
          </ul>
        </div>

        {user.role === 'admin' && (
          <div className="sidebar-footer">
            <button
              className="primary-btn"
              style={{ width: '100%', justifyContent: 'center' }}
              onClick={() => { setShowCondoModal(true); setSidebarOpen(false); }}
            >
              <Plus size={14} /> Adicionar Local
            </button>
          </div>
        )}
      </aside>

      <main className="main-content">
        <header className="header">
          <div className="header-left">
            <div>
              <h2>
                {viewMode === 'users'
                  ? 'Gerenciar Funcionários'
                  : viewMode === 'calls'
                    ? 'Picos das Faciais'
                    : viewMode === 'agents'
                      ? 'Mesas de Atendimento (TIP 125i)'
                      : activeCondo
                        ? activeCondo.name
                        : 'Visão Global'}
              </h2>
              <p>
                {viewMode === 'users'
                  ? 'Adicione e gerencie o acesso ao sistema.'
                  : viewMode === 'calls'
                    ? 'Frequência de ligações por hora e demanda por condomínio.'
                    : viewMode === 'agents'
                      ? 'Monitore os telefones IP Intelbras TIP 125i e o status de turno das mesas.'
                      : activeCondo
                        ? `Localização: ${activeCondo.city || 'Não definida'}`
                        : 'Monitoramento consolidado de todas as localidades.'}
              </p>
            </div>
          </div>
          <div className="header-right">
            {viewMode !== 'users' && (
              <div className="header-stats">
                {lastUpdatedAt && (
                  <div className="hstat hstat-live" title="Painel conectado em tempo real">
                    <span className="live-pulse-dot" />
                    <span className="hstat-lbl">
                      Ao vivo • há {Math.max(0, Math.floor((nowTick - lastUpdatedAt) / 1000))}s
                    </span>
                  </div>
                )}
                {voipStatus?.enabled && (
                  <button
                    type="button"
                    className={`hstat hstat-voip ${voipStatus.status === 'offline' ? 'is-off' : 'is-ok'}`}
                    onClick={handleCheckGlobalVoip}
                    title={`Servidor VoIP Global: ${voipStatus.host}:${voipStatus.port} — Clique para testar agora`}
                  >
                    <Radio size={12} />
                    <span className="hstat-val">
                      {voipStatus.status === 'offline'
                        ? 'OFF'
                        : voipStatus.latency != null
                          ? `${voipStatus.latency}ms`
                          : 'OK'}
                    </span>
                    <span className="hstat-lbl">VoIP</span>
                  </button>
                )}
                <div className="hstat">
                  <Server size={12} />
                  <span className="hstat-val">{devices.length}</span>
                  <span className="hstat-lbl">Total</span>
                </div>
                <div className="hstat hstat-online">
                  <Wifi size={12} />
                  <span className="hstat-val">{onlineCount}</span>
                  <span className="hstat-lbl">Online</span>
                </div>
                <div className="hstat hstat-offline">
                  <WifiOff size={12} />
                  <span className="hstat-val">{offlineCount}</span>
                  <span className="hstat-lbl">Offline</span>
                </div>
                {criticalCount > 0 && (
                  <div className="hstat hstat-critical">
                    <AlertTriangle size={12} />
                    <span className="hstat-val">{criticalCount}</span>
                    <span className="hstat-lbl">Crítico{criticalCount > 1 ? 's' : ''}</span>
                  </div>
                )}
              </div>
            )}
            <div style={{
              display: 'flex', alignItems: 'center', gap: '0.75rem',
              borderLeft: viewMode !== 'users' ? '1px solid var(--border)' : 'none',
              paddingLeft: viewMode !== 'users' ? '1rem' : '0',
            }}>
              <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'flex-end' }}>
                <span style={{ fontSize: '0.875rem', fontWeight: 600, color: 'var(--text)' }}>{user.username}</span>
                <span style={{ fontSize: '0.7rem', color: 'var(--muted)', textTransform: 'uppercase' }}>{user.role}</span>
              </div>
              {hasFeat('tv_mode') && (
                <button
                  className="icon-btn"
                  onClick={() => {
                    setTvMode(true);
                    document.documentElement.requestFullscreen?.().catch(() => {});
                  }}
                  title="Modo TV / Videowall (Tela Cheia)"
                >
                  <Tv size={15} />
                </button>
              )}
              <button className="icon-btn" onClick={() => setShowChangePassword(true)} title="Trocar senha">
                <KeyRound size={15} />
              </button>
              <button className="icon-btn" onClick={handleLogout} title="Sair">
                <LogOut size={16} />
              </button>
            </div>
          </div>
        </header>

        {activeLicense?.status === 'warning' && (
          <div style={{
            display: 'flex',
            alignItems: 'center',
            justifyContent: 'space-between',
            gap: '0.75rem',
            padding: '0.6rem 1rem',
            marginBottom: '0.85rem',
            borderRadius: 'var(--radius-sm)',
            background: 'rgba(245, 158, 11, 0.14)',
            border: '1px solid rgba(245, 158, 11, 0.45)',
            color: '#fbbf24',
            fontSize: '0.82rem',
          }}>
            <span style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem' }}>
              <AlertTriangle size={15} />
              <strong>Aviso da Licença:</strong> {activeLicense.message || 'Regularize sua licença junto ao suporte.'}
            </span>
          </div>
        )}

        {!updateBannerDismissed && (updateState.status === 'downloading' || updateState.status === 'downloaded') && (
          <div className="update-banner">
            <div className="update-banner-left">
              <RefreshCw size={15} className={updateState.status === 'downloading' ? 'spin' : ''} />
              <span>
                {updateState.status === 'downloading'
                  ? `Baixando atualização ID Pulse v${updateState.version || ''} (${updateState.percent || 0}%)...`
                  : `Nova versão ID Pulse v${updateState.version || ''} pronta para instalar!`}
              </span>
            </div>
            <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
              {updateState.status === 'downloaded' && (
                <button
                  type="button"
                  className="primary-btn"
                  style={{ padding: '0.32rem 0.75rem', fontSize: '0.78rem' }}
                  onClick={() => window.idpulse?.installUpdate?.()}
                >
                  Reiniciar e Atualizar Agora
                </button>
              )}
              <button
                type="button"
                className="secondary-btn"
                style={{ padding: '0.3rem 0.6rem', fontSize: '0.74rem' }}
                onClick={() => setUpdateBannerDismissed(true)}
              >
                Depois
              </button>
            </div>
          </div>
        )}

        {massOutage?.isBaseNetworkOutage && (
          <div className="vpn-banner mass-base-banner">
            <div className="vpn-banner-title">
              <AlertTriangle size={16} />
              <span>
                QUEDA GERAL DE REDE / BASE DETECTADA ({massOutage.offlineNetCondosCount} condomínios • {massOutage.offlineVpnsCount} VPNs offline)
              </span>
            </div>
            <span style={{ fontSize: '0.78rem', color: '#fecaca', fontWeight: 600 }}>
              Verifique o link de internet, roteador ou MikroTik da Base de Operações!
            </span>
          </div>
        )}

        {massOutage?.isMassVoipOnlyOutage && (
          <div className="vpn-banner voip-banner">
            <div className="vpn-banner-title">
              <Radio size={16} />
              <span>
                QUEDA GERAL DE VOIP / SIP ({massOutage.sipOnlyCondosCount} condomínios • {massOutage.sipOnlyCount} faciais sem registro SIP)
              </span>
            </div>
            <span style={{ fontSize: '0.78rem', color: '#f5d0fe', fontWeight: 600 }}>
              VPNs e acesso HTTP estão normais — verifique o Servidor VoIP / PABX em Nuvem!
            </span>
          </div>
        )}

        {(voipStatus?.enabled && voipStatus?.status === 'offline' || offlineVoipServers.length > 0) && (
          <div className="vpn-banner voip-banner">
            <div className="vpn-banner-title">
              <Radio size={16} />
              <span>SERVIDOR VOIP / PABX EM NUVEM SEM RESPOSTA</span>
            </div>
            <div className="vpn-banner-list">
              {voipStatus?.enabled && voipStatus?.status === 'offline' && (
                <button
                  type="button"
                  className="vpn-banner-chip"
                  onClick={handleCheckGlobalVoip}
                  title="Clique para testar novamente agora"
                >
                  <strong>Servidor VoIP Global</strong> ({voipStatus.host}:{voipStatus.port})
                  <span className="vpn-banner-time">• Testar agora</span>
                </button>
              )}
              {offlineVoipServers.map(v => (
                <button
                  key={v.id}
                  type="button"
                  className="vpn-banner-chip"
                  onClick={() => handleToastClick(v.condo_id, v.id)}
                >
                  <strong>{v.name}</strong> ({v.ip}:{v.port || '5060'})
                  {v.offlineSeconds > 0 && <span className="vpn-banner-time">há {v.offlineSeconds}s</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        {offlineVpns.length > 0 && (
          <div className="vpn-banner">
            <div className="vpn-banner-title">
              <ShieldAlert size={16} />
              <span>
                {offlineVpns.length === 1
                  ? 'VPN OFFLINE DETECTADA'
                  : `${offlineVpns.length} VPNS OFFLINE DETECTADAS`}
              </span>
            </div>
            <div className="vpn-banner-list">
              {offlineVpns.map(v => (
                <button
                  key={v.id}
                  type="button"
                  className="vpn-banner-chip"
                  onClick={() => handleToastClick(v.condo_id, v.id)}
                >
                  <strong>{v.condoName}</strong> — {v.name} ({v.ip})
                  {v.affectedCount > 0 && (
                    <span className="vpn-banner-impact">• {v.affectedCount} ap.</span>
                  )}
                  {v.offlineSeconds > 0 && <span className="vpn-banner-time">há {v.offlineSeconds}s</span>}
                </button>
              ))}
            </div>
          </div>
        )}

        <div key={`${viewMode}-${activeCondoId || 'all'}`} className="grid-container motion-stage-in">
          {viewMode === 'voip' && canUseVoip && hasFeat('voip_center') ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <ErrorBoundary label="a Central VoIP">
                <VoipCenter
                  {...voipAudio}
                  role={user.role}
                  addToast={addToast}
                  token={token}
                  condos={condos}
                />
              </ErrorBoundary>
            </div>
          ) : viewMode === 'users' ? (
            <div style={{ gridColumn: '1 / -1' }}><UserManager /></div>
          ) : viewMode === 'calls' ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <CallsAnalytics
                condos={condos}
                concurrentThreshold={appSettings.concurrentAlertThreshold}
              />
            </div>
          ) : viewMode === 'agents' ? (
            <div style={{ gridColumn: '1 / -1' }}>
              <AgentsManager
                agents={agents}
                role={user.role}
                onSaveAgent={handleSaveAgent}
                onDeleteAgent={handleDeleteAgent}
                onSetAgentState={handleSetAgentState}
                onRefreshAgent={handleRefreshAgent}
              />
            </div>
          ) : (
            <>
              <div style={{ gridColumn: '1 / -1' }}>
                <CallMonitorBar
                  activeCondoId={activeCondoId}
                  onOpenFullReport={() => setViewMode('calls')}
                  concurrentThreshold={appSettings.concurrentAlertThreshold}
                />
              </div>

              <div className="filter-bar">
                <div className="filter-search">
                  <Search size={14} />
                  <input
                    type="text"
                    placeholder="Buscar por nome, IP ou condomínio..."
                    value={searchTerm}
                    onChange={(e) => setSearchTerm(e.target.value)}
                  />
                </div>
                <div className="filter-chips">
                  {[
                    { id: 'all', label: 'Todos' },
                    { id: 'online', label: 'Online' },
                    { id: 'offline', label: 'Offline' },
                    { id: 'vpn', label: 'VPN' },
                    { id: 'nvr', label: 'NVR / DVR' },
                  ].map(f => (
                    <button
                      key={f.id}
                      type="button"
                      className={`filter-chip ${statusFilter === f.id ? 'active' : ''}`}
                      onClick={() => setStatusFilter(f.id)}
                    >
                      {f.label}
                    </button>
                  ))}
                  <div className="layout-toggle-group" role="group" aria-label="Modo de visualização">
                    <button
                      type="button"
                      className={`layout-toggle-btn ${layoutMode === 'cards' ? 'active' : ''}`}
                      onClick={() => { setLayoutMode('cards'); localStorage.setItem('idpulse_layout_mode', 'cards'); }}
                      title="Visualização em Cards"
                    >
                      <LayoutGrid size={13} />
                    </button>
                    <button
                      type="button"
                      className={`layout-toggle-btn ${layoutMode === 'list' ? 'active' : ''}`}
                      onClick={() => { setLayoutMode('list'); localStorage.setItem('idpulse_layout_mode', 'list'); }}
                      title="Visualização em Lista Compacta"
                    >
                      <List size={13} />
                    </button>
                  </div>
                </div>
              </div>

              {activeCondo && (
                <div style={{
                  gridColumn: '1 / -1', display: 'flex', flexWrap: 'wrap',
                  justifyContent: 'space-between', alignItems: 'center', gap: '0.75rem', marginBottom: '0.5rem',
                }}>
                  <div style={{ flex: 1, minWidth: '220px', display: 'flex', flexDirection: 'column', gap: '0.4rem' }}>
                    {Boolean(activeCondo.hybrid_enabled) && (() => {
                      const inRemote = isWithinRemoteSchedule(activeCondo);
                      return (
                        <div className={`condo-hybrid-badge ${inRemote ? 'is-remote' : 'is-physical'}`}>
                          <Clock size={12} />
                          <span>
                            Híbrido • Remota {activeCondo.remote_start || '19:00'}–{activeCondo.remote_end || '07:00'}
                            {activeCondo.remote_weekends_24h ? ' (Fim de semana 24h)' : ''}
                          </span>
                          <span className="condo-hybrid-pill">
                            {inRemote ? 'Pop-up ativo' : 'Turno físico (pop-up pausado)'}
                          </span>
                        </div>
                      );
                    })()}
                    {activeCondo.notes && (
                      <div className="condo-notes-box">{activeCondo.notes}</div>
                    )}
                  </div>
                  <div style={{ display: 'flex', gap: '0.65rem', alignItems: 'center' }}>
                    <button
                      className="secondary-btn"
                      onClick={() => toggleSilenceCondo(activeCondo.id)}
                      title="Silenciar alertas de áudio deste local"
                    >
                      {silencedCondos.includes(activeCondo.id)
                        ? <VolumeX size={16} color="var(--offline)" />
                        : <Volume2 size={16} />}
                      {silencedCondos.includes(activeCondo.id) ? 'Silenciado' : 'Silenciar Alarmes'}
                    </button>
                    {user.role === 'admin' && (
                      <>
                        <button
                          className="icon-btn"
                          onClick={() => setEditingCondo(activeCondo)}
                          title="Editar Condomínio / Observações"
                        >
                          <Pencil size={15} />
                        </button>
                        <button className="primary-btn" onClick={() => setShowDeviceModal(true)}>
                          <Plus size={16} /> Adicionar Aparelho
                        </button>
                        <button
                          className="icon-btn danger"
                          onClick={() => setConfirmDialog({
                            message: 'Tem certeza que deseja excluir este condomínio e todos os seus dispositivos?',
                            action: handleDeleteCondo(activeCondo.id),
                          })}
                          title="Excluir Condomínio"
                        >
                          <Trash size={16} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              )}

              {!dataLoaded ? (
                <div className="empty-state">
                  <div className="empty-state-icon"><RefreshCw size={28} className="spin" /></div>
                  <h3>Carregando...</h3>
                </div>
              ) : filteredDevices.length === 0 ? (
                <div className="empty-state">
                  <div className="empty-state-icon"><Server size={28} /></div>
                  <h3>{activeCondoId ? 'Condomínio sem aparelhos' : 'Nenhum aparelho cadastrado'}</h3>
                  <p>
                    {activeCondoId
                      ? 'Clique no botão acima para adicionar faciais ou controladores de acesso a este local.'
                      : 'Adicione um local e cadastre dispositivos para iniciar o monitoramento.'}
                  </p>
                </div>
              ) : layoutMode === 'list' ? (
                <div className="device-list-wrap">
                  {filteredDevices.map(d => {
                    const condo = condos.find(c => c.id === d.condo_id);
                    return (
                      <DeviceCard
                        key={d.id}
                        compact
                        device={d}
                        condoName={condo?.name || ''}
                        isLoading={!!isLoading[d.id]}
                        onRefresh={refreshDeviceStatus}
                        onDelete={(id) => setConfirmDialog({
                          message: 'Tem certeza que deseja remover este dispositivo?',
                          action: handleDeleteDevice(id),
                        })}
                        onEdit={setEditingDevice}
                        onOpenVideo={hasFeat('rtsp_popup') ? (dev) => openVideoPopup(dev.id, Boolean(dev.in_call)) : undefined}
                        onReboot={(dev) => setConfirmDialog({
                          message: `Tem certeza que deseja reiniciar remotamente "${dev.name}" (${dev.ip}:${dev.port})?`,
                          action: handleRebootDevice(dev),
                        })}
                        isCritical={!!criticalAlerts[d.id]}
                        offlineSeconds={criticalAlerts[d.id] || 0}
                        isAcknowledged={!!acknowledgedAlerts[d.id]}
                        onAcknowledge={acknowledgeAlert}
                        role={user.role}
                        onSipDiag={handleSipDiag}
                        vpnOfflineForCondo={suppressedCondoIds.has(d.condo_id)}
                        highLatencyMs={appSettings.highLatencyMs}
                      />
                    );
                  })}
                </div>
              ) : (
                filteredDevices.map(d => {
                  const condo = condos.find(c => c.id === d.condo_id);
                  return (
                    <DeviceCard
                      key={d.id}
                      device={d}
                      condoName={condo?.name || ''}
                      isLoading={!!isLoading[d.id]}
                      onRefresh={refreshDeviceStatus}
                      onDelete={(id) => setConfirmDialog({
                        message: 'Tem certeza que deseja remover este dispositivo?',
                        action: handleDeleteDevice(id),
                      })}
                      onEdit={setEditingDevice}
                      onOpenVideo={hasFeat('rtsp_popup') ? (dev) => openVideoPopup(dev.id, Boolean(dev.in_call)) : undefined}
                      onReboot={(dev) => setConfirmDialog({
                        message: `Tem certeza que deseja reiniciar remotamente "${dev.name}" (${dev.ip}:${dev.port})?`,
                        action: handleRebootDevice(dev),
                      })}
                      isCritical={!!criticalAlerts[d.id]}
                      offlineSeconds={criticalAlerts[d.id] || 0}
                      isAcknowledged={!!acknowledgedAlerts[d.id]}
                      onAcknowledge={acknowledgeAlert}
                      role={user.role}
                      onSipDiag={handleSipDiag}
                      vpnOfflineForCondo={suppressedCondoIds.has(d.condo_id)}
                      highLatencyMs={appSettings.highLatencyMs}
                    />
                  );
                })
              )}
            </>
          )}
        </div>
      </main>

      {showCondoModal && (
        <CondoModal
          existingPartners={uniquePartners}
          onClose={() => setShowCondoModal(false)}
          onSave={async (f) => {
            try { await handleCondoSave(f); } catch (e) { console.error(e); return; }
            setShowCondoModal(false);
          }}
        />
      )}
      {editingCondo && (
        <CondoModal
          condo={editingCondo}
          existingPartners={uniquePartners}
          onClose={() => setEditingCondo(null)}
          onSave={async (f) => {
            try { await handleCondoSave(f); } catch (e) { console.error(e); return; }
            setEditingCondo(null);
          }}
        />
      )}
      {editingDevice && (
        <DeviceModal
          device={editingDevice}
          activeCondoId={activeCondoId}
          onClose={() => setEditingDevice(null)}
          onSave={async (f) => {
            try { await handleDeviceSave(f); } catch (e) { console.error(e); return; }
            setEditingDevice(null);
          }}
        />
      )}
      {showDeviceModal && (
        <DeviceModal
          activeCondoId={activeCondoId}
          onClose={() => setShowDeviceModal(false)}
          onSave={async (f) => {
            try { await handleDeviceSave(f); } catch (e) { console.error(e); return; }
            setShowDeviceModal(false);
          }}
        />
      )}
      {showEventsModal && (
        <EventsModal onClose={() => setShowEventsModal(false)} role={user.role} condos={condos} />
      )}
      {showPartnerReportModal && (
        <PartnerReportModal
          condos={condos}
          partnersList={partners}
          role={user.role}
          companyName={appSettings.companyName}
          onSavePartner={handleSavePartner}
          onDeletePartner={handleDeletePartner}
          onClose={() => setShowPartnerReportModal(false)}
        />
      )}
      {showHandoverModal && (
        <ShiftHandoverModal
          devices={devices}
          role={user.role}
          onClose={() => setShowHandoverModal(false)}
        />
      )}
      {showSettingsModal && (
        <SettingsModal
          updateState={updateState}
          license={activeLicense}
          onLicenseUpdated={(next) => {
            setBootLicense(next);
            setLicenseInfo(next);
          }}
          onClose={() => setShowSettingsModal(false)}
          onSaved={() => {
            addToast('online', 'Configurações salvas e aplicadas!');
            handleCheckGlobalVoip();
          }}
        />
      )}
      {sipDiagDevice && (
        <SipDiagModal
          device={sipDiagDevice}
          result={sipDiagResult}
          loading={sipDiagLoading}
          onClose={() => { setSipDiagDevice(null); setSipDiagResult(null); }}
          onRetry={() => handleSipDiag(sipDiagDevice)}
        />
      )}
      {videoPopups.length > 0 && viewMode !== 'voip' && (
        <div className="rtsp-popup-dock">
          {videoPopups.map((vp) => {
            const vDev = devices.find(d => d.id === vp.deviceId);
            if (!vDev) return null;
            const vCondo = condos.find(c => c.id === vDev.condo_id);
            return (
              <RtspPopupModal
                key={vDev.id}
                device={vDev}
                condoName={vCondo?.name || ''}
                isAutoCall={Boolean(vp.isAutoCall && vDev.in_call)}
                token={token}
                role={user.role}
                onClose={() => handleCloseVideoPopup(vDev.id)}
              />
            );
          })}
        </div>
      )}
      <ToastContainer toasts={toasts} onDismiss={dismissToast} onClickToast={handleToastClick} />
      {voipEnabledForUser && (
        <VoipIncomingPopup
          voipState={voipAudio.voipState}
          setVoipState={voipAudio.setVoipState}
          isVoipView={viewMode === 'voip'}
          suppressed={Boolean(voipAudio.standaloneActiveElsewhere)}
          onOpenVoip={openVoipStandaloneWindow}
          addToast={addToast}
        />
      )}
    </div>
  );
}
