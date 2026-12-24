import { useState, useCallback, useEffect, useRef } from 'react';
import api from '../api/client';

export default function useDevices(token, addToast) {
  const [condos, setCondos] = useState([]);
  const [devices, setDevices] = useState([]);
  const [agents, setAgents] = useState([]);
  const [partners, setPartners] = useState([]);
  const [voipStatus, setVoipStatus] = useState(null);
  const [licenseInfo, setLicenseInfo] = useState(null);
  const [appSettings, setAppSettings] = useState({
    concurrentAlertThreshold: 3,
    highLatencyMs: 250,
    companyName: 'Grupo FOX Protege — Serviços e Sistemas',
  });
  const [dataLoaded, setDataLoaded] = useState(false);
  const [lastUpdatedAt, setLastUpdatedAt] = useState(null);
  const [isLoading, setIsLoading] = useState({});
  const [activeCondoId, setActiveCondoId] = useState(null);
  const [viewMode, setViewMode] = useState('monitor');

  const condosRef = useRef([]);
  useEffect(() => { condosRef.current = condos; }, [condos]);

  useEffect(() => {
    if (!token) return;
    let cancelled = false;

    const loadData = async () => {
      try {
        const res = await api.get('/data');
        if (cancelled) return;
        setCondos(res.data.condos || []);
        setDevices(res.data.devices || []);
        setAgents(res.data.agents || []);
        setPartners(res.data.partners || []);
        if (res.data.voipStatus) setVoipStatus(res.data.voipStatus);
        if (res.data.license) setLicenseInfo(res.data.license);
        if (res.data.settings) setAppSettings(res.data.settings);
        setLastUpdatedAt(Date.now());
        setDataLoaded(true);
      } catch (e) {
        if (cancelled) return;
        if (e.response?.status === 402 && e.response?.data?.license) {
          setLicenseInfo(e.response.data.license);
          return;
        }
        if (e.response?.status === 403 && e.response?.data?.code === 'PASSWORD_CHANGE_REQUIRED') {
          return;
        }
        if (e.response?.status === 401) {
          const keys = ['controlid_token', 'controlid_user', 'controlid_acks', 'controlid_silenced_condos'];
          keys.forEach(k => localStorage.removeItem(k));
          delete api.defaults.headers.common['Authorization'];
          window.location.reload();
        }
        console.error('fetchData erro:', e.response?.status, e.message);
        setDataLoaded(true);
      }
    };

    loadData();
    const t = setInterval(loadData, 15000);
    return () => {
      cancelled = true;
      clearInterval(t);
    };
  }, [token]);

  const refreshDeviceStatus = useCallback(async (device) => {
    if (!token) return;
    setIsLoading(p => ({ ...p, [device.id]: true }));
    try {
      const res = await api.post(`/devices/${device.id}/refresh`);
      if (res.data.success && res.data.device) {
        setDevices(p => p.map(d => d.id === device.id ? res.data.device : d));
      }
    } catch (e) {
      console.error('Erro ao testar conexão:', e);
      addToast('offline', `Erro ao testar conexão: ${device.name}`);
    } finally {
      setIsLoading(p => ({ ...p, [device.id]: false }));
    }
  }, [token, addToast]);

  const handleCondoSave = async (form) => {
    try {
      if (form.id) {
        const res = await api.put(`/condos/${form.id}`, form);
        setCondos(p => p.map(c => c.id === form.id ? res.data.condo : c));
      } else {
        const res = await api.post('/condos', form);
        setCondos(p => [...p, res.data.condo]);
        setActiveCondoId(res.data.condo.id);
      }
    } catch (e) {
      console.error('handleCondoSave erro:', e.response?.status, e.message);
      addToast('offline', `Erro ao salvar local: ${e.response?.data?.error || e.message}`);
      throw e;
    }
  };

  const handleDeleteCondo = (id) => {
    return async () => {
      try {
        await api.delete(`/condos/${id}`);
        setCondos(p => p.filter(c => c.id !== id));
        setDevices(p => p.filter(d => d.condo_id !== id));
        if (activeCondoId === id) setActiveCondoId(null);
      } catch (e) {
        console.error('handleDeleteCondo erro:', e.response?.status, e.message);
        addToast('offline', `Erro ao excluir local: ${e.response?.data?.error || e.message}`);
      }
    };
  };

  const handleDeviceSave = async (form) => {
    try {
      if (form.id) {
        const res = await api.put(`/devices/${form.id}`, form);
        setDevices(p => p.map(d => d.id === form.id ? res.data.device : d));
        await refreshDeviceStatus(res.data.device);
      } else {
        const res = await api.post('/devices', form);
        setDevices(p => [...p, res.data.device]);
        await refreshDeviceStatus(res.data.device);
      }
    } catch (e) {
      console.error('handleDeviceSave erro:', e.response?.status, e.message);
      addToast('offline', `Erro ao salvar: ${e.response?.data?.error || e.message}`);
      throw e;
    }
  };

  const handleDeleteDevice = (id) => {
    return async () => {
      try {
        await api.delete(`/devices/${id}`);
        setDevices(p => p.filter(d => d.id !== id));
      } catch (e) {
        console.error('handleDeleteDevice erro:', e.response?.status, e.message);
        addToast('offline', `Erro ao excluir: ${e.response?.data?.error || e.message}`);
      }
    };
  };

  const handleRebootDevice = (device) => {
    return async () => {
      setIsLoading(p => ({ ...p, [device.id]: true }));
      try {
        await api.post(`/devices/${device.id}/reboot`);
        addToast('online', `Reinicialização enviada para ${device.name}. Verificando retorno em ~30s...`);
        setTimeout(() => refreshDeviceStatus(device), 10000);
        setTimeout(() => refreshDeviceStatus(device), 35000);
      } catch (e) {
        addToast('offline', `Erro ao reiniciar ${device.name}: ${e.response?.data?.error || e.message}`);
      } finally {
        setIsLoading(p => ({ ...p, [device.id]: false }));
      }
    };
  };

  const handleSaveAgent = async (form) => {
    if (form.id) {
      const res = await api.put(`/agents/${form.id}`, form);
      setAgents(p => p.map(a => a.id === form.id ? res.data.agent : a));
    } else {
      const res = await api.post('/agents', form);
      setAgents(p => [...p, res.data.agent]);
    }
  };

  const handleDeleteAgent = async (id) => {
    try {
      await api.delete(`/agents/${id}`);
      setAgents(p => p.filter(a => a.id !== id));
    } catch (e) {
      addToast('offline', `Erro ao excluir mesa: ${e.response?.data?.error || e.message}`);
    }
  };

  const handleSetAgentState = async (id, agent_state) => {
    try {
      const res = await api.patch(`/agents/${id}/state`, { agent_state });
      setAgents(p => p.map(a => a.id === id ? res.data.agent : a));
    } catch (e) {
      addToast('offline', `Erro ao alterar status: ${e.response?.data?.error || e.message}`);
    }
  };

  const handleRefreshAgent = async (agent) => {
    try {
      const res = await api.post(`/agents/${agent.id}/refresh`);
      if (res.data.agent) {
        setAgents(p => p.map(a => a.id === agent.id ? res.data.agent : a));
      }
    } catch (e) {
      addToast('offline', `Erro ao testar TIP 125i: ${e.response?.data?.error || e.message}`);
    }
  };

  const handleSavePartner = async (form) => {
    if (form.id) {
      const res = await api.put(`/partners/${form.id}`, form);
      setPartners(p => p.map(x => x.id === form.id ? res.data.partner : x));
      // Atualiza nome nos condomínios em memória caso tenha renomeado
      const dataRes = await api.get('/data');
      setCondos(dataRes.data.condos || []);
      return res.data.partner;
    }
    const res = await api.post('/partners', form);
    setPartners(p => [...p, res.data.partner].sort((a, b) => a.name.localeCompare(b.name, 'pt-BR')));
    return res.data.partner;
  };

  const handleDeletePartner = async (id) => {
    await api.delete(`/partners/${id}`);
    setPartners(p => p.filter(x => x.id !== id));
  };

  const handleCheckGlobalVoip = async () => {
    try {
      const res = await api.post('/settings/voip/check');
      if (res.data?.voipStatus) {
        setVoipStatus(res.data.voipStatus);
      }
    } catch (e) {
      addToast('offline', `Erro ao testar Servidor VoIP: ${e.response?.data?.error || e.message}`);
    }
  };

  return {
    condos, setCondos,
    devices, setDevices,
    agents,
    partners,
    voipStatus,
    licenseInfo,
    setLicenseInfo,
    appSettings,
    dataLoaded,
    lastUpdatedAt,
    isLoading,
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
  };
}
