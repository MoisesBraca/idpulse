import React, { useState, useEffect, useCallback, useRef } from "react";
import { Activity, Lock, Video, Phone, MoreHorizontal, ChevronLeft } from "lucide-react";
import {
  getProfiles,
  saveProfiles,
  getActiveServerUrl,
  setActiveServerUrl,
  getToken,
  setToken,
  getCachedUser,
  setCachedUser,
  clearSession,
  getTheme,
  setTheme,
  getConfirmDoor,
  setConfirmDoor,
  getCachedSnapshot,
  setCachedSnapshot,
  normalizeBaseUrl,
  applyPairingFromLocation,
  buildRelayBaseUrl,
  isCloudRelayDefault,
  isRelayUrl,
  setSavedRelaySlug,
} from "./lib/storage";
import { apiRequest, fetchRelayBases, setUnauthorizedHandler } from "./lib/api";
import { isDeviceFailing } from "./lib/format";
import LoginScreen from "./components/LoginScreen";
import ServerModal from "./components/ServerModal";
import DeviceSheet from "./components/DeviceSheet";
import NewDeviceSheet from "./components/NewDeviceSheet";
import InicioTab from "./tabs/InicioTab";
import AcessosTab from "./tabs/AcessosTab";
import VoipTab from "./tabs/VoipTab";
import CftvTab from "./tabs/CftvTab";
import PlantaoTab from "./tabs/PlantaoTab";
import MaisTab from "./tabs/MaisTab";

export default function App() {
  const [pairedBanner, setPairedBanner] = useState(null);
  const [profiles, setProfiles] = useState(() => {
    const paired = applyPairingFromLocation();
    if (paired) setTimeout(() => setPairedBanner(paired.name), 0);
    return getProfiles();
  });
  const [serverUrl, setServerUrl] = useState(() => getActiveServerUrl());
  const [token, setTokenState] = useState(() => getToken());
  const [user, setUser] = useState(() => getCachedUser());
  const [theme, setThemeState] = useState(() => setTheme(getTheme()));
  const [confirmDoor, setConfirmDoorState] = useState(() => getConfirmDoor());

  const [tab, setTab] = useState("inicio");
  const [accessFilter, setAccessFilter] = useState("all");
  const [relayBases, setRelayBases] = useState([]);
  const [serverModalOpen, setServerModalOpen] = useState(false);
  const [selectedDevice, setSelectedDevice] = useState(null);
  const [newDeviceOpen, setNewDeviceOpen] = useState(false);

  const initialCache = getCachedSnapshot();
  const [condos, setCondos] = useState(() => initialCache?.condos || []);
  const [devices, setDevices] = useState(() => initialCache?.devices || []);
  const [partners, setPartners] = useState(() => initialCache?.partners || []);
  const [license, setLicense] = useState(() => initialCache?.license || null);
  const [digifortSummary, setDigifortSummary] = useState(null);

  const [refreshing, setRefreshing] = useState(false);
  const [connectionState, setConnectionState] = useState({
    online: false,
    relayBlocked: false,
    latencyMs: null,
    label: isCloudRelayDefault() ? "Relay HTTPS" : "Tailscale",
    kind: isCloudRelayDefault() ? "relay" : "tailscale",
  });

  const [toast, setToast] = useState(null);
  const toastTimer = useRef(null);

  const showToast = useCallback((message, tone = "success") => {
    setToast({ message, tone });
    clearTimeout(toastTimer.current);
    toastTimer.current = setTimeout(() => setToast(null), 2900);
  }, []);

  useEffect(() => {
    if (pairedBanner) {
      showToast(`Pareado com ${pairedBanner}!`, "success");
      setPairedBanner(null);
    }
  }, [pairedBanner, showToast]);

  const activeProfile = profiles.find((p) => normalizeBaseUrl(p.url) === normalizeBaseUrl(serverUrl)) || profiles[0];

  const handleLogoutLocal = useCallback(() => {
    clearSession();
    setTokenState("");
    setUser(null);
    setSelectedDevice(null);
  }, []);

  useEffect(() => {
    setUnauthorizedHandler(() => {
      handleLogoutLocal();
      showToast("Sessão expirada. Faça login novamente.", "warning");
    });
    return () => setUnauthorizedHandler(null);
  }, [handleLogoutLocal, showToast]);

  const fetchData = useCallback(async () => {
    if (!token || !serverUrl) return;
    setRefreshing(true);
    const inRelay = isCloudRelayDefault() || isRelayUrl(serverUrl);
    const profKind = inRelay ? "relay" : activeProfile?.kind || (serverUrl.includes("100.") ? "tailscale" : "lan");
    const profLabel = inRelay ? "Relay HTTPS" : profKind === "lan" ? "Wi-Fi Local" : profKind === "tunnel" ? "Tunnel" : "Tailscale";
    try {
      const { data, latencyMs } = await apiRequest("/api/data");
      setCondos(Array.isArray(data?.condos) ? data.condos : []);
      setDevices(Array.isArray(data?.devices) ? data.devices : []);
      setPartners(Array.isArray(data?.partners) ? data.partners : []);
      setLicense(data?.license || null);
      setCachedSnapshot(data);
      setConnectionState({
        online: true,
        relayBlocked: false,
        latencyMs,
        label: profLabel,
        kind: profKind,
      });
    } catch (err) {
      if (err?.code === "RELAY_DISABLED") {
        setConnectionState({
          online: false,
          relayBlocked: true,
          latencyMs: null,
          label: "Bloqueado",
          kind: "relay",
        });
      } else if (err?.code === "BASE_OFFLINE" || err?.isNetwork) {
        setConnectionState({
          online: false,
          relayBlocked: false,
          latencyMs: null,
          label: profLabel,
          kind: profKind,
        });
      }
    } finally {
      setRefreshing(false);
    }
  }, [token, serverUrl, activeProfile?.kind]);

  // Carrega bases do Cloud Relay para o switcher rápido na Home
  useEffect(() => {
    if (!token || !(isCloudRelayDefault() || isRelayUrl(serverUrl))) return;
    fetchRelayBases()
      .then((bases) => setRelayBases(bases))
      .catch(() => {});
  }, [token, serverUrl]);

  // Carrega dados + polling 20s
  useEffect(() => {
    if (!token) return;
    fetchData();
    const timer = setInterval(fetchData, 20000);
    return () => clearInterval(timer);
  }, [token, fetchData]);

  // Auto-refresh JWT a cada 30 min
  useEffect(() => {
    if (!token) return;
    const timer = setInterval(() => {
      apiRequest("/api/refresh", { method: "POST" })
        .then(({ data }) => {
          if (data?.token) {
            setToken(data.token);
            setTokenState(data.token);
          }
          if (data?.user) {
            setCachedUser(data.user);
            setUser(data.user);
          }
        })
        .catch(() => {});
    }, 30 * 60 * 1000);
    return () => clearInterval(timer);
  }, [token]);

  function handleSaveProfiles(next) {
    setProfiles(next);
    saveProfiles(next);
  }

  function handleSelectProfile(url) {
    const clean = setActiveServerUrl(url);
    setServerUrl(clean);
  }

  function handleLoginSuccess(newToken, newUser) {
    setToken(newToken);
    setCachedUser(newUser);
    setTokenState(newToken);
    setUser(newUser);
    setTab("inicio");
    showToast(`Bem-vindo, ${newUser.name || newUser.username}!`, "success");
  }

  async function handleLogout() {
    try {
      await apiRequest("/api/logout", { method: "POST", skipAuthRedirect: true });
    } catch {
      // ignora erro de rede ao sair
    }
    handleLogoutLocal();
    showToast("Sessão encerrada com segurança.", "primary");
  }

  function handleDeviceUpdated(updated) {
    if (!updated?.id) return;
    setDevices((list) => list.map((d) => (d.id === updated.id ? { ...d, ...updated } : d)));
    setSelectedDevice((cur) => (cur?.id === updated.id ? { ...cur, ...updated } : cur));
  }

  function handleDeviceCreated(created) {
    if (created?.id) {
      setDevices((list) => [...list, created]);
    } else {
      fetchData();
    }
  }

  const condoMap = new Map(condos.map((c) => [c.id, c]));
  const outageCount = devices.filter(isDeviceFailing).length;
  const activeBaseSlug = relayBases.find((b) => buildRelayBaseUrl(b.slug) === serverUrl)?.slug || "";

  function handleNavigateTab(nextTab, filterOpt) {
    if (nextTab === "acessos" && filterOpt) {
      setAccessFilter(filterOpt);
    }
    setTab(nextTab);
  }

  function handleSwitchRelayBase(slug) {
    const nextUrl = buildRelayBaseUrl(slug);
    if (!nextUrl || nextUrl === serverUrl) return;
    setSavedRelaySlug(slug);
    setActiveServerUrl(nextUrl);
    setServerUrl(nextUrl);
    clearSession();
    setTokenState("");
    setUser(null);
    setSelectedDevice(null);
    showToast("Base alterada. Faça login para acessar.", "primary");
  }

  return (
    <>
      {!token || !user ? (
        <LoginScreen
          serverUrl={serverUrl}
          serverProfile={activeProfile}
          onSelectRelayBase={(url) => {
            setActiveServerUrl(url);
            setServerUrl(url);
          }}
          onOpenServerModal={() => setServerModalOpen(true)}
          onLoginSuccess={handleLoginSuccess}
          showToast={showToast}
        />
      ) : (
        <div className="app-shell">
          {!connectionState.online && (
            <div className="offline-banner">
              <span>
                {connectionState.relayBlocked
                  ? "Acesso Mobile Relay bloqueado pelo administrador"
                  : connectionState.kind === "relay"
                    ? "Base temporariamente offline — exibindo cache local"
                    : "Sem túnel Tailscale — exibindo cache local"}
              </span>
              {!isCloudRelayDefault() && (
                <button type="button" onClick={() => setServerModalOpen(true)}>
                  Configurar
                </button>
              )}
            </div>
          )}

          {tab === "inicio" && (
            <InicioTab
              user={user}
              condos={condos}
              devices={devices}
              partners={partners}
              digifortSummary={digifortSummary}
              connectionState={connectionState}
              relayBases={relayBases}
              activeBaseSlug={activeBaseSlug}
              onSwitchRelayBase={handleSwitchRelayBase}
              onNavigateTab={handleNavigateTab}
              onOpenServerModal={() => setServerModalOpen(true)}
              onSelectDevice={setSelectedDevice}
              onRefreshData={fetchData}
              refreshing={refreshing}
            />
          )}

          {tab === "acessos" && (
            <AcessosTab
              user={user}
              condos={condos}
              devices={devices}
              initialFilter={accessFilter}
              onSelectDevice={setSelectedDevice}
              onOpenNewDevice={() => setNewDeviceOpen(true)}
            />
          )}

          {tab === "voip" && (
            <VoipTab connectionState={connectionState} />
          )}

          {tab === "cftv" && (
            <CftvTab
              onSummaryUpdate={setDigifortSummary}
              showToast={showToast}
            />
          )}

          {tab === "plantao" && (
            <div>
              <div style={{ padding: "12px 14px 0", display: "flex" }}>
                <button type="button" className="btn btn-sm" onClick={() => setTab("inicio")}>
                  <ChevronLeft size={14} />
                  Voltar
                </button>
              </div>
              <PlantaoTab user={user} showToast={showToast} />
            </div>
          )}

          {tab === "mais" && (
            <MaisTab
              user={user}
              license={license}
              devicesCount={devices.length}
              serverUrl={serverUrl}
              theme={theme}
              onToggleTheme={() => setThemeState(setTheme(theme === "dark" ? "light" : "dark"))}
              confirmDoor={confirmDoor}
              onToggleConfirmDoor={() => {
                const next = !confirmDoor;
                setConfirmDoor(next);
                setConfirmDoorState(next);
              }}
              onOpenServerModal={() => setServerModalOpen(true)}
              onOpenPlantao={() => setTab("plantao")}
              onLogout={handleLogout}
              showToast={showToast}
            />
          )}

          <nav className="bottom-nav">
            {[
              ["inicio", "Início", Activity, 0],
              ["acessos", "Acessos", Lock, outageCount],
              ["voip", "VoIP", Phone, 0],
              ["cftv", "CFTV", Video, 0],
              ["mais", "Mais", MoreHorizontal, 0],
            ].map(([id, label, Icon, badgeNum]) => (
              <button
                key={id}
                type="button"
                className={`nav-item ${tab === id ? "active" : ""}`}
                onClick={() => handleNavigateTab(id)}
              >
                <span className="nav-icon-wrap">
                  <Icon size={20} />
                  {badgeNum > 0 && <span className="nav-badge">{badgeNum > 99 ? "99+" : badgeNum}</span>}
                </span>
                <span>{label}</span>
              </button>
            ))}
          </nav>

          <DeviceSheet
            device={selectedDevice}
            condo={selectedDevice ? condoMap.get(selectedDevice.condo_id) : null}
            userRole={user.role}
            confirmDoor={confirmDoor}
            onClose={() => setSelectedDevice(null)}
            onDeviceUpdated={handleDeviceUpdated}
            showToast={showToast}
          />

          <NewDeviceSheet
            open={newDeviceOpen}
            condos={condos}
            onClose={() => setNewDeviceOpen(false)}
            onCreated={handleDeviceCreated}
            showToast={showToast}
          />
        </div>
      )}

      <ServerModal
        open={serverModalOpen}
        onClose={() => setServerModalOpen(false)}
        profiles={profiles}
        activeUrl={serverUrl}
        onSelectProfile={handleSelectProfile}
        onSaveProfiles={handleSaveProfiles}
        showToast={showToast}
      />

      {toast && (
        <div className="toast" role="status">
          <span
            className={`dot ${
              toast.tone === "danger"
                ? "dot-danger"
                : toast.tone === "warning"
                  ? "dot-warning"
                  : toast.tone === "primary"
                    ? "dot-primary"
                    : "dot-success"
            }`}
          />
          <span>{toast.message}</span>
        </div>
      )}
    </>
  );
}
