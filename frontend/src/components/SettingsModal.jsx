import { useState, useEffect, useRef } from 'react';
import { Settings, Send, Database, Download, Upload, Sliders, Image, X, FileText, Radio, RefreshCw, Camera, KeyRound, Bell, Headphones } from 'lucide-react';
import api from '../api/client';

export default function SettingsModal({ onClose, onSaved, updateState, license, onLicenseUpdated }) {
  const hasFeat = (key) => {
    if (!license || !license.enforced || !license.features) return true;
    return license.features[key] !== false;
  };
  const [tab, setTab] = useState('monitoring');
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [testing, setTesting] = useState(false);
  const [backingUp, setBackingUp] = useState(false);
  const [restoring, setRestoring] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // Monitoramento & Marca
  const [pollingIntervalSec, setPollingIntervalSec] = useState(30);
  const [callPollingSec, setCallPollingSec] = useState(5);
  const [concurrentAlertThreshold, setConcurrentAlertThreshold] = useState(3);
  const [highLatencyMs, setHighLatencyMs] = useState(250);
  const [companyName, setCompanyName] = useState('');
  const [companyLogoBase64, setCompanyLogoBase64] = useState('');
  const [voipEnabled, setVoipEnabled] = useState(false);
  const [voipHost, setVoipHost] = useState('');
  const [voipPort, setVoipPort] = useState(5060);
  const [voipSuppressSip, setVoipSuppressSip] = useState(true);
  const [voipFailureThreshold, setVoipFailureThreshold] = useState(3);
  const [deviceFailureThreshold, setDeviceFailureThreshold] = useState(2);
  const [checkingUpdate, setCheckingUpdate] = useState(false);

  // Digifort (CFTV)
  const [digifortEnabled, setDigifortEnabled] = useState(false);
  const [digifortHost, setDigifortHost] = useState('');
  const [digifortPort, setDigifortPort] = useState(8601);
  const [digifortUser, setDigifortUser] = useState('');
  const [digifortPass, setDigifortPass] = useState('');
  const [digifortHasPass, setDigifortHasPass] = useState(false);
  const [digifortPingDvrs, setDigifortPingDvrs] = useState(true);
  const [digifortDailyPdf, setDigifortDailyPdf] = useState(false);
  const [digifortDailyUnified, setDigifortDailyUnified] = useState(false);
  const [digifortDailyTime, setDigifortDailyTime] = useState('07:30');
  const [digifortDailyPartners, setDigifortDailyPartners] = useState([]);
  const [availablePartners, setAvailablePartners] = useState([]);
  const [digifortLastDailyDate, setDigifortLastDailyDate] = useState('');
  const [testingDigifort, setTestingDigifort] = useState(false);
  const [sendingDigifortPdf, setSendingDigifortPdf] = useState(false);

  // Telegram & Backup
  const [enabled, setEnabled] = useState(false);
  const [botToken, setBotToken] = useState('');
  const [hasToken, setHasToken] = useState(false);
  const [chatId, setChatId] = useState('');
  const [notifyInfra, setNotifyInfra] = useState(true);
  const [notifyDevices, setNotifyDevices] = useState(false);
  const [notifyFlapping, setNotifyFlapping] = useState(true);
  const [notifyMassOutage, setNotifyMassOutage] = useState(true);
  const [notifyVoipAccounts, setNotifyVoipAccounts] = useState(true);
  const [notifyVoipMissed, setNotifyVoipMissed] = useState(false);
  const [dailyBackup, setDailyBackup] = useState(false);
  const [weeklyPdf, setWeeklyPdf] = useState(true);
  const [dailyStatusPdf, setDailyStatusPdf] = useState(false);
  const [dailyStatusTime, setDailyStatusTime] = useState('07:30');
  const [lastDailyStatusDate, setLastDailyStatusDate] = useState('');
  const [dailyVoipPdf, setDailyVoipPdf] = useState(false);
  const [dailyVoipTime, setDailyVoipTime] = useState('08:00');
  const [lastDailyVoipDate, setLastDailyVoipDate] = useState('');
  const [isSqlite, setIsSqlite] = useState(false);
  const [lastBackupDate, setLastBackupDate] = useState('');
  const [sendingPdf, setSendingPdf] = useState(false);
  const [sendingStatusPdf, setSendingStatusPdf] = useState(false);
  const [sendingVoipPdf, setSendingVoipPdf] = useState(false);

  // Licença
  const [licInfo, setLicInfo] = useState(license || null);
  const [licKeyInput, setLicKeyInput] = useState('');
  const [licServerInput, setLicServerInput] = useState(license?.serverUrl || '');
  const [licBusy, setLicBusy] = useState(false);

  const restoreInputRef = useRef(null);
  const logoInputRef = useRef(null);

  useEffect(() => {
    let active = true;
    Promise.all([
      api.get('/settings/general'),
      api.get('/digifort/config').catch(() => ({ data: {} })),
      api.get('/partners').catch(() => ({ data: { partners: [] } })),
      api.get('/license/status').catch(() => ({ data: null })),
    ])
      .then(([genRes, digiRes, partRes, licRes]) => {
        if (!active) return;
        const data = genRes.data || {};
        const g = data.general || {};
        const t = data.telegram || {};
        const dc = digiRes.data?.config || {};
        if (licRes?.data?.license) {
          setLicInfo(licRes.data.license);
          setLicServerInput(licRes.data.license.serverUrl || '');
        }
        setAvailablePartners((partRes.data?.partners || []).map((p) => p.name).filter(Boolean));
        setPollingIntervalSec(g.pollingIntervalSec ?? 30);
        setCallPollingSec(g.callPollingSec ?? 5);
        setConcurrentAlertThreshold(g.concurrentAlertThreshold ?? 3);
        setHighLatencyMs(g.highLatencyMs ?? 250);
        setCompanyName(g.companyName || '');
        setCompanyLogoBase64(g.companyLogoBase64 || '');
        setVoipEnabled(Boolean(g.voipEnabled));
        setVoipHost(g.voipHost || '');
        setVoipPort(g.voipPort ?? 5060);
        setVoipSuppressSip(g.voipSuppressSip !== false);
        setVoipFailureThreshold(g.voipFailureThreshold ?? 3);
        setDeviceFailureThreshold(g.deviceFailureThreshold ?? 2);

        setDigifortEnabled(Boolean(dc.enabled));
        setDigifortHost(dc.host || '');
        setDigifortPort(dc.port ?? 8601);
        setDigifortUser(dc.user || '');
        setDigifortHasPass(Boolean(dc.hasPass));
        setDigifortPingDvrs(dc.pingDvrs !== false);
        setDigifortDailyPdf(Boolean(dc.dailyPdf));
        setDigifortDailyUnified(Boolean(dc.dailyUnified));
        setDigifortDailyTime(dc.dailyTime || '07:30');
        setDigifortDailyPartners(Array.isArray(dc.dailyPartners) ? dc.dailyPartners : []);
        setDigifortLastDailyDate(dc.lastDailyDate || '');

        setEnabled(Boolean(t.enabled));
        setHasToken(Boolean(t.hasToken));
        setChatId(t.chatId || '');
        setNotifyInfra(t.notifyInfra !== false);
        setNotifyDevices(t.notifyDevices !== undefined ? Boolean(t.notifyDevices) : t.vpnOnly === false);
        setNotifyFlapping(t.notifyFlapping !== false);
        setNotifyMassOutage(t.notifyMassOutage !== false);
        setNotifyVoipAccounts(t.notifyVoipAccounts !== false);
        setNotifyVoipMissed(Boolean(t.notifyVoipMissed));
        setDailyBackup(t.dailyBackup === true);
        setWeeklyPdf(t.weeklyPdf !== false);
        setDailyStatusPdf(Boolean(t.dailyStatusPdf));
        setDailyStatusTime(t.dailyStatusTime || '07:30');
        setLastDailyStatusDate(t.lastDailyStatusDate || '');
        setDailyVoipPdf(Boolean(t.dailyVoipPdf));
        setDailyVoipTime(t.dailyVoipTime || '08:00');
        setLastDailyVoipDate(t.lastDailyVoipDate || '');
        setIsSqlite(Boolean(t.isSqlite));
        setLastBackupDate(t.lastBackupDate || '');
      })
      .catch(() => {
        if (active) setFeedback({ type: 'error', text: 'Erro ao carregar configurações.' });
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  const handleSaveAll = async () => {
    setSaving(true);
    setFeedback(null);
    try {
      await api.put('/settings/general', {
        pollingIntervalSec: Number(pollingIntervalSec),
        callPollingSec: Number(callPollingSec),
        concurrentAlertThreshold: Number(concurrentAlertThreshold),
        highLatencyMs: Number(highLatencyMs),
        companyName,
        companyLogoBase64,
        voipEnabled,
        voipHost: voipHost.trim(),
        voipPort: Number(voipPort) || 5060,
        voipSuppressSip,
        voipFailureThreshold: Number(voipFailureThreshold) || 3,
        deviceFailureThreshold: Number(deviceFailureThreshold) || 2,
      });

      if (hasFeat('telegram')) {
        const tgRes = await api.put('/settings/telegram', {
          enabled,
          botToken: botToken.trim() || undefined,
          chatId: chatId.trim(),
          notifyInfra,
          notifyDevices,
          notifyFlapping,
          notifyMassOutage,
          notifyVoipAccounts,
          notifyVoipMissed,
          dailyBackup,
          weeklyPdf,
          dailyStatusPdf,
          dailyStatusTime,
          dailyVoipPdf,
          dailyVoipTime,
        });
        setHasToken(Boolean(tgRes.data?.config?.hasToken));
        setBotToken('');
      }
      if (hasFeat('digifort')) {
        const digiRes = await api.put('/digifort/config', {
          enabled: digifortEnabled,
          host: digifortHost.trim(),
          port: Number(digifortPort) || 8601,
          user: digifortUser.trim(),
          pass: digifortPass || undefined,
          pingDvrs: digifortPingDvrs,
          dailyPdf: digifortDailyPdf,
          dailyUnified: digifortDailyUnified,
          dailyTime: digifortDailyTime,
          dailyPartners: digifortDailyPartners,
        });
        setDigifortHasPass(Boolean(digiRes.data?.config?.hasPass));
        setDigifortPass('');
      }

      setFeedback({ type: 'ok', text: 'Todas as configurações foram salvas e aplicadas!' });
      if (onSaved) onSaved();
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao salvar configurações.' });
    } finally {
      setSaving(false);
    }
  };

  const handleTestTelegram = async () => {
    setTesting(true);
    setFeedback(null);
    try {
      await api.post('/settings/telegram/test', {
        botToken: botToken.trim() || undefined,
        chatId: chatId.trim(),
      });
      setFeedback({ type: 'ok', text: 'Mensagem de teste enviada para o Telegram!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar teste.' });
    } finally {
      setTesting(false);
    }
  };

  const handleBackupTelegram = async () => {
    setBackingUp(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/settings/telegram/backup-now');
      setFeedback({
        type: 'ok',
        text: `Backup ${data.encrypted ? 'criptografado ' : ''}enviado no Telegram (${data.filename} • ${data.sizeKb} KB)!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar backup.' });
    } finally {
      setBackingUp(false);
    }
  };

  const handleSendWeeklyPdfNow = async () => {
    setSendingPdf(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/settings/telegram/pdf-now');
      setFeedback({ type: 'ok', text: `Relatório PDF enviado no Telegram (${data.filename})!` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar PDF no Telegram.' });
    } finally {
      setSendingPdf(false);
    }
  };

  const handleTestDigifort = async () => {
    setTestingDigifort(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/digifort/test', {
        host: digifortHost.trim(),
        port: Number(digifortPort) || 8601,
        user: digifortUser.trim(),
        pass: digifortPass || undefined,
      });
      const s = data?.summary || {};
      setFeedback({
        type: 'ok',
        text: `Conexão OK! ${s.totalDvrs || 0} DVRs/NVRs • ${s.workingCameras || 0}/${s.activeCameras || 0} câmeras funcionando (PR: ${s.prCount || 0} • PF: ${s.pfCount || 0}).`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao conectar no Digifort.' });
    } finally {
      setTestingDigifort(false);
    }
  };

  const handleSendDigifortPdfNow = async () => {
    setSendingDigifortPdf(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/digifort/telegram-now', {
        unified: digifortDailyUnified,
        partners: digifortDailyPartners,
      });
      const s = data?.summary || {};
      setFeedback({
        type: 'ok',
        text: data?.unified
          ? `Relatório Final Unificado enviado no Telegram (${s.condosCount || 0} condomínios • ${s.camerasOk || 0}/${s.camerasTotal || 0} câm OK)!`
          : `PDF CFTV enviado no Telegram (${s.workingCameras || 0}/${s.activeCameras || 0} câmeras OK)!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar PDF no Telegram.' });
    } finally {
      setSendingDigifortPdf(false);
    }
  };

  const handleSendStatusPdfNow = async () => {
    setSendingStatusPdf(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/settings/telegram/status-pdf-now');
      setFeedback({
        type: 'ok',
        text: `PDF de Equipamentos enviado no Telegram (${data.online}/${data.total} online)!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar PDF de equipamentos.' });
    } finally {
      setSendingStatusPdf(false);
    }
  };

  const handleSendVoipPdfNow = async () => {
    setSendingVoipPdf(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/settings/telegram/voip-pdf-now', { days: 1 });
      setFeedback({
        type: 'ok',
        text: `PDF da Central VoIP enviado no Telegram (${data.totalCalls || 0} cham. • SLA ${data.slaPct ?? 100}%)!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar PDF da Central VoIP.' });
    } finally {
      setSendingVoipPdf(false);
    }
  };

  const handleSendFinalUnifiedNow = async () => {
    setSendingDigifortPdf(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/digifort/telegram-now', {
        unified: true,
        partners: digifortDailyPartners,
      });
      const s = data?.summary || {};
      setFeedback({
        type: 'ok',
        text: `Relatório Final Unificado enviado no Telegram (${s.condosCount || 0} condomínios • ${s.camerasOk || 0}/${s.camerasTotal || 0} câm OK)!`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao enviar Relatório Final.' });
    } finally {
      setSendingDigifortPdf(false);
    }
  };

  const handleDownloadBackup = async () => {
    setFeedback(null);
    try {
      const res = await api.get('/settings/backup-download', { responseType: 'blob' });
      const blob = new Blob([res.data], { type: 'application/octet-stream' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `idpulse_backup_${new Date().toISOString().slice(0, 10)}.db`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao baixar backup.' });
    }
  };

  const handleRestoreFile = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;

    const ok = window.confirm(
      `Restaurar o banco a partir de "${file.name}"?\n\nOs dados atuais receberão uma cópia de segurança antes da substituição.`
    );
    if (!ok) return;

    setRestoring(true);
    setFeedback(null);
    const reader = new FileReader();
    reader.onload = async () => {
      try {
        await api.post('/settings/backup-restore', { dataBase64: reader.result });
        setFeedback({ type: 'ok', text: 'Backup restaurado com sucesso! Atualizando painel...' });
        setTimeout(() => window.location.reload(), 1200);
      } catch (err) {
        setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao restaurar backup.' });
        setRestoring(false);
      }
    };
    reader.onerror = () => {
      setFeedback({ type: 'error', text: 'Erro ao ler o arquivo selecionado.' });
      setRestoring(false);
    };
    reader.readAsDataURL(file);
  };

  const handleActivateLicense = async () => {
    const cleanKey = licKeyInput.trim().toUpperCase();
    if (!cleanKey) {
      setFeedback({ type: 'error', text: 'Informe a chave de licença para ativar.' });
      return;
    }
    setLicBusy(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/license/activate', {
        licenseKey: cleanKey,
        serverUrl: licServerInput.trim() || undefined,
      });
      const lic = data?.license || data;
      setLicInfo(lic);
      setLicKeyInput('');
      if (onLicenseUpdated) onLicenseUpdated(lic);
      setFeedback({
        type: lic?.active ? 'ok' : 'error',
        text: lic?.active
          ? `Licença ativada para ${lic.clientName || 'Cliente'}!`
          : (lic?.message || 'Chave salva, mas a licença não está ativa.'),
      });
    } catch (err) {
      const errLic = err.response?.data?.license;
      if (errLic) {
        setLicInfo(errLic);
        if (onLicenseUpdated) onLicenseUpdated(errLic);
      }
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao ativar licença.' });
    } finally {
      setLicBusy(false);
    }
  };

  const handleRefreshLicense = async () => {
    setLicBusy(true);
    setFeedback(null);
    try {
      const { data } = await api.post('/license/refresh');
      const lic = data?.license || data;
      setLicInfo(lic);
      if (onLicenseUpdated) onLicenseUpdated(lic);
      setFeedback({
        type: lic?.active ? 'ok' : 'error',
        text: lic?.active
          ? `Licença sincronizada (${lic.offlineMode ? 'modo offline' : 'online'}).`
          : (lic?.message || 'Licença inativa.'),
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Falha ao sincronizar licença.' });
    } finally {
      setLicBusy(false);
    }
  };

  const handleLogoUpload = (e) => {
    const file = e.target.files?.[0];
    e.target.value = '';
    if (!file) return;
    if (file.size > 1.5 * 1024 * 1024) {
      setFeedback({ type: 'error', text: 'A imagem da logo deve ter no máximo 1,5 MB.' });
      return;
    }
    const reader = new FileReader();
    reader.onload = () => setCompanyLogoBase64(String(reader.result || ''));
    reader.readAsDataURL(file);
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: '600px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div>
            <h2>
              <span className="modal-icon"><Settings size={18} /></span>
              Configurações do Sistema
            </h2>
            <p>Monitoramento, Telegram, Backup e personalização de relatórios PDF</p>
          </div>
          <button type="button" className="icon-btn" onClick={onClose}><X size={16} /></button>
        </div>

        <div className="filter-chips" style={{ marginBottom: '1rem' }}>
          <button
            type="button"
            className={`filter-chip ${tab === 'monitoring' ? 'active' : ''}`}
            onClick={() => setTab('monitoring')}
          >
            <Sliders size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> Monitoramento
          </button>
          {hasFeat('telegram') && (
            <button
              type="button"
              className={`filter-chip ${tab === 'telegram' ? 'active' : ''}`}
              onClick={() => setTab('telegram')}
            >
              <Send size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> Telegram &amp; Backup
            </button>
          )}
          {hasFeat('digifort') && (
            <button
              type="button"
              className={`filter-chip ${tab === 'digifort' ? 'active' : ''}`}
              onClick={() => setTab('digifort')}
            >
              <Camera size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> Digifort (CFTV)
            </button>
          )}
          {hasFeat('branding') && (
            <button
              type="button"
              className={`filter-chip ${tab === 'branding' ? 'active' : ''}`}
              onClick={() => setTab('branding')}
            >
              <Image size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> Marca / PDF
            </button>
          )}
          <button
            type="button"
            className={`filter-chip ${tab === 'license' ? 'active' : ''}`}
            onClick={() => setTab('license')}
          >
            <KeyRound size={12} style={{ marginRight: 4, verticalAlign: '-1px' }} /> Licença
          </button>
        </div>

        {loading ? (
          <div style={{ textAlign: 'center', padding: '1.5rem', color: 'var(--muted)' }}>Carregando...</div>
        ) : (
          <div className="form-grid">
            {feedback && (
              <div style={{
                color: feedback.type === 'ok' ? 'var(--online)' : 'var(--offline)',
                padding: '0.6rem 0.75rem',
                background: feedback.type === 'ok' ? 'rgba(16,185,129,0.1)' : 'rgba(239,68,68,0.1)',
                borderRadius: 'var(--radius-sm)',
                fontSize: '0.82rem',
              }}>
                {feedback.text}
              </div>
            )}

            {tab === 'monitoring' && (
              <>
                <div className="form-grid-2">
                  <div className="form-group">
                    <label>Intervalo de checagem (HTTP/VPN)</label>
                    <select
                      className="calls-select"
                      value={pollingIntervalSec}
                      onChange={(e) => setPollingIntervalSec(Number(e.target.value))}
                    >
                      <option value={15}>15 segundos</option>
                      <option value={30}>30 segundos (padrão)</option>
                      <option value={60}>60 segundos</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Intervalo de ligações (in_call)</label>
                    <select
                      className="calls-select"
                      value={callPollingSec}
                      onChange={(e) => setCallPollingSec(Number(e.target.value))}
                    >
                      <option value={5}>5 segundos (padrão)</option>
                      <option value={10}>10 segundos (mais leve)</option>
                      <option value={15}>15 segundos</option>
                      <option value={0}>Desligado</option>
                    </select>
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="form-group">
                    <label>Alerta &quot;Reforçar equipe&quot; (simultâneas)</label>
                    <select
                      className="calls-select"
                      value={concurrentAlertThreshold}
                      onChange={(e) => setConcurrentAlertThreshold(Number(e.target.value))}
                    >
                      <option value={2}>2 ou mais ligações</option>
                      <option value={3}>3 ou mais ligações (padrão)</option>
                      <option value={4}>4 ou mais ligações</option>
                      <option value={5}>5 ou mais ligações</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Alerta de latência alta (ms)</label>
                    <input
                      type="number"
                      min={0}
                      max={5000}
                      step={50}
                      value={highLatencyMs}
                      onChange={(e) => setHighLatencyMs(Number(e.target.value))}
                      placeholder="Ex: 250 (0 = desativado)"
                    />
                  </div>
                </div>
                <p style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                  Quando um aparelho ou VPN ultrapassar o limite de latência configurado (ex.: 250ms), o card destaca a latência em âmbar para detectar internet lenta antes de cair.
                </p>

                <div className="form-grid-2">
                  <div className="form-group">
                    <label>Confirmações VoIP / SIP (anti-falso-alarme)</label>
                    <select
                      className="calls-select"
                      value={voipFailureThreshold}
                      onChange={(e) => setVoipFailureThreshold(Number(e.target.value))}
                    >
                      <option value={1}>1 ciclo (imediato)</option>
                      <option value={2}>2 ciclos</option>
                      <option value={3}>3 ciclos (padrão — ideal p/ MikroTik)</option>
                      <option value={4}>4 ciclos</option>
                      <option value={5}>5 ciclos</option>
                    </select>
                  </div>
                  <div className="form-group">
                    <label>Confirmações Rede / Equipamentos (VPN/HTTP/NVR)</label>
                    <select
                      className="calls-select"
                      value={deviceFailureThreshold}
                      onChange={(e) => setDeviceFailureThreshold(Number(e.target.value))}
                    >
                      <option value={1}>1 ciclo (imediato)</option>
                      <option value={2}>2 ciclos (padrão)</option>
                      <option value={3}>3 ciclos</option>
                      <option value={4}>4 ciclos</option>
                    </select>
                  </div>
                </div>
                <p style={{ fontSize: '0.75rem', color: 'var(--muted)' }}>
                  Com 3 confirmações e checagem de 30s, o sistema aguarda ~60–90s de falha contínua antes de disparar alerta VoIP/SIP, evitando falsos positivos durante re-registro SIP e renovação de NAT UDP no MikroTik.
                </p>

                <div className="form-section sip-section" style={{ marginTop: '1rem', marginBottom: 0 }}>
                  <div className="form-section-title">
                    <Radio size={13} /> Servidor VoIP Global (PABX em Nuvem)
                  </div>
                  <div className="form-group sip-toggle-container" style={{ marginBottom: voipEnabled ? '0.75rem' : 0 }}>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={voipEnabled} onChange={(e) => setVoipEnabled(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${voipEnabled ? 'active' : ''}`}>
                        Monitorar servidor VoIP em nuvem (SIP OPTIONS global para todos os condomínios)
                      </span>
                    </label>
                  </div>
                  {voipEnabled && (
                    <>
                      <div className="form-grid-2">
                        <div className="form-group" style={{ marginBottom: '0.5rem' }}>
                          <label>IP ou Domínio do Servidor VoIP</label>
                          <input
                            type="text"
                            placeholder="Ex: pabx.suaempresa.com.br ou IP"
                            value={voipHost}
                            onChange={(e) => setVoipHost(e.target.value)}
                            maxLength={100}
                          />
                        </div>
                        <div className="form-group" style={{ marginBottom: '0.5rem' }}>
                          <label>Porta SIP (padrão 5060)</label>
                          <input
                            type="number"
                            min={1}
                            max={65535}
                            value={voipPort}
                            onChange={(e) => setVoipPort(Number(e.target.value))}
                          />
                        </div>
                      </div>
                      <div className="form-group sip-toggle-container" style={{ marginTop: '0.35rem', marginBottom: 0 }}>
                        <label className="custom-toggle">
                          <input
                            type="checkbox"
                            checked={voipSuppressSip}
                            onChange={(e) => setVoipSuppressSip(e.target.checked)}
                          />
                          <span className="toggle-slider"></span>
                          <span className={`toggle-label ${voipSuppressSip ? 'active' : ''}`}>
                            Suprimir enxurrada de alertas SIP OFF das faciais quando o VoIP cair
                          </span>
                        </label>
                      </div>
                    </>
                  )}
                </div>

                {window.idpulse?.checkUpdates && (
                  <div className="form-section sip-section" style={{ marginTop: '0.85rem', marginBottom: 0 }}>
                    <div className="form-section-title">
                      <RefreshCw size={13} /> Atualização do Sistema (v{import.meta.env.VITE_APP_VERSION})
                    </div>
                    <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.6rem' }}>
                      <span style={{ fontSize: '0.78rem', color: 'var(--muted-light)' }}>
                        {updateState?.status === 'downloading'
                          ? `Baixando v${updateState.version || ''} (${updateState.percent || 0}%)...`
                          : updateState?.status === 'downloaded'
                            ? `Nova versão v${updateState.version} pronta para instalar silenciosamente!`
                            : updateState?.status === 'checking'
                              ? 'Verificando novas versões no GitHub...'
                              : updateState?.status === 'not-available'
                                ? 'Você já está na versão mais recente.'
                                : updateState?.status === 'error'
                                  ? (updateState.error || 'Erro ao verificar atualização.')
                                  : 'Verifica e instala novas versões sem precisar executar o instalador.'}
                      </span>
                      <div style={{ display: 'flex', gap: '0.5rem' }}>
                        {updateState?.status === 'downloaded' ? (
                          <button
                            type="button"
                            className="primary-btn"
                            onClick={() => window.idpulse?.installUpdate?.()}
                          >
                            <Download size={14} /> Reiniciar e Atualizar Agora
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="secondary-btn"
                            disabled={checkingUpdate || updateState?.status === 'checking' || updateState?.status === 'downloading'}
                            onClick={async () => {
                              setCheckingUpdate(true);
                              try { await window.idpulse?.checkUpdates?.(); } finally { setCheckingUpdate(false); }
                            }}
                          >
                            <RefreshCw size={14} className={(checkingUpdate || updateState?.status === 'checking') ? 'spin' : ''} />
                            Verificar atualizações
                          </button>
                        )}
                      </div>
                    </div>
                  </div>
                )}
              </>
            )}

            {tab === 'telegram' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: '0.85rem' }}>
                {/* 1. Conexão do Bot */}
                <div className="form-section" style={{ margin: 0 }}>
                  <div className="form-section-title">
                    <Send size={13} /> 1. Conexão do Bot
                  </div>
                  <div className="form-group sip-toggle-container" style={{ marginBottom: '0.65rem' }}>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={enabled} onChange={(e) => setEnabled(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${enabled ? 'active' : ''}`}>
                        Ativar bot do Telegram (alertas automáticos + comandos no celular)
                      </span>
                    </label>
                  </div>
                  <div className="form-grid-2">
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label>Bot Token {hasToken ? '(salvo — vazio mantém)' : '(@BotFather)'}</label>
                      <input
                        type="password"
                        placeholder={hasToken ? '••••••••••••••••••••' : 'Ex: 123456789:ABCdef...'}
                        value={botToken}
                        onChange={(e) => setBotToken(e.target.value)}
                      />
                    </div>
                    <div className="form-group" style={{ marginBottom: 0 }}>
                      <label>Chat IDs (vírgula p/ vários)</label>
                      <input
                        type="text"
                        placeholder="Ex: 1410885524, -1001234567890"
                        value={chatId}
                        onChange={(e) => setChatId(e.target.value)}
                      />
                    </div>
                  </div>
                </div>

                {/* 2. Alertas Automáticos (Global) */}
                <div className="form-section" style={{ margin: 0 }}>
                  <div className="form-section-title">
                    <Bell size={13} /> 2. Alertas Automáticos (Global)
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem' }}>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={notifyInfra} onChange={(e) => setNotifyInfra(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${notifyInfra ? 'active' : ''}`}>
                        Infraestrutura crítica — VPNs e Servidor VoIP/PABX em nuvem
                      </span>
                    </label>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={notifyDevices} onChange={(e) => setNotifyDevices(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${notifyDevices ? 'active' : ''}`}>
                        Equipamentos — Faciais, controladoras, NVRs e ramais SIP
                      </span>
                    </label>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={notifyFlapping} onChange={(e) => setNotifyFlapping(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${notifyFlapping ? 'active' : ''}`}>
                        Instabilidade crônica (múltiplas quedas em 2h)
                      </span>
                    </label>
                    <label className="custom-toggle">
                      <input type="checkbox" checked={notifyMassOutage} onChange={(e) => setNotifyMassOutage(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${notifyMassOutage ? 'active' : ''}`}>
                        Queda geral de rede da base ou queda geral de VoIP
                      </span>
                    </label>
                    {hasFeat('voip_center') && (
                      <>
                        <label className="custom-toggle">
                          <input type="checkbox" checked={notifyVoipAccounts} onChange={(e) => setNotifyVoipAccounts(e.target.checked)} />
                          <span className="toggle-slider"></span>
                          <span className={`toggle-label ${notifyVoipAccounts ? 'active' : ''}`}>
                            Central VoIP — Contas SIP offline / restabelecidas
                          </span>
                        </label>
                        <label className="custom-toggle">
                          <input type="checkbox" checked={notifyVoipMissed} onChange={(e) => setNotifyVoipMissed(e.target.checked)} />
                          <span className="toggle-slider"></span>
                          <span className={`toggle-label ${notifyVoipMissed ? 'active' : ''}`}>
                            Central VoIP — Chamadas perdidas (com anti-spam de 2 min)
                          </span>
                        </label>
                      </>
                    )}
                  </div>
                </div>

                {/* 3. Relatórios Agendados & Envios Manuais */}
                <div className="form-section" style={{ margin: 0 }}>
                  <div className="form-section-title">
                    <FileText size={13} /> 3. Relatórios Agendados &amp; Envios Manuais
                  </div>
                  <div style={{ display: 'flex', flexDirection: 'column', gap: '0.65rem' }}>
                    <div>
                      <label className="custom-toggle">
                        <input type="checkbox" checked={dailyStatusPdf} onChange={(e) => setDailyStatusPdf(e.target.checked)} />
                        <span className="toggle-slider"></span>
                        <span className={`toggle-label ${dailyStatusPdf ? 'active' : ''}`}>
                          PDF Diário de Equipamentos (teste ao vivo de VPNs, NVRs e faciais)
                        </span>
                      </label>
                      {dailyStatusPdf && (
                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginTop: '0.35rem' }}>
                          <span style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>Horário:</span>
                          <input type="time" value={dailyStatusTime} onChange={(e) => setDailyStatusTime(e.target.value)} style={{ width: '120px', padding: '0.3rem 0.5rem' }} />
                          {lastDailyStatusDate && <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Último: {lastDailyStatusDate}</span>}
                        </div>
                      )}
                    </div>

                    {hasFeat('voip_center') && (
                      <div>
                        <label className="custom-toggle">
                          <input type="checkbox" checked={dailyVoipPdf} onChange={(e) => setDailyVoipPdf(e.target.checked)} />
                          <span className="toggle-slider"></span>
                          <span className={`toggle-label ${dailyVoipPdf ? 'active' : ''}`}>
                            PDF Diário da Central VoIP (SLA, IA, tabulações e perdidas)
                          </span>
                        </label>
                        {dailyVoipPdf && (
                          <div style={{ display: 'flex', alignItems: 'center', gap: '0.65rem', marginTop: '0.35rem' }}>
                            <span style={{ fontSize: '0.76rem', color: 'var(--muted)' }}>Horário:</span>
                            <input type="time" value={dailyVoipTime} onChange={(e) => setDailyVoipTime(e.target.value)} style={{ width: '120px', padding: '0.3rem 0.5rem' }} />
                            {lastDailyVoipDate && <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>Último: {lastDailyVoipDate}</span>}
                          </div>
                        )}
                      </div>
                    )}

                    <label className="custom-toggle">
                      <input type="checkbox" checked={weeklyPdf} onChange={(e) => setWeeklyPdf(e.target.checked)} />
                      <span className="toggle-slider"></span>
                      <span className={`toggle-label ${weeklyPdf ? 'active' : ''}`}>
                        PDF Executivo Semanal de Picos (segundas às 08h)
                      </span>
                    </label>

                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', paddingTop: '0.35rem', borderTop: '1px solid rgba(148,163,184,0.12)' }}>
                      <button type="button" className="secondary-btn" onClick={handleSendStatusPdfNow} disabled={sendingStatusPdf}>
                        <FileText size={13} /> {sendingStatusPdf ? 'Testando e enviando...' : 'Enviar Equipamentos'}
                      </button>
                      {hasFeat('voip_center') && (
                        <button type="button" className="secondary-btn" onClick={handleSendVoipPdfNow} disabled={sendingVoipPdf}>
                          <Headphones size={13} /> {sendingVoipPdf ? 'Enviando...' : 'Enviar PDF VoIP'}
                        </button>
                      )}
                      <button type="button" className="secondary-btn" onClick={handleSendWeeklyPdfNow} disabled={sendingPdf}>
                        <FileText size={13} /> {sendingPdf ? 'Enviando...' : 'Enviar Picos 7d'}
                      </button>
                      {hasFeat('digifort') && (
                        <button type="button" className="secondary-btn" onClick={handleSendFinalUnifiedNow} disabled={sendingDigifortPdf}>
                          <Camera size={13} /> {sendingDigifortPdf ? 'Gerando...' : 'Enviar Relatório Final'}
                        </button>
                      )}
                    </div>
                  </div>
                </div>

                {/* 4. Backup do Banco de Dados */}
                {isSqlite && (
                  <div className="form-section" style={{ margin: 0 }}>
                    <div className="form-section-title">
                      <Database size={13} /> 4. Backup do Banco de Dados (SQLite)
                    </div>
                    <div className="form-group sip-toggle-container" style={{ marginBottom: '0.6rem' }}>
                      <label className="custom-toggle">
                        <input type="checkbox" checked={dailyBackup} onChange={(e) => setDailyBackup(e.target.checked)} />
                        <span className="toggle-slider"></span>
                        <span className={`toggle-label ${dailyBackup ? 'active' : ''}`}>
                          Backup diário criptografado (.db.enc) no Telegram automaticamente
                        </span>
                      </label>
                      {lastBackupDate && (
                        <span style={{ fontSize: '0.72rem', color: 'var(--muted)', marginTop: '0.2rem' }}>
                          Último backup enviado em: {lastBackupDate}
                        </span>
                      )}
                    </div>
                    <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap' }}>
                      <button type="button" className="secondary-btn" onClick={handleBackupTelegram} disabled={backingUp}>
                        <Database size={13} /> {backingUp ? 'Enviando...' : 'Backup no Telegram'}
                      </button>
                      <button type="button" className="secondary-btn" onClick={handleDownloadBackup}>
                        <Download size={13} /> Baixar Backup (.db)
                      </button>
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => restoreInputRef.current?.click()}
                        disabled={restoring}
                      >
                        <Upload size={13} /> {restoring ? 'Restaurando...' : 'Restaurar (.db/.enc)'}
                      </button>
                      <input
                        ref={restoreInputRef}
                        type="file"
                        accept=".db,.enc"
                        style={{ display: 'none' }}
                        onChange={handleRestoreFile}
                      />
                    </div>
                    <p style={{ fontSize: '0.73rem', color: 'var(--muted)', marginTop: '0.45rem', marginBottom: 0 }}>
                      Backups <strong>.db.enc</strong> só podem ser restaurados com a mesma <code>DATA_ENCRYPTION_KEY</code> deste servidor.
                    </p>
                  </div>
                )}

                <p style={{ fontSize: '0.73rem', color: 'var(--muted)', margin: 0, lineHeight: 1.45 }}>
                  Comandos no celular: <code>/menu</code>, <code>/status</code>, <code>/offline</code>, <code>/vpns</code>, <code>/parceiros</code>, <code>/relatorios</code>
                  {hasFeat('voip_center') ? <>, <code>/voip</code>, <code>/voippdf</code></> : null}
                  {hasFeat('digifort') ? <>, <code>/final &lt;parceiro&gt;</code>, <code>/final separados</code>, <code>/cftv</code></> : null}, <code>/equipamentos</code>, <code>/backup</code>.
                </p>
              </div>
            )}

            {tab === 'digifort' && (
              <>
                <div className="form-group sip-toggle-container">
                  <label className="custom-toggle">
                    <input type="checkbox" checked={digifortEnabled} onChange={(e) => setDigifortEnabled(e.target.checked)} />
                    <span className="toggle-slider"></span>
                    <span className={`toggle-label ${digifortEnabled ? 'active' : ''}`}>
                      Ativar integração Digifort (sob demanda e relatório diário — 0% de carga em segundo plano)
                    </span>
                  </label>
                </div>

                <div className="form-grid-2">
                  <div className="form-group">
                    <label>IP / Host do Servidor Digifort</label>
                    <input
                      type="text"
                      placeholder="Ex: 172.16.0.56"
                      value={digifortHost}
                      onChange={(e) => setDigifortHost(e.target.value)}
                      maxLength={100}
                    />
                  </div>
                  <div className="form-group">
                    <label>Porta API HTTP (padrão 8601)</label>
                    <input
                      type="number"
                      min={1}
                      max={65535}
                      value={digifortPort}
                      onChange={(e) => setDigifortPort(Number(e.target.value) || 8601)}
                    />
                  </div>
                </div>

                <div className="form-grid-2">
                  <div className="form-group">
                    <label>Usuário (recomendado: somente leitura)</label>
                    <input
                      type="text"
                      placeholder="Ex: admin"
                      value={digifortUser}
                      onChange={(e) => setDigifortUser(e.target.value)}
                      maxLength={100}
                    />
                  </div>
                  <div className="form-group">
                    <label>Senha {digifortHasPass ? '(salva — vazio mantém a atual)' : ''}</label>
                    <input
                      type="password"
                      placeholder={digifortHasPass ? '••••••••••••' : 'Senha do Digifort'}
                      value={digifortPass}
                      onChange={(e) => setDigifortPass(e.target.value)}
                    />
                  </div>
                </div>

                <div className="form-group sip-toggle-container">
                  <label className="custom-toggle">
                    <input type="checkbox" checked={digifortPingDvrs} onChange={(e) => setDigifortPingDvrs(e.target.checked)} />
                    <span className="toggle-slider"></span>
                    <span className={`toggle-label ${digifortPingDvrs ? 'active' : ''}`}>
                      Executar Ping ICMP nos IPs dos DVRs/NVRs durante o teste e o relatório
                    </span>
                  </label>
                </div>

                <div className="form-group sip-toggle-container">
                  <label className="custom-toggle">
                    <input type="checkbox" checked={digifortDailyPdf} onChange={(e) => setDigifortDailyPdf(e.target.checked)} />
                    <span className="toggle-slider"></span>
                    <span className={`toggle-label ${digifortDailyPdf ? 'active' : ''}`}>
                      Enviar Relatório Diário de CFTV no Telegram (1 PDF único separado por parceiro)
                    </span>
                  </label>
                  {digifortDailyPdf && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: '0.5rem', marginTop: '0.45rem' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem' }}>
                        <span style={{ fontSize: '0.78rem', color: 'var(--muted)' }}>Horário diário:</span>
                        <input
                          type="time"
                          value={digifortDailyTime}
                          onChange={(e) => setDigifortDailyTime(e.target.value)}
                          style={{ width: '125px', padding: '0.35rem 0.5rem' }}
                        />
                        {digifortLastDailyDate && (
                          <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                            Último envio: {digifortLastDailyDate}
                          </span>
                        )}
                      </div>

                      <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.45rem', fontSize: '0.78rem', color: 'var(--text)', cursor: 'pointer' }}>
                        <input
                          type="checkbox"
                          checked={digifortDailyUnified}
                          onChange={(e) => setDigifortDailyUnified(e.target.checked)}
                        />
                        <span>
                          <strong>Relatório Final Unificado</strong> — incluir VPN, Faciais/SIP e Controladoras junto com o CFTV, tudo separado por Parceiro
                        </span>
                      </label>

                      <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                        <span style={{ fontSize: '0.74rem', color: 'var(--muted)' }}>
                          Parceiros no PDF diário (nenhum = todos):
                        </span>
                        {['__none__', ...availablePartners].map((pName) => {
                          const label = pName === '__none__' ? 'Próprios / Sem Parceiro' : pName;
                          const active = digifortDailyPartners.includes(pName);
                          return (
                            <button
                              key={pName}
                              type="button"
                              className={`filter-chip ${active ? 'active' : ''}`}
                              style={{ padding: '0.16rem 0.5rem', fontSize: '0.72rem' }}
                              onClick={() => {
                                setDigifortDailyPartners((prev) =>
                                  prev.includes(pName) ? prev.filter((x) => x !== pName) : [...prev, pName]
                                );
                              }}
                            >
                              {active ? '✓ ' : ''}{label}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                  )}
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap', marginTop: '0.25rem' }}>
                  <button type="button" className="secondary-btn" onClick={handleTestDigifort} disabled={testingDigifort}>
                    <Camera size={14} className={testingDigifort ? 'spin' : ''} /> {testingDigifort ? 'Testando...' : 'Testar Conexão Digifort'}
                  </button>
                  <button type="button" className="secondary-btn" onClick={handleSendDigifortPdfNow} disabled={sendingDigifortPdf}>
                    <FileText size={14} /> {sendingDigifortPdf ? 'Gerando e enviando...' : 'Enviar PDF CFTV no Telegram Agora'}
                  </button>
                </div>
                <p style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '0.35rem' }}>
                  A senha é salva criptografada (AES-256-GCM). Nenhuma consulta fica rodando em segundo plano: o Digifort só é consultado no horário diário ou sob demanda na aba <strong>CFTV (Digifort)</strong> em <em>Relatório Parceiros</em>.
                </p>
              </>
            )}

            {tab === 'branding' && (
              <>
                <div className="form-group">
                  <label>Nome da Empresa (cabeçalho e rodapé dos PDFs)</label>
                  <input
                    type="text"
                    maxLength={120}
                    value={companyName}
                    onChange={(e) => setCompanyName(e.target.value)}
                    placeholder="Ex: Grupo FOX Protege — Serviços e Sistemas"
                  />
                </div>

                <div className="form-group">
                  <label>Logo da Empresa nos Relatórios PDF (PNG ou JPG)</label>
                  <div style={{ display: 'flex', alignItems: 'center', gap: '0.75rem', flexWrap: 'wrap' }}>
                    {companyLogoBase64 && (
                      <img
                        src={companyLogoBase64}
                        alt="Logo preview"
                        style={{ width: 52, height: 52, objectFit: 'contain', background: '#0f172a', borderRadius: 8, padding: 4 }}
                      />
                    )}
                    <button
                      type="button"
                      className="secondary-btn"
                      onClick={() => logoInputRef.current?.click()}
                    >
                      <Upload size={14} /> Escolher nova logo
                    </button>
                    {companyLogoBase64 && (
                      <button
                        type="button"
                        className="secondary-btn"
                        onClick={() => setCompanyLogoBase64('')}
                      >
                        Usar logo padrão FOX Protege
                      </button>
                    )}
                    <input
                      ref={logoInputRef}
                      type="file"
                      accept="image/png,image/jpeg"
                      style={{ display: 'none' }}
                      onChange={handleLogoUpload}
                    />
                  </div>
                  <p style={{ fontSize: '0.74rem', color: 'var(--muted)', marginTop: '0.35rem' }}>
                    Se nenhuma imagem nova for enviada, o sistema usa automaticamente o escudo padrão da Grupo FOX Protege.
                  </p>
                </div>
              </>
            )}

            {tab === 'license' && (
              <>
                <div style={{
                  padding: '0.85rem 1rem',
                  borderRadius: 10,
                  background: 'rgba(15, 23, 42, 0.55)',
                  border: '1px solid var(--border)',
                  marginBottom: '1rem',
                  display: 'grid',
                  gap: '0.4rem',
                  fontSize: '0.84rem',
                }}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                    <strong>Status da Licença:</strong>
                    <span style={{
                      padding: '2px 10px',
                      borderRadius: 999,
                      fontSize: '0.75rem',
                      fontWeight: 600,
                      background: !licInfo?.enforced
                        ? 'rgba(59,130,246,0.18)'
                        : licInfo.active
                          ? (licInfo.status === 'warning' ? 'rgba(245,158,11,0.2)' : 'rgba(16,185,129,0.2)')
                          : 'rgba(239,68,68,0.2)',
                      color: !licInfo?.enforced
                        ? '#60a5fa'
                        : licInfo.active
                          ? (licInfo.status === 'warning' ? '#fbbf24' : '#34d399')
                          : '#f87171',
                    }}>
                      {!licInfo?.enforced
                        ? 'Livre (sem chave vinculada)'
                        : licInfo.active
                          ? (licInfo.status === 'warning' ? 'Aviso / Carência' : 'Ativa')
                          : `Bloqueada (${licInfo.status || 'inativa'})`}
                    </span>
                  </div>
                  {licInfo?.clientName && (
                    <div><span style={{ color: 'var(--muted)' }}>Cliente:</span> <strong>{licInfo.clientName}</strong></div>
                  )}
                  {licInfo?.licenseKeyMasked && (
                    <div><span style={{ color: 'var(--muted)' }}>Chave:</span> <code>{licInfo.licenseKeyMasked}</code></div>
                  )}
                  {licInfo?.expiresAt && (
                    <div><span style={{ color: 'var(--muted)' }}>Validade:</span> {new Date(licInfo.expiresAt).toLocaleDateString('pt-BR')}</div>
                  )}
                  {licInfo?.limits && (
                    <div>
                      <span style={{ color: 'var(--muted)' }}>Limites:</span>{' '}
                      Condomínios: <strong>{licInfo.limits.maxCondos > 0 ? licInfo.limits.maxCondos : 'Ilimitado'}</strong> •{' '}
                      Usuários: <strong>{licInfo.limits.maxUsers > 0 ? licInfo.limits.maxUsers : 'Ilimitado'}</strong>
                    </div>
                  )}
                  {licInfo?.offlineMode && (
                    <div style={{ color: '#fbbf24', fontSize: '0.78rem' }}>
                      Modo offline ativo{licInfo.validUntil ? ` — válido até ${new Date(licInfo.validUntil).toLocaleString('pt-BR')}` : ''}
                    </div>
                  )}
                </div>

                <div className="form-group">
                  <label>Chave de Licença (para ativar ou trocar)</label>
                  <input
                    type="text"
                    placeholder="Ex: IDP-ABCD-EFGH-IJKL"
                    value={licKeyInput}
                    onChange={(e) => setLicKeyInput(e.target.value)}
                    style={{ fontFamily: 'monospace' }}
                  />
                </div>

                <div className="form-group">
                  <label>URL do Servidor de Licenças</label>
                  <input
                    type="text"
                    placeholder="https://painel.taild919a9.ts.net/api/license"
                    value={licServerInput}
                    onChange={(e) => setLicServerInput(e.target.value)}
                  />
                </div>

                <div style={{ display: 'flex', gap: '0.5rem', flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    className="primary-btn"
                    onClick={handleActivateLicense}
                    disabled={licBusy}
                  >
                    <KeyRound size={14} /> {licBusy ? 'Validando...' : 'Ativar Chave'}
                  </button>
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={handleRefreshLicense}
                    disabled={licBusy}
                  >
                    <RefreshCw size={14} /> Sincronizar Licença Agora
                  </button>
                </div>
              </>
            )}
          </div>
        )}

        <div className="modal-actions">
          <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
          {tab === 'telegram' && (
            <button type="button" className="secondary-btn" onClick={handleTestTelegram} disabled={testing || loading}>
              <Send size={14} /> {testing ? 'Testando...' : 'Testar envio'}
            </button>
          )}
          <button type="button" className="primary-btn" onClick={handleSaveAll} disabled={saving || loading}>
            {saving ? 'Salvando...' : 'Salvar Configurações'}
          </button>
        </div>
      </div>
    </div>
  );
}
