import { useState, useMemo } from 'react';
import {
  FileText, RefreshCw, MessageCircle, CheckCircle2, AlertTriangle, X, Building2,
  Users, Plus, Pencil, Trash2, Phone, Camera, Save,
} from 'lucide-react';
import api from '../api/client';

const TYPE_LABEL = {
  vpn: 'VPN',
  voip: 'VoIP',
  nvr: 'NVR/DVR',
  facial: 'Facial',
  centralizadora: 'Controladora',
};

function normalizePartner(val) {
  return String(val || '').trim().replace(/\s+/g, ' ');
}

function formatWhatsapp(digits) {
  const clean = String(digits || '').replace(/[^\d]/g, '');
  if (!clean) return '';
  if (clean.length === 13 && clean.startsWith('55')) {
    return `+55 (${clean.slice(2, 4)}) ${clean.slice(4, 9)}-${clean.slice(9)}`;
  }
  if (clean.length === 12 && clean.startsWith('55')) {
    return `+55 (${clean.slice(2, 4)}) ${clean.slice(4, 8)}-${clean.slice(8)}`;
  }
  return `+${clean}`;
}

export default function PartnerReportModal({
  condos = [],
  partnersList = [],
  role,
  companyName,
  onSavePartner,
  onDeletePartner,
  onClose,
}) {
  const [tab, setTab] = useState('report'); // report | digifort | partners
  const [partner, setPartner] = useState('');
  const [selectedIds, setSelectedIds] = useState(() => condos.map((c) => c.id));
  const [liveCheck, setLiveCheck] = useState(true);
  const [includeDigifort, setIncludeDigifort] = useState(true);
  const [groupByPartner, setGroupByPartner] = useState(true);
  const [showIp, setShowIp] = useState(false);
  const [onlyIssues, setOnlyIssues] = useState(false);
  const [loadingPdf, setLoadingPdf] = useState(false);
  const [loadingWa, setLoadingWa] = useState(false);
  const [feedback, setFeedback] = useState(null);

  // Estado da aba CFTV (Digifort)
  const [digiData, setDigiData] = useState(null);
  const [digiLoading, setDigiLoading] = useState(false);
  const [digiSaving, setDigiSaving] = useState(false);
  const [digiPdfLoading, setDigiPdfLoading] = useState(false);
  const [digiPartnerFilter, setDigiPartnerFilter] = useState(''); // '' = todos | '__none__' = próprios | nome
  const [digiTypeFilter, setDigiTypeFilter] = useState('all'); // all | PR | PF | failing
  const [digiEdits, setDigiEdits] = useState({}); // dvrKey -> { partner, ignored }
  const [digiSelectedKeys, setDigiSelectedKeys] = useState([]); // dvrKeys incluídos no PDF/WhatsApp
  const [digiPing, setDigiPing] = useState(true);

  // Formulário de cadastro/edição de parceiro com WhatsApp
  const [editingPartnerId, setEditingPartnerId] = useState(null);
  const [pName, setPName] = useState('');
  const [pWhatsapp, setPWhatsapp] = useState('');
  const [savingPartner, setSavingPartner] = useState(false);

  // Mapa de parceiros cadastrados (chave lowercase -> registro { id, name, whatsapp })
  const partnerRecordByKey = useMemo(() => {
    const map = new Map();
    partnersList.forEach((p) => {
      const clean = normalizePartner(p.name);
      if (clean) map.set(clean.toLowerCase(), p);
    });
    return map;
  }, [partnersList]);

  // Lista única de parceiros (união da tabela partners + campo partner dos condomínios)
  const partners = useMemo(() => {
    const map = new Map();
    partnersList.forEach((p) => {
      const clean = normalizePartner(p.name);
      if (clean) map.set(clean.toLowerCase(), clean);
    });
    condos.forEach((c) => {
      const clean = normalizePartner(c.partner);
      if (!clean) return;
      const key = clean.toLowerCase();
      if (!map.has(key)) map.set(key, clean);
    });
    return Array.from(map.values()).sort((a, b) => a.localeCompare(b, 'pt-BR'));
  }, [condos, partnersList]);

  const selectedPartnerRecord = partner ? partnerRecordByKey.get(partner.toLowerCase()) || null : null;
  const selectedPartnerWa = selectedPartnerRecord?.whatsapp || '';

  const visibleCondos = useMemo(() => {
    const list = !partner
      ? condos
      : condos.filter((c) => normalizePartner(c.partner).toLowerCase() === partner.toLowerCase());
    return [...list].sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'));
  }, [condos, partner]);

  const visibleIdSet = useMemo(() => new Set(visibleCondos.map((c) => c.id)), [visibleCondos]);
  const effectiveSelectedIds = useMemo(
    () => selectedIds.filter((id) => visibleIdSet.has(id)),
    [selectedIds, visibleIdSet]
  );

  const handlePartnerChange = (nextPartner) => {
    setPartner(nextPartner);
    const matching = !nextPartner
      ? condos
      : condos.filter((c) => normalizePartner(c.partner).toLowerCase() === nextPartner.toLowerCase());
    setSelectedIds(matching.map((c) => c.id));
  };

  const toggleCondo = (id) => {
    setSelectedIds((prev) =>
      prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]
    );
  };

  const buildParams = () => {
    const params = {
      liveCheck: String(liveCheck),
      condoIds: effectiveSelectedIds.join(','),
    };
    if (partner) params.partner = partner;
    return params;
  };

  const handleDownloadPdf = async () => {
    if (effectiveSelectedIds.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos 1 condomínio na lista.' });
      return;
    }
    setLoadingPdf(true);
    setFeedback(null);
    try {
      const res = includeDigifort
        ? await api.post(
            '/digifort/final-report-pdf',
            {
              condoIds: effectiveSelectedIds,
              partner: partner || undefined,
              liveCheck,
              includeDigifort: true,
              pingDvrs: true,
              showIp,
              onlyIssues,
              groupByPartner,
            },
            { responseType: 'blob' }
          )
        : await api.get('/events/status-report-pdf', {
            params: buildParams(),
            responseType: 'blob',
          });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const suffix = partner ? `_${partner.replace(/[^a-zA-Z0-9_-]/g, '_')}` : '';
      const prefix = includeDigifort ? 'relatorio_final_acesso_cftv' : 'relatorio_equipamentos';
      a.download = `${prefix}${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', text: includeDigifort ? 'Relatório Final (Acesso + CFTV) baixado com sucesso!' : 'Relatório PDF gerado e baixado com sucesso!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao gerar o PDF.' });
    } finally {
      setLoadingPdf(false);
    }
  };

  const handleOpenWhatsApp = async () => {
    if (effectiveSelectedIds.length === 0) {
      setFeedback({ type: 'error', text: 'Selecione pelo menos 1 condomínio na lista.' });
      return;
    }
    setLoadingWa(true);
    setFeedback(null);
    try {
      const { data } = await api.get('/events/status-summary', { params: buildParams() });
      const list = data?.condos || [];
      const brand = companyName || 'Grupo FOX Protege';
      const nowStr = new Date().toLocaleString('pt-BR');

      const lines = [
        `*${brand}*`,
        `*Relatório de Situação dos Equipamentos*`,
        `Escopo: ${data?.scopeLabel || 'Condomínios selecionados'}`,
        `Data: ${nowStr}${data?.liveCheck ? ' (Teste ao vivo)' : ''}`,
        '',
      ];

      list.forEach((c) => {
        const devs = c.devices || [];
        const ok = devs.filter((d) => d.status === 'online' && !(d.sip_enabled && d.sip_registered === false)).length;
        lines.push(`*${c.name}* (${ok}/${devs.length} online)`);
        if (devs.length === 0) {
          lines.push('  • Sem equipamentos cadastrados');
        } else {
          devs.forEach((d) => {
            const isSipOff = d.type === 'facial' && d.sip_enabled && d.sip_registered === false;
            const icon = d.status === 'online' && !isSipOff ? '✅' : isSipOff ? '⚠️' : '🔴';
            const st = d.status === 'online' && !isSipOff ? 'ONLINE' : isSipOff ? 'SIP OFF' : 'OFFLINE';
            const lat = d.latency != null ? ` (${d.latency}ms)` : '';
            lines.push(`  ${icon} [${TYPE_LABEL[d.type] || d.type}] ${d.name} — ${st}${lat}`);
          });
        }
        lines.push('');
      });

      const text = lines.join('\n').trim();
      if (navigator.clipboard?.writeText) {
        navigator.clipboard.writeText(text).catch(() => {});
      }
      const waBase = selectedPartnerWa ? `https://wa.me/${selectedPartnerWa}` : 'https://wa.me/';
      window.open(`${waBase}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
      setFeedback({
        type: 'ok',
        text: selectedPartnerWa
          ? `WhatsApp aberto direto na conversa de ${partner} (${formatWhatsapp(selectedPartnerWa)})!`
          : 'WhatsApp aberto com o resumo pronto (e copiado para a área de transferência)!',
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao gerar resumo.' });
    } finally {
      setLoadingWa(false);
    }
  };

  const handleScanDigifort = async () => {
    setDigiLoading(true);
    setFeedback(null);
    try {
      const { data } = await api.get('/digifort/scan', {
        params: { ping: String(digiPing), includeIgnored: 'true' },
      });
      setDigiData(data);
      const initialEdits = {};
      const initialSelected = [];
      (data?.dvrs || []).forEach((d) => {
        initialEdits[d.dvrKey] = {
          partner: d.partner || '',
          condo_id: d.condoId != null ? String(d.condoId) : '',
          ignored: Boolean(d.ignored),
        };
        if (!d.ignored) initialSelected.push(d.dvrKey);
      });
      setDigiEdits(initialEdits);
      setDigiSelectedKeys(initialSelected);
      const s = data?.summary || {};
      setFeedback({
        type: 'ok',
        text: `Teste concluído: ${s.totalDvrs || 0} DVRs/NVRs • ${s.workingCameras || 0}/${s.activeCameras || 0} câmeras funcionando.`,
      });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao consultar o Digifort.' });
    } finally {
      setDigiLoading(false);
    }
  };

  const handleSaveDigiMappings = async () => {
    if (!digiData?.dvrs?.length) return;
    setDigiSaving(true);
    setFeedback(null);
    try {
      const mappings = digiData.dvrs.map((d) => {
        const ed = digiEdits[d.dvrKey] || {};
        return {
          dvr_key: d.dvrKey,
          dvr_name: d.dvrName,
          dvr_ip: d.dvrIp || '',
          portaria_type: d.portariaType || '',
          partner: ed.partner ?? d.partner ?? '',
          condo_id: ed.condo_id !== undefined ? (ed.condo_id ? Number(ed.condo_id) : null) : (d.condoId ?? null),
          ignored: ed.ignored != null ? Boolean(ed.ignored) : Boolean(d.ignored),
        };
      });
      await api.put('/digifort/mappings', { mappings });
      // Atualiza localmente mantendo o resultado do último teste
      setDigiData((prev) => {
        if (!prev) return prev;
        const nextDvrs = prev.dvrs.map((d) => {
          const ed = digiEdits[d.dvrKey] || {};
          const nextCondoId = ed.condo_id !== undefined
            ? (ed.condo_id ? Number(ed.condo_id) : null)
            : (d.condoId ?? null);
          return {
            ...d,
            partner: ed.partner ?? d.partner ?? '',
            condoId: nextCondoId,
            ignored: ed.ignored != null ? Boolean(ed.ignored) : Boolean(d.ignored),
            mapped: true,
          };
        });
        return { ...prev, dvrs: nextDvrs };
      });
      // Remove da seleção de relatório qualquer DVR marcado como Ignorado
      setDigiSelectedKeys((prev) =>
        prev.filter((k) => !digiEdits[k]?.ignored)
      );
      setFeedback({ type: 'ok', text: `Vínculos de ${mappings.length} DVR(s) salvos com sucesso!` });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao salvar vínculos.' });
    } finally {
      setDigiSaving(false);
    }
  };

  const digiSelectedSet = useMemo(() => new Set(digiSelectedKeys), [digiSelectedKeys]);

  const digiPartnerChipGroups = useMemo(() => {
    const allDvrs = digiData?.dvrs || [];
    const map = new Map();
    allDvrs.forEach((d) => {
      const ed = digiEdits[d.dvrKey];
      const effIgnored = ed ? ed.ignored : Boolean(d.ignored);
      if (effIgnored) return;
      const effPartner = ed ? ed.partner : (d.partner || '');
      const key = effPartner ? effPartner.toLowerCase() : '__none__';
      const label = effPartner || 'Próprios / Sem Parceiro';
      if (!map.has(key)) map.set(key, { key, label, isUnassigned: !effPartner, keys: [] });
      map.get(key).keys.push(d.dvrKey);
    });
    return Array.from(map.values()).sort((a, b) => {
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.label.localeCompare(b.label, 'pt-BR');
    });
  }, [digiData, digiEdits]);

  const handleDownloadDigifortPdf = async () => {
    const selectedSet = new Set(digiSelectedKeys);
    const nonIgnoredKeys = (digiData?.dvrs || [])
      .filter((d) => {
        const ed = digiEdits[d.dvrKey];
        const effIgnored = ed ? ed.ignored : Boolean(d.ignored);
        return !effIgnored;
      })
      .map((d) => d.dvrKey);

    const effectiveKeys = digiData
      ? nonIgnoredKeys.filter((k) => selectedSet.has(k))
      : [];

    if (digiData && effectiveKeys.length === 0) {
      setFeedback({ type: 'error', text: 'Marque pelo menos 1 DVR ou parceiro para gerar o relatório.' });
      return;
    }

    setDigiPdfLoading(true);
    setFeedback(null);
    try {
      const payload = { ping: digiPing };
      if (digiData) {
        payload.dvrKeys = effectiveKeys;
        const selectedPartners = Array.from(
          new Set(
            (digiData.dvrs || [])
              .filter((d) => effectiveKeys.includes(d.dvrKey))
              .map((d) => (digiEdits[d.dvrKey]?.partner ?? d.partner ?? '') || '__none__')
          )
        );
        if (selectedPartners.length > 0 && selectedPartners.length < digiPartnerChipGroups.length) {
          payload.partners = selectedPartners;
        }
      } else if (digiPartnerFilter) {
        payload.partner = digiPartnerFilter;
      }

      const res = await api.post('/digifort/report-pdf', payload, {
        responseType: 'blob',
      });
      const blob = new Blob([res.data], { type: 'application/pdf' });
      const url = window.URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      const singlePartner = payload.partners?.length === 1 && payload.partners[0] !== '__none__'
        ? payload.partners[0]
        : (payload.partner && payload.partner !== '__none__' ? payload.partner : '');
      const suffix = singlePartner ? `_${singlePartner.replace(/[^a-zA-Z0-9_-]/g, '_')}` : '';
      a.download = `relatorio_cftv_digifort${suffix}_${new Date().toISOString().slice(0, 10)}.pdf`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.URL.revokeObjectURL(url);
      setFeedback({ type: 'ok', text: 'Relatório PDF de CFTV gerado e baixado!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao gerar PDF de CFTV.' });
    } finally {
      setDigiPdfLoading(false);
    }
  };

  const toggleDigiDvrKey = (dvrKey) => {
    setDigiSelectedKeys((prev) =>
      prev.includes(dvrKey) ? prev.filter((k) => k !== dvrKey) : [...prev, dvrKey]
    );
  };

  const toggleDigiGroupKeys = (keys) => {
    const allChecked = keys.length > 0 && keys.every((k) => digiSelectedSet.has(k));
    setDigiSelectedKeys((prev) => {
      if (allChecked) {
        const drop = new Set(keys);
        return prev.filter((k) => !drop.has(k));
      }
      return Array.from(new Set([...prev, ...keys]));
    });
  };

  const getDigiConnLabel = (d) => {
    if (d.pingOnline === true) return { text: `${d.pingLatency != null ? d.pingLatency : 1}ms`, cls: 'status-online' };
    if (d.connectionType === 'cloud') return { text: 'Nuvem P2P', cls: 'status-checking' };
    if (d.pingOnline === false && d.workingCameras > 0) return { text: 'ICMP bloq.', cls: 'status-checking' };
    if (d.pingOnline === false) return { text: 'Sem ping', cls: 'status-offline' };
    return null;
  };

  const digiVisibleGroups = useMemo(() => {
    const allDvrs = digiData?.dvrs || [];
    const filtered = allDvrs.filter((d) => {
      const ed = digiEdits[d.dvrKey];
      const effPartner = ed ? ed.partner : (d.partner || '');
      const effIgnored = ed ? ed.ignored : Boolean(d.ignored);
      if (effIgnored && role !== 'admin') return false;

      if (digiPartnerFilter === '__none__' && effPartner) return false;
      if (digiPartnerFilter && digiPartnerFilter !== '__none__' && effPartner.toLowerCase() !== digiPartnerFilter.toLowerCase()) {
        return false;
      }
      if (digiTypeFilter === 'PR' && d.portariaType !== 'PR') return false;
      if (digiTypeFilter === 'PF' && d.portariaType !== 'PF') return false;
      if (digiTypeFilter === 'failing' && !(d.offlineCameras > 0 || d.pingOnline === false)) return false;
      return true;
    });

    const map = new Map();
    filtered.forEach((d) => {
      const ed = digiEdits[d.dvrKey];
      const effPartner = ed ? ed.partner : (d.partner || '');
      const effIgnored = ed ? ed.ignored : Boolean(d.ignored);
      const key = effIgnored ? '__ignored__' : (effPartner ? effPartner.toLowerCase() : '__none__');
      const label = effIgnored ? 'Ignorados' : (effPartner || 'Próprios / Sem Parceiro');
      if (!map.has(key)) map.set(key, { key, label, isUnassigned: !effPartner && !effIgnored, isIgnored: effIgnored, dvrs: [] });
      map.get(key).dvrs.push({ ...d, effPartner, effIgnored });
    });

    return Array.from(map.values()).sort((a, b) => {
      if (a.isIgnored !== b.isIgnored) return a.isIgnored ? 1 : -1;
      if (a.isUnassigned !== b.isUnassigned) return a.isUnassigned ? 1 : -1;
      return a.label.localeCompare(b.label, 'pt-BR');
    });
  }, [digiData, digiEdits, digiPartnerFilter, digiTypeFilter, role]);

  const handleDigifortWhatsApp = () => {
    const selectedGroups = digiVisibleGroups
      .filter((g) => !g.isIgnored)
      .map((g) => ({ ...g, dvrs: g.dvrs.filter((d) => digiSelectedSet.has(d.dvrKey)) }))
      .filter((g) => g.dvrs.length > 0);

    if (selectedGroups.length === 0) {
      setFeedback({ type: 'error', text: 'Marque pelo menos 1 DVR/parceiro para enviar no WhatsApp.' });
      return;
    }
    const brand = companyName || 'Grupo FOX Protege';
    const scopeTxt = selectedGroups.length === 1
      ? selectedGroups[0].label
      : `${selectedGroups.length} parceiros selecionados`;
    const lines = [
      `*${brand}*`,
      `*Relatório CFTV — DVRs e Câmeras (Digifort)*`,
      `Escopo: ${scopeTxt}`,
      `Data: ${new Date().toLocaleString('pt-BR')}`,
      '',
    ];

    selectedGroups.forEach((g) => {
      lines.push(`*${g.label}* (${g.dvrs.length} DVR${g.dvrs.length !== 1 ? 's' : ''})`);
      g.dvrs.forEach((d) => {
        const icon = d.status === 'ok' ? '✅' : d.status === 'partial' ? '⚠️' : '🔴';
        const tag = d.portariaType ? `[${d.portariaType}] ` : '';
        const conn = getDigiConnLabel(d);
        const connTxt = conn ? ` • ${conn.text}` : '';
        lines.push(`  ${icon} ${tag}${d.dvrName} — ${d.workingCameras}/${d.activeCameras} câm${connTxt}`);
        if (d.offlineCameras > 0 && d.failingCameras?.length) {
          const fails = d.failingCameras.slice(0, 6).map((c) => c.shortLabel).join(', ');
          const more = d.failingCameras.length > 6 ? ` +${d.failingCameras.length - 6}` : '';
          lines.push(`     ↳ Falhas: ${fails}${more}`);
        }
      });
      lines.push('');
    });

    const text = lines.join('\n').trim();
    if (navigator.clipboard?.writeText) {
      navigator.clipboard.writeText(text).catch(() => {});
    }
    const singlePartnerName = selectedGroups.length === 1 && !selectedGroups[0].isUnassigned
      ? selectedGroups[0].label
      : '';
    const targetRec = singlePartnerName
      ? partnerRecordByKey.get(singlePartnerName.toLowerCase())
      : null;
    const waBase = targetRec?.whatsapp ? `https://wa.me/${targetRec.whatsapp}` : 'https://wa.me/';
    window.open(`${waBase}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
    setFeedback({
      type: 'ok',
      text: targetRec?.whatsapp
        ? `WhatsApp aberto direto na conversa de ${singlePartnerName}!`
        : 'WhatsApp aberto com o resumo de CFTV pronto (e copiado)!',
    });
  };

  const handleSubmitPartner = async (e) => {
    e.preventDefault();
    if (!pName.trim()) {
      setFeedback({ type: 'error', text: 'Informe o nome do parceiro.' });
      return;
    }
    setSavingPartner(true);
    setFeedback(null);
    try {
      await onSavePartner({
        id: editingPartnerId || undefined,
        name: pName.trim(),
        whatsapp: pWhatsapp.trim(),
      });
      setEditingPartnerId(null);
      setPName('');
      setPWhatsapp('');
      setFeedback({ type: 'ok', text: 'Parceiro salvo com sucesso!' });
    } catch (err) {
      setFeedback({ type: 'error', text: err.response?.data?.error || 'Erro ao salvar parceiro.' });
    } finally {
      setSavingPartner(false);
    }
  };

  return (
    <div className="modal-overlay" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="modal" style={{ maxWidth: tab === 'digifort' ? '820px' : '560px', maxHeight: '90vh', overflowY: 'auto' }}>
        <div className="modal-header" style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', marginBottom: '1rem' }}>
          <div>
            <h2>
              <span className="modal-icon"><FileText size={18} /></span>
              Relatório Parceiros &amp; NVRs
            </h2>
            <p>Teste ao vivo por condomínio e envio direto para o WhatsApp do parceiro</p>
          </div>
          <button type="button" className="icon-btn icon-btn-sm" onClick={onClose} title="Fechar">
            <X size={14} />
          </button>
        </div>

        <div className="filter-chips" style={{ marginBottom: '1rem' }}>
          <button
            type="button"
            className={`filter-chip ${tab === 'report' ? 'active' : ''}`}
            onClick={() => { setTab('report'); setFeedback(null); }}
          >
            <FileText size={13} /> Emitir Relatório
          </button>
          <button
            type="button"
            className={`filter-chip ${tab === 'digifort' ? 'active' : ''}`}
            onClick={() => { setTab('digifort'); setFeedback(null); }}
          >
            <Camera size={13} /> CFTV (Digifort)
          </button>
          {role === 'admin' && (
            <button
              type="button"
              className={`filter-chip ${tab === 'partners' ? 'active' : ''}`}
              onClick={() => { setTab('partners'); setFeedback(null); }}
            >
              <Users size={13} /> Parceiros &amp; WhatsApp ({partnersList.length})
            </button>
          )}
        </div>

        {feedback && (
          <div
            style={{
              display: 'flex',
              alignItems: 'center',
              gap: '0.5rem',
              marginBottom: '1rem',
              padding: '0.65rem 0.75rem',
              borderRadius: 'var(--radius-sm)',
              fontSize: '0.82rem',
              color: feedback.type === 'ok' ? 'var(--online)' : 'var(--offline)',
              background: feedback.type === 'ok' ? 'rgba(34,197,94,0.1)' : 'rgba(239,68,68,0.1)',
            }}
          >
            {feedback.type === 'ok' ? <CheckCircle2 size={15} /> : <AlertTriangle size={15} />}
            <span>{feedback.text}</span>
          </div>
        )}

        {tab === 'report' ? (
          <>
            <div className="form-grid">
              <div className="form-group">
                <label>Filtrar por Parceiro</label>
                <select value={partner} onChange={(e) => handlePartnerChange(e.target.value)}>
                  <option value="">Todos os parceiros</option>
                  {partners.map((p) => {
                    const rec = partnerRecordByKey.get(p.toLowerCase());
                    return (
                      <option key={p.toLowerCase()} value={p}>
                        {p}{rec?.whatsapp ? ` (${formatWhatsapp(rec.whatsapp)})` : ''}
                      </option>
                    );
                  })}
                </select>
                {selectedPartnerWa && (
                  <span style={{ fontSize: '0.73rem', color: 'var(--primary)', display: 'inline-flex', alignItems: 'center', gap: '0.3rem' }}>
                    <Phone size={12} /> WhatsApp salvo: {formatWhatsapp(selectedPartnerWa)} (abre direto na conversa!)
                  </span>
                )}
              </div>

              <div className="form-group">
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                  <label style={{ margin: 0 }}>
                    Condomínios para testar e incluir ({effectiveSelectedIds.length}/{visibleCondos.length})
                  </label>
                  <div style={{ display: 'flex', gap: '0.65rem', fontSize: '0.75rem' }}>
                    <button type="button" className="report-link-btn" onClick={() => setSelectedIds(visibleCondos.map((c) => c.id))}>
                      Marcar todos
                    </button>
                    <button type="button" className="report-link-btn" onClick={() => setSelectedIds([])}>
                      Limpar
                    </button>
                  </div>
                </div>

                <div className="report-condo-checklist">
                  {visibleCondos.length === 0 ? (
                    <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '0.5rem' }}>
                      Nenhum condomínio encontrado.
                    </div>
                  ) : (
                    visibleCondos.map((c) => {
                      const checked = effectiveSelectedIds.includes(c.id);
                      const cleanPartner = normalizePartner(c.partner);
                      return (
                        <label key={c.id} className={`report-condo-check ${checked ? 'is-checked' : ''}`}>
                          <input
                            type="checkbox"
                            checked={checked}
                            onChange={() => toggleCondo(c.id)}
                          />
                          <Building2 size={13} style={{ flexShrink: 0, opacity: 0.75 }} />
                          <span className="report-condo-name">{c.name}</span>
                          {cleanPartner && <span className="report-condo-partner">{cleanPartner}</span>}
                        </label>
                      );
                    })
                  )}
                </div>
              </div>

              <div className="form-group sip-toggle-container" style={{ marginTop: '0.25rem' }}>
                <label className="custom-toggle">
                  <input
                    type="checkbox"
                    checked={liveCheck}
                    onChange={(e) => setLiveCheck(e.target.checked)}
                  />
                  <span className="toggle-slider"></span>
                  <span className={`toggle-label ${liveCheck ? 'active' : ''}`}>
                    Testar os aparelhos selecionados (Faciais, Controladoras e VPNs) ao vivo antes de gerar
                  </span>
                </label>
              </div>

              <div className="form-group sip-toggle-container" style={{ marginTop: '0.1rem' }}>
                <label className="custom-toggle">
                  <input
                    type="checkbox"
                    checked={includeDigifort}
                    onChange={(e) => setIncludeDigifort(e.target.checked)}
                  />
                  <span className="toggle-slider"></span>
                  <span className={`toggle-label ${includeDigifort ? 'active' : ''}`}>
                    Incluir DVRs e Câmeras do Digifort (Relatório Final Unificado — Acesso + CFTV separados por local)
                  </span>
                </label>
              </div>

              {includeDigifort && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.85rem', fontSize: '0.78rem', color: 'var(--muted-light)', paddingLeft: '0.25rem' }}>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={groupByPartner} onChange={(e) => setGroupByPartner(e.target.checked)} />
                    Separar seções por Parceiro
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={showIp} onChange={(e) => setShowIp(e.target.checked)} />
                    Mostrar IP (acesso)
                  </label>
                  <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', cursor: 'pointer' }}>
                    <input type="checkbox" checked={onlyIssues} onChange={(e) => setOnlyIssues(e.target.checked)} />
                    Só com pendências
                  </label>
                </div>
              )}
            </div>

            <div className="modal-actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
              <button
                type="button"
                className="secondary-btn"
                onClick={handleOpenWhatsApp}
                disabled={loadingPdf || loadingWa || effectiveSelectedIds.length === 0}
              >
                {loadingWa ? <RefreshCw size={14} className="spin" /> : <MessageCircle size={14} />}
                {loadingWa ? 'Testando...' : selectedPartnerWa ? `WhatsApp (${partner})` : 'Abrir no WhatsApp'}
              </button>
              <button
                type="button"
                className="primary-btn"
                onClick={handleDownloadPdf}
                disabled={loadingPdf || loadingWa || effectiveSelectedIds.length === 0}
              >
                {loadingPdf ? <RefreshCw size={14} className="spin" /> : <FileText size={14} />}
                {loadingPdf ? 'Testando e gerando...' : includeDigifort ? 'Baixar Relatório Final (PDF)' : 'Baixar PDF'}
              </button>
            </div>
          </>
        ) : tab === 'digifort' ? (
          <div>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', justifyContent: 'space-between', marginBottom: '0.85rem' }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center' }}>
                <button type="button" className="primary-btn" onClick={handleScanDigifort} disabled={digiLoading}>
                  <RefreshCw size={14} className={digiLoading ? 'spin' : ''} />
                  {digiLoading ? 'Consultando Digifort...' : 'Testar Digifort agora (DVRs + Câmeras)'}
                </button>
                <label style={{ display: 'inline-flex', alignItems: 'center', gap: '0.35rem', fontSize: '0.78rem', color: 'var(--muted-light)', cursor: 'pointer' }}>
                  <input type="checkbox" checked={digiPing} onChange={(e) => setDigiPing(e.target.checked)} />
                  Ping nos DVRs
                </label>
              </div>
              {digiData?.summary && (
                <div style={{ display: 'flex', gap: '0.45rem', flexWrap: 'wrap', fontSize: '0.75rem' }}>
                  <span className="status-badge status-checking">{digiData.summary.totalDvrs} DVRs</span>
                  <span className="status-badge status-online">
                    {digiData.summary.workingCameras}/{digiData.summary.activeCameras} Câm OK
                  </span>
                  {digiData.summary.offlineCameras > 0 && (
                    <span className="status-badge status-offline">{digiData.summary.offlineCameras} c/ falha</span>
                  )}
                </div>
              )}
            </div>

            {digiData && (
              <>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.5rem', alignItems: 'center', marginBottom: '0.55rem' }}>
                  <select
                    className="calls-select"
                    value={digiPartnerFilter}
                    onChange={(e) => setDigiPartnerFilter(e.target.value)}
                    style={{ minWidth: '190px' }}
                  >
                    <option value="">Ver todos os parceiros</option>
                    <option value="__none__">Próprios / Sem Parceiro</option>
                    {partners.map((p) => (
                      <option key={p.toLowerCase()} value={p}>{p}</option>
                    ))}
                  </select>

                  <div className="filter-chips" style={{ margin: 0 }}>
                    {[
                      { id: 'all', label: 'Todos' },
                      { id: 'PR', label: 'PR (Remota)' },
                      { id: 'PF', label: 'PF (Física)' },
                      { id: 'failing', label: 'Só com falha' },
                    ].map((f) => (
                      <button
                        key={f.id}
                        type="button"
                        className={`filter-chip ${digiTypeFilter === f.id ? 'active' : ''}`}
                        onClick={() => setDigiTypeFilter(f.id)}
                      >
                        {f.label}
                      </button>
                    ))}
                  </div>
                </div>

                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', justifyContent: 'space-between', gap: '0.45rem', marginBottom: '0.6rem', fontSize: '0.76rem' }}>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: '0.35rem', alignItems: 'center' }}>
                    <span style={{ color: 'var(--muted)' }}>Incluir no relatório:</span>
                    {digiPartnerChipGroups.map((pg) => {
                      const selCount = pg.keys.filter((k) => digiSelectedSet.has(k)).length;
                      const allSel = selCount === pg.keys.length && pg.keys.length > 0;
                      return (
                        <button
                          key={pg.key}
                          type="button"
                          className={`filter-chip ${allSel ? 'active' : ''}`}
                          style={{ padding: '0.18rem 0.55rem', fontSize: '0.73rem' }}
                          onClick={() => toggleDigiGroupKeys(pg.keys)}
                          title="Clique para marcar/desmarcar todos os DVRs deste parceiro no relatório"
                        >
                          {allSel ? '✓ ' : selCount > 0 ? '• ' : ''}{pg.label} ({selCount}/{pg.keys.length})
                        </button>
                      );
                    })}
                  </div>
                  <div style={{ display: 'flex', gap: '0.6rem', alignItems: 'center' }}>
                    <button
                      type="button"
                      className="report-link-btn"
                      onClick={() => setDigiSelectedKeys(digiPartnerChipGroups.flatMap((pg) => pg.keys))}
                    >
                      Marcar todos
                    </button>
                    <button
                      type="button"
                      className="report-link-btn"
                      onClick={() => setDigiSelectedKeys([])}
                    >
                      Limpar
                    </button>
                  </div>
                </div>
              </>
            )}

            <div style={{ maxHeight: '340px', overflowY: 'auto', border: '1px solid var(--border)', borderRadius: 'var(--radius-sm)', padding: '0.5rem' }}>
              {!digiData ? (
                <div style={{ textAlign: 'center', color: 'var(--muted)', padding: '2rem 1rem', fontSize: '0.84rem' }}>
                  Clique em <strong>&quot;Testar Digifort agora&quot;</strong> para listar os DVRs/NVRs e o status real de cada câmera.<br />
                  <span style={{ fontSize: '0.76rem' }}>Se ainda não configurou o servidor, acesse <strong>Configurações → Digifort (CFTV)</strong>.</span>
                </div>
              ) : digiVisibleGroups.length === 0 ? (
                <div style={{ textAlign: 'center', color: 'var(--muted)', padding: '1.5rem', fontSize: '0.82rem' }}>
                  Nenhum DVR encontrado para o filtro atual.
                </div>
              ) : (
                digiVisibleGroups.map((g) => {
                  const groupKeys = g.dvrs.map((d) => d.dvrKey);
                  const groupAllChecked = !g.isIgnored && groupKeys.length > 0 && groupKeys.every((k) => digiSelectedSet.has(k));
                  return (
                  <div key={g.key} style={{ marginBottom: '0.75rem' }}>
                    <div style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: '0.45rem',
                      fontSize: '0.75rem',
                      fontWeight: 700,
                      textTransform: 'uppercase',
                      letterSpacing: '0.04em',
                      color: g.isIgnored ? 'var(--muted)' : 'var(--primary)',
                      padding: '0.3rem 0.4rem',
                      borderBottom: '1px solid var(--border)',
                      marginBottom: '0.35rem',
                    }}>
                      {!g.isIgnored && (
                        <input
                          type="checkbox"
                          checked={groupAllChecked}
                          onChange={() => toggleDigiGroupKeys(groupKeys)}
                          title="Marcar/desmarcar todos os DVRs desta seção no relatório"
                          style={{ cursor: 'pointer' }}
                        />
                      )}
                      <span>{g.label} ({g.dvrs.length} DVR{g.dvrs.length !== 1 ? 's' : ''})</span>
                    </div>

                    {g.dvrs.map((d) => {
                      const conn = getDigiConnLabel(d);
                      const checked = !d.effIgnored && digiSelectedSet.has(d.dvrKey);
                      return (
                      <div
                        key={d.dvrKey}
                        style={{
                          display: 'flex',
                          flexWrap: 'wrap',
                          alignItems: 'center',
                          justifyContent: 'space-between',
                          gap: '0.5rem',
                          padding: '0.45rem 0.5rem',
                          borderBottom: '1px solid rgba(148,163,184,0.12)',
                          fontSize: '0.8rem',
                          opacity: d.effIgnored ? 0.5 : (checked ? 1 : 0.65),
                        }}
                      >
                        <div style={{ display: 'flex', alignItems: 'flex-start', gap: '0.45rem', flex: '1 1 260px', minWidth: 0 }}>
                          {!d.effIgnored && (
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleDigiDvrKey(d.dvrKey)}
                              style={{ marginTop: '0.18rem', cursor: 'pointer' }}
                              title="Incluir este DVR no relatório PDF/WhatsApp"
                            />
                          )}
                          <div style={{ minWidth: 0 }}>
                            <div style={{ display: 'flex', alignItems: 'center', gap: '0.35rem', flexWrap: 'wrap' }}>
                              {d.portariaType && (
                                <span style={{
                                  fontSize: '0.66rem',
                                  fontWeight: 700,
                                  padding: '0.1rem 0.35rem',
                                  borderRadius: 4,
                                  background: d.portariaType === 'PR' ? 'rgba(59,130,246,0.18)' : 'rgba(148,163,184,0.18)',
                                  color: d.portariaType === 'PR' ? '#60a5fa' : 'var(--muted-light)',
                                }}>
                                  {d.portariaType}
                                </span>
                              )}
                              <strong style={{ color: 'var(--text)' }}>{d.dvrName}</strong>
                              {conn && (
                                <span className={`status-badge ${conn.cls}`} style={{ fontSize: '0.66rem', padding: '0.08rem 0.38rem' }}>
                                  {conn.text}
                                </span>
                              )}
                            </div>
                            {d.offlineCameras > 0 && d.failingCameras?.length > 0 && (
                              <div style={{ fontSize: '0.72rem', color: 'var(--offline)', marginTop: '0.15rem' }}>
                                Falhas: {d.failingCameras.slice(0, 6).map((c) => c.shortLabel).join(', ')}
                                {d.failingCameras.length > 6 ? ` +${d.failingCameras.length - 6}` : ''}
                              </div>
                            )}
                          </div>
                        </div>

                        <div style={{ display: 'flex', alignItems: 'center', gap: '0.45rem', flexWrap: 'wrap' }}>
                          <span className={`status-badge ${d.status === 'ok' ? 'status-online' : d.status === 'partial' ? 'status-checking' : 'status-offline'}`}>
                            {d.workingCameras}/{d.activeCameras} Câm
                          </span>

                          {role === 'admin' && (
                            <>
                              <select
                                className="calls-select"
                                style={{ fontSize: '0.73rem', padding: '0.22rem 0.35rem', minWidth: '140px', maxWidth: '175px' }}
                                title="Vincular este DVR a um condomínio do ID Pulse (para o Relatório Final Unificado)"
                                value={digiEdits[d.dvrKey]?.condo_id ?? (d.condoId != null ? String(d.condoId) : '')}
                                onChange={(e) => {
                                  const nextCondoId = e.target.value;
                                  setDigiEdits((prev) => ({
                                    ...prev,
                                    [d.dvrKey]: {
                                      partner: prev[d.dvrKey]?.partner ?? d.partner ?? '',
                                      ignored: prev[d.dvrKey]?.ignored ?? Boolean(d.ignored),
                                      condo_id: nextCondoId,
                                    },
                                  }));
                                }}
                              >
                                <option value="">Sem condomínio</option>
                                {[...condos]
                                  .sort((a, b) => (a.name || '').localeCompare(b.name || '', 'pt-BR'))
                                  .map((c) => (
                                    <option key={c.id} value={String(c.id)}>{c.name}</option>
                                  ))}
                              </select>
                              <select
                                className="calls-select"
                                style={{ fontSize: '0.73rem', padding: '0.22rem 0.35rem', minWidth: '135px' }}
                                value={d.effIgnored ? '__ignore__' : (d.effPartner || '')}
                                onChange={(e) => {
                                  const val = e.target.value;
                                  setDigiEdits((prev) => ({
                                    ...prev,
                                    [d.dvrKey]: val === '__ignore__'
                                      ? { partner: '', condo_id: prev[d.dvrKey]?.condo_id ?? '', ignored: true }
                                      : { partner: val, condo_id: prev[d.dvrKey]?.condo_id ?? '', ignored: false },
                                  }));
                                  if (val === '__ignore__') {
                                    setDigiSelectedKeys((prev) => prev.filter((k) => k !== d.dvrKey));
                                  }
                                }}
                              >
                                <option value="">Próprio / Sem Parceiro</option>
                                {partners.map((p) => (
                                  <option key={p.toLowerCase()} value={p}>{p}</option>
                                ))}
                                <option value="__ignore__">Ignorar no relatório</option>
                              </select>
                            </>
                          )}
                        </div>
                      </div>
                      );
                    })}
                  </div>
                  );
                })
              )}
            </div>

            <div className="modal-actions" style={{ flexWrap: 'wrap', gap: '0.5rem' }}>
              <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
              {role === 'admin' && digiData?.dvrs?.length > 0 && (
                <button type="button" className="secondary-btn" onClick={handleSaveDigiMappings} disabled={digiSaving}>
                  <Save size={14} /> {digiSaving ? 'Salvando...' : 'Salvar Vínculos'}
                </button>
              )}
              <button type="button" className="secondary-btn" onClick={handleDigifortWhatsApp} disabled={!digiData || digiLoading}>
                <MessageCircle size={14} /> WhatsApp
              </button>
              <button type="button" className="primary-btn" onClick={handleDownloadDigifortPdf} disabled={digiPdfLoading || digiLoading}>
                {digiPdfLoading ? <RefreshCw size={14} className="spin" /> : <FileText size={14} />}
                {digiPdfLoading ? 'Gerando PDF...' : 'Baixar PDF CFTV'}
              </button>
            </div>
          </div>
        ) : (
          <div>
            <form onSubmit={handleSubmitPartner} className="form-grid" style={{ marginBottom: '1rem' }}>
              <div className="form-grid-2">
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>Nome do Parceiro</label>
                  <input
                    type="text"
                    placeholder="Ex: Empresa Parceira A"
                    value={pName}
                    onChange={(e) => setPName(e.target.value)}
                    maxLength={100}
                  />
                </div>
                <div className="form-group" style={{ marginBottom: 0 }}>
                  <label>WhatsApp (com DDD)</label>
                  <input
                    type="text"
                    placeholder="Ex: 15999990000"
                    value={pWhatsapp}
                    onChange={(e) => setPWhatsapp(e.target.value)}
                    maxLength={25}
                  />
                </div>
              </div>
              <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '0.5rem', marginTop: '0.5rem' }}>
                {editingPartnerId && (
                  <button
                    type="button"
                    className="secondary-btn"
                    onClick={() => { setEditingPartnerId(null); setPName(''); setPWhatsapp(''); }}
                  >
                    Cancelar edição
                  </button>
                )}
                <button type="submit" className="primary-btn" disabled={savingPartner}>
                  {editingPartnerId ? <><Pencil size={14} /> Salvar Parceiro</> : <><Plus size={14} /> Cadastrar Parceiro</>}
                </button>
              </div>
            </form>

            <div className="report-condo-checklist" style={{ maxHeight: '220px' }}>
              {partnersList.length === 0 ? (
                <div style={{ color: 'var(--muted)', fontSize: '0.8rem', padding: '0.6rem', textAlign: 'center' }}>
                  Nenhum parceiro cadastrado ainda. Cadastre acima para salvar o WhatsApp e evitar nomes duplicados.
                </div>
              ) : (
                partnersList.map((p) => (
                  <div
                    key={p.id}
                    className="report-condo-check"
                    style={{ justifyContent: 'space-between', cursor: 'default' }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', minWidth: 0 }}>
                      <strong style={{ fontSize: '0.84rem', color: 'var(--text)' }}>{p.name}</strong>
                      <span style={{ fontSize: '0.72rem', color: 'var(--muted)' }}>
                        {p.whatsapp ? formatWhatsapp(p.whatsapp) : 'Sem WhatsApp cadastrado'}
                      </span>
                    </div>
                    <div style={{ display: 'flex', gap: '0.3rem' }}>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm"
                        title="Editar parceiro"
                        onClick={() => {
                          setEditingPartnerId(p.id);
                          setPName(p.name);
                          setPWhatsapp(p.whatsapp || '');
                        }}
                      >
                        <Pencil size={12} />
                      </button>
                      <button
                        type="button"
                        className="icon-btn icon-btn-sm danger"
                        title="Excluir parceiro"
                        onClick={async () => {
                          try {
                            await onDeletePartner(p.id);
                            setFeedback({ type: 'ok', text: `Parceiro "${p.name}" removido.` });
                          } catch {
                            setFeedback({ type: 'error', text: 'Erro ao remover parceiro.' });
                          }
                        }}
                      >
                        <Trash2 size={12} />
                      </button>
                    </div>
                  </div>
                ))
              )}
            </div>

            <div className="modal-actions">
              <button type="button" className="secondary-btn" onClick={onClose}>Fechar</button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
