(() => {
  "use strict";

  const FEATURE_GROUPS = [
    {
      title: "Operação & Comunicação",
      items: [
        { key: "sip_calls", label: "Atendimentos (Picos) & SIP", desc: "Contagem de chamadas e monitoramento SIP" },
        { key: "voip_center", label: "Central VoIP (Softphone)", desc: "Atendimento multi-conta e IA pré-atendimento" },
        { key: "rtsp_popup", label: "Vídeo RTSP & Pop-up", desc: "Streaming ao vivo das faciais no atendimento" },
        { key: "agents", label: "Mesas / Agentes (TIP 125i)", desc: "Monitoramento de interfones de mesa" },
      ],
    },
    {
      title: "Integração & Relatórios",
      items: [
        { key: "digifort", label: "Digifort (CFTV / DVRs)", desc: "Consulta de câmeras, DVRs e status CFTV" },
        { key: "partner_reports", label: "Relatórios por Parceiro", desc: "PDFs e filtros separados por parceiro" },
        { key: "telegram", label: "Bot Telegram & PDFs Diários", desc: "Alertas em tempo real e comandos remotos" },
      ],
    },
    {
      title: "Painel & Identidade",
      items: [
        { key: "tv_mode", label: "Modo TV / Videowall", desc: "Visualização em tela cheia para operação" },
        { key: "handover", label: "Passagem de Plantão", desc: "Registro e histórico entre turnos" },
        { key: "branding", label: "Marca Própria (Logo/PDF)", desc: "Personalização de nome e logotipo" },
      ],
    },
  ];

  const ALL_FEATURES = FEATURE_GROUPS.flatMap((g) => g.items);

  const PRESETS = {
    basic: {
      sip_calls: false, voip_center: false, rtsp_popup: false, digifort: false,
      partner_reports: false, telegram: true, tv_mode: true, agents: false, handover: false, branding: false,
    },
    pro: {
      sip_calls: true, voip_center: false, rtsp_popup: true, digifort: false,
      partner_reports: true, telegram: true, tv_mode: true, agents: true, handover: true, branding: true,
    },
    full: {
      sip_calls: true, voip_center: true, rtsp_popup: true, digifort: true,
      partner_reports: true, telegram: true, tv_mode: true, agents: true, handover: true, branding: true,
    },
  };

  const ACTION_META = {
    LOGIN_OK: { cls: "b-active", label: "Login OK" },
    LOGIN_FALHO: { cls: "b-warning", label: "Login falho" },
    BRUTEFORCE_BLOQUEADO: { cls: "b-expired", label: "Brute-force" },
    LOGOUT: { cls: "b-neutral", label: "Logout" },
    CRIAR_LICENCA: { cls: "b-active", label: "Criada" },
    EDITAR_LICENCA: { cls: "b-prod", label: "Editada" },
    STATUS_ALTERADO: { cls: "b-warning", label: "Status" },
    RENOVAR_VALIDADE: { cls: "b-active", label: "Renovada" },
    RESET_MAQUINA: { cls: "b-prod", label: "Reset PC" },
    REGENERAR_CHAVE: { cls: "b-warning", label: "Nova chave" },
    EXCLUIR_LICENCA: { cls: "b-disabled", label: "Excluída" },
    MACHINE_MISMATCH: { cls: "b-expired", label: "PC divergente" },
    CHAVE_INVALIDA: { cls: "b-warning", label: "Chave inválida" },
    BACKUP_MANUAL: { cls: "b-prod", label: "Backup" },
  };

  let token = localStorage.getItem("lic_admin_token") || "";
  let licenses = [];
  let auditLogs = [];
  let backups = [];
  let meta = { publicKey: "", graceDays: 3, serverVersion: "2.0.0", uptimeSec: 0, products: [] };
  let activeTab = "licenses";
  let viewMode = localStorage.getItem("lic_view_mode") || "cards";
  let refreshTimer = null;
  let confirmResolver = null;

  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function toast(msg, kind = "ok") {
    const stack = $("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind === "warn" ? "warn" : kind === "err" ? "err" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.remove();
    }, 3200);
  }

  function askConfirm({ title = "Confirmar ação", text = "", okLabel = "Confirmar", danger = true }) {
    $("confirmTitle").textContent = title;
    $("confirmText").textContent = text;
    const okBtn = $("btnConfirmOk");
    okBtn.textContent = okLabel;
    okBtn.className = `btn ${danger ? "btn-err" : "btn-primary"}`;
    $("confirmOverlay").classList.remove("hidden");
    return new Promise((resolve) => {
      confirmResolver = resolve;
    });
  }

  function resolveConfirm(answer) {
    $("confirmOverlay").classList.add("hidden");
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(answer);
    }
  }

  async function api(url, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401 && !url.includes("/api/admin/login")) {
      clearSession();
      showLogin();
      throw new Error("Sessão expirada. Faça login novamente.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    return data;
  }

  function clearSession() {
    token = "";
    localStorage.removeItem("lic_admin_token");
    if (refreshTimer) {
      clearInterval(refreshTimer);
      refreshTimer = null;
    }
  }

  function showLogin() {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("lPass").focus();
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    startSessionRefresh();
    setViewMode(viewMode);
    loadAll();
  }

  function startSessionRefresh() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(async () => {
      if (!token) return;
      try {
        const res = await api("/api/admin/refresh", { method: "POST" });
        if (res?.token) {
          token = res.token;
          localStorage.setItem("lic_admin_token", token);
        }
      } catch { /* 401 já redireciona */ }
    }, 6 * 60 * 60 * 1000);
  }

  function formatRelative(iso) {
    if (!iso) return "Nunca acessou";
    const ms = Date.now() - new Date(iso).getTime();
    if (Number.isNaN(ms)) return iso;
    const min = Math.floor(ms / 60000);
    if (min < 1) return "Agora mesmo";
    if (min < 60) return `há ${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `há ${hr}h`;
    const d = Math.floor(hr / 24);
    return `há ${d}d`;
  }

  function formatDateTime(iso) {
    if (!iso) return "--";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("pt-BR");
  }

  function formatDateBr(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return "Vitalícia";
    const [y, m, d] = dateStr.split("-");
    return `${d}/${m}/${y}`;
  }

  function formatUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function isExpired(lic) {
    if (!lic.expiresAt || !/^\d{4}-\d{2}-\d{2}$/.test(lic.expiresAt)) return false;
    return new Date(`${lic.expiresAt}T23:59:59.999Z`).getTime() < Date.now();
  }

  function isExpiringSoon(lic) {
    if (!lic.expiresAt || !/^\d{4}-\d{2}-\d{2}$/.test(lic.expiresAt)) return false;
    if (lic.status === "disabled") return false;
    const expEnd = new Date(`${lic.expiresAt}T23:59:59.999Z`).getTime();
    const now = Date.now();
    return expEnd >= now && expEnd <= now + 7 * 86400 * 1000;
  }

  function isOnlineNow(lic) {
    if (!lic.lastSeenAt) return false;
    return Date.now() - new Date(lic.lastSeenAt).getTime() < 5 * 60 * 1000;
  }

  function isOnline24h(lic) {
    if (!lic.lastSeenAt) return false;
    return Date.now() - new Date(lic.lastSeenAt).getTime() < 86400 * 1000;
  }

  function initials(name) {
    const parts = String(name || "?").trim().split(/\s+/).filter(Boolean);
    if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
    return (parts[0][0] + parts[parts.length - 1][0]).toUpperCase();
  }

  function addDaysLocal(days) {
    const baseStr = $("fExpires").value;
    const today = new Date();
    today.setUTCHours(0, 0, 0, 0);
    let base = today;
    if (baseStr && /^\d{4}-\d{2}-\d{2}$/.test(baseStr)) {
      const parsed = new Date(`${baseStr}T00:00:00.000Z`);
      if (!Number.isNaN(parsed.getTime()) && parsed.getTime() > today.getTime()) {
        base = parsed;
      }
    }
    base.setUTCDate(base.getUTCDate() + days);
    return base.toISOString().slice(0, 10);
  }

  async function loadAll() {
    try {
      const [metaRes, listRes, auditRes, backupsRes] = await Promise.all([
        api("/api/admin/meta"),
        api("/api/admin/licenses"),
        api("/api/admin/audit?limit=150"),
        api("/api/admin/backups"),
      ]);
      meta = metaRes;
      licenses = listRes.licenses || [];
      auditLogs = auditRes.logs || [];
      backups = backupsRes.backups || [];
      updateMetaUi();
      renderProductFilter();
      renderKpis();
      renderLicenses();
      renderAudit();
      renderSystem();
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function loadAuditFiltered() {
    try {
      const params = new URLSearchParams({ limit: "200" });
      const act = $("auditAction").value;
      const q = $("auditSearch").value.trim();
      if (act) params.set("action", act);
      if (q) params.set("q", q);
      const res = await api(`/api/admin/audit?${params.toString()}`);
      auditLogs = res.logs || [];
      renderAudit();
    } catch (err) {
      toast(err.message, "err");
    }
  }

  function updateMetaUi() {
    $("serverVer").textContent = `ID Pulse License • v${meta.serverVersion || "2.0.0"}`;
    $("sidebarUptime").textContent = `Online • Uptime ${formatUptime(meta.uptimeSec)}`;
    $("navCountLicenses").textContent = String(licenses.length);
    $("navCountAudit").textContent = String(auditLogs.length);
  }

  function renderProductFilter() {
    const sel = $("qProduct");
    const current = sel.value;
    const products = Array.from(new Set(licenses.map((l) => l.product).filter(Boolean))).sort();
    sel.innerHTML = `<option value="">Todos os produtos</option>` +
      products.map((p) => `<option value="${esc(p)}">${esc(p)}</option>`).join("");
    if (products.includes(current)) sel.value = current;
  }

  function renderKpis() {
    const total = licenses.length;
    const active = licenses.filter((l) => l.status === "active").length;
    const warning = licenses.filter((l) => l.status === "warning").length;
    const disabled = licenses.filter((l) => l.status === "disabled").length;
    const expiring = licenses.filter((l) => isExpired(l) || isExpiringSoon(l)).length;
    const onlineNow = licenses.filter(isOnlineNow).length;
    const online24h = licenses.filter(isOnline24h).length;

    $("kpis").innerHTML = `
      <div class="kpi-card">
        <div>
          <div class="kpi-label">Total Clientes</div>
          <div class="kpi-val">${total}</div>
          <div class="kpi-sub">${new Set(licenses.map((l) => l.product)).size} produto(s)</div>
        </div>
        <div class="kpi-icon lime">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M17 21v-2a4 4 0 0 0-4-4H5a4 4 0 0 0-4 4v2"/><circle cx="9" cy="7" r="4"/><path d="M23 21v-2a4 4 0 0 0-3-3.87"/></svg>
        </div>
      </div>

      <div class="kpi-card">
        <div>
          <div class="kpi-label">Ativas</div>
          <div class="kpi-val" style="color:var(--online)">${active}</div>
          <div class="kpi-sub">Liberadas em produção</div>
        </div>
        <div class="kpi-icon green">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M22 11.08V12a10 10 0 1 1-5.93-9.14"/><polyline points="22 4 12 14.01 9 11.01"/></svg>
        </div>
      </div>

      <div class="kpi-card">
        <div>
          <div class="kpi-label">Em Aviso</div>
          <div class="kpi-val" style="color:var(--warning)">${warning}</div>
          <div class="kpi-sub">Faixa de alerta ativa</div>
        </div>
        <div class="kpi-icon amber">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><path d="M10.29 3.86L1.82 18a2 2 0 0 0 1.71 3h16.94a2 2 0 0 0 1.71-3L13.71 3.86a2 2 0 0 0-3.42 0z"/><line x1="12" y1="9" x2="12" y2="13"/><line x1="12" y1="17" x2="12.01" y2="17"/></svg>
        </div>
      </div>

      <div class="kpi-card">
        <div>
          <div class="kpi-label">Desativadas</div>
          <div class="kpi-val" style="color:var(--offline)">${disabled}</div>
          <div class="kpi-sub">Acesso bloqueado</div>
        </div>
        <div class="kpi-icon red">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><circle cx="12" cy="12" r="10"/><line x1="4.93" y1="4.93" x2="19.07" y2="19.07"/></svg>
        </div>
      </div>

      <div class="kpi-card">
        <div>
          <div class="kpi-label">Vencendo / Vencidas</div>
          <div class="kpi-val" style="color:${expiring > 0 ? "var(--warning)" : "var(--text)"}">${expiring}</div>
          <div class="kpi-sub">Próximos 7 dias ou expiradas</div>
        </div>
        <div class="kpi-icon amber">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="4" width="18" height="18" rx="2"/><line x1="16" y1="2" x2="16" y2="6"/><line x1="8" y1="2" x2="8" y2="6"/><line x1="3" y1="10" x2="21" y2="10"/></svg>
        </div>
      </div>

      <div class="kpi-card">
        <div>
          <div class="kpi-label">Online (24h)</div>
          <div class="kpi-val" style="color:var(--info)">${online24h}</div>
          <div class="kpi-sub">${onlineNow} agora (&lt;5 min)</div>
        </div>
        <div class="kpi-icon blue">
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><polyline points="22 12 18 12 15 21 9 3 6 12 2 12"/></svg>
        </div>
      </div>
    `;
  }

  function getFilteredLicenses() {
    const q = $("qSearch").value.trim().toLowerCase();
    const st = $("qStatus").value;
    const prod = $("qProduct").value;
    const pres = $("qPresence").value;

    return licenses.filter((l) => {
      if (st && l.status !== st) return false;
      if (prod && l.product !== prod) return false;
      if (pres === "online_now" && !isOnlineNow(l)) return false;
      if (pres === "online_24h" && !isOnline24h(l)) return false;
      if (pres === "expiring" && !isExpiringSoon(l)) return false;
      if (pres === "expired" && !isExpired(l)) return false;
      if (q) {
        const hay = `${l.clientName} ${l.licenseKey} ${l.contact} ${l.product} ${l.lastHostname} ${l.lastIp} ${l.notes}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function renderStatusBadge(l) {
    if (isExpired(l) && l.status !== "disabled") {
      return `<span class="badge b-expired">Vencida</span>`;
    }
    if (l.status === "active") return `<span class="badge b-active">Ativa</span>`;
    if (l.status === "warning") return `<span class="badge b-warning">Aviso</span>`;
    return `<span class="badge b-disabled">Desativada</span>`;
  }

  function renderLicenses() {
    const list = getFilteredLicenses();
    const container = $("licensesContainer");

    if (list.length === 0) {
      container.innerHTML = `<div class="empty-state">Nenhuma licença encontrada com os filtros atuais.<br/><small>Clique em <strong>+ Novo Cliente</strong> para emitir uma nova chave.</small></div>`;
      return;
    }

    if (viewMode === "table") {
      const rows = list.map((l) => {
        const onCount = ALL_FEATURES.filter((f) => l.features?.[f.key]).length;
        const live = isOnlineNow(l);
        return `
          <tr>
            <td>
              <strong>${esc(l.clientName)}</strong>
              <div class="muted" style="font-size:0.71rem;">${esc(l.contact || "Sem contato")}</div>
            </td>
            <td>
              <button type="button" class="key-chip mono" data-action="copy" data-key="${esc(l.licenseKey)}">${esc(l.licenseKey)}</button>
            </td>
            <td><span class="badge b-prod">${esc(l.product)}</span></td>
            <td>
              ${renderStatusBadge(l)}
              ${live ? `<span class="badge b-live" style="margin-left:0.2rem;">● Live</span>` : ""}
            </td>
            <td>${esc(formatDateBr(l.expiresAt))}</td>
            <td><span class="mono">${onCount}/${ALL_FEATURES.length}</span></td>
            <td>
              <div>${esc(l.lastHostname || "--")} ${l.lastVersion ? `<span class="muted">v${esc(l.lastVersion)}</span>` : ""}</div>
              <div class="muted" style="font-size:0.7rem;">${esc(formatRelative(l.lastSeenAt))}</div>
            </td>
            <td>
              <div class="row-actions">
                <button type="button" class="btn btn-sm" data-action="edit" data-id="${l.id}">Editar</button>
                <button type="button" class="btn btn-sm btn-ok" data-action="extend30" data-id="${l.id}" title="Somar 30 dias">+30d</button>
                ${l.status !== "disabled"
                  ? `<button type="button" class="btn btn-sm btn-err" data-action="status" data-status="disabled" data-id="${l.id}">Pausar</button>`
                  : `<button type="button" class="btn btn-sm btn-ok" data-action="status" data-status="active" data-id="${l.id}">Ativar</button>`}
                <button type="button" class="btn btn-sm btn-err" data-action="delete" data-id="${l.id}" title="Excluir">✕</button>
              </div>
            </td>
          </tr>
        `;
      }).join("");

      container.innerHTML = `
        <div class="table-wrap">
          <table>
            <thead>
              <tr>
                <th>Cliente</th>
                <th>Chave</th>
                <th>Produto</th>
                <th>Status</th>
                <th>Validade</th>
                <th>Módulos</th>
                <th>Último acesso</th>
                <th>Ações</th>
              </tr>
            </thead>
            <tbody>${rows}</tbody>
          </table>
        </div>
      `;
      return;
    }

    const cards = list.map((l) => {
      const onCount = ALL_FEATURES.filter((f) => l.features?.[f.key]).length;
      const pct = Math.round((onCount / ALL_FEATURES.length) * 100);
      const live = isOnlineNow(l);
      const limCondos = l.limits?.maxCondos ? `${l.limits.maxCondos} cond.` : "Ilimitados";
      const limUsers = l.limits?.maxUsers ? `${l.limits.maxUsers} func.` : "Ilimitados";

      const pills = ALL_FEATURES.map((f) => {
        const active = Boolean(l.features?.[f.key]);
        return `<span class="feat-pill ${active ? "" : "off"}">${esc(f.label.split(" (")[0])}</span>`;
      }).join("");

      return `
        <article class="lic-card is-${esc(l.status)}">
          <div class="lic-head">
            <div class="lic-id">
              <div class="avatar">${esc(initials(l.clientName))}</div>
              <div style="min-width:0;">
                <h3 class="lic-name" title="${esc(l.clientName)}">${esc(l.clientName)}</h3>
                <div class="lic-badges">
                  ${renderStatusBadge(l)}
                  <span class="badge b-prod">${esc(l.product)}</span>
                  ${live ? `<span class="badge b-live"><span class="dot pulse" style="width:6px;height:6px;"></span>Online agora</span>` : ""}
                </div>
              </div>
            </div>
            <button type="button" class="key-chip mono" data-action="copy" data-key="${esc(l.licenseKey)}" title="Clique para copiar">
              <span>${esc(l.licenseKey)}</span>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>
            </button>
          </div>

          ${l.message ? `<div class="lic-msg"><strong>Mensagem:</strong> ${esc(l.message)}</div>` : ""}

          <div class="mod-bar-wrap">
            <div class="mod-bar-head">
              <span>Módulos liberados</span>
              <strong style="color:var(--text-dim);">${onCount}/${ALL_FEATURES.length} (${pct}%)</strong>
            </div>
            <div class="mod-bar-track"><div class="mod-bar-fill" style="width:${pct}%"></div></div>
            <div class="feat-pills">${pills}</div>
          </div>

          <div class="meta-grid">
            <div class="meta-item"><span>Contato</span><span>${esc(l.contact || "--")}</span></div>
            <div class="meta-item"><span>Validade</span><span>${esc(formatDateBr(l.expiresAt))}</span></div>
            <div class="meta-item"><span>Limites</span><span>${esc(limCondos)} • ${esc(limUsers)}</span></div>
            <div class="meta-item"><span>Último acesso</span><span title="${esc(formatDateTime(l.lastSeenAt))}">${esc(formatRelative(l.lastSeenAt))}</span></div>
            <div class="meta-item"><span>Computador</span><span>${esc(l.lastHostname || "--")} ${l.lastVersion ? `(v${esc(l.lastVersion)})` : ""}</span></div>
            <div class="meta-item"><span>Trava PC</span><span>${l.machineId ? esc(l.machineId.slice(0, 12) + "…") : (l.machineLocked ? "Aguardando 1ª ativ." : "Livre")}</span></div>
          </div>

          <div class="lic-actions">
            ${l.status !== "active" ? `<button type="button" class="btn btn-sm btn-ok" data-action="status" data-status="active" data-id="${l.id}">Ativar</button>` : ""}
            ${l.status !== "warning" ? `<button type="button" class="btn btn-sm btn-warn" data-action="status" data-status="warning" data-id="${l.id}">Aviso</button>` : ""}
            ${l.status !== "disabled" ? `<button type="button" class="btn btn-sm btn-err" data-action="status" data-status="disabled" data-id="${l.id}">Desativar</button>` : ""}
            <button type="button" class="btn btn-sm" data-action="edit" data-id="${l.id}">Privilégios</button>
            <button type="button" class="btn btn-sm" data-action="extend30" data-id="${l.id}">+30d</button>
            <button type="button" class="btn btn-sm" data-action="clone" data-id="${l.id}">Clonar</button>
            ${l.machineId ? `<button type="button" class="btn btn-sm" data-action="reset-machine" data-id="${l.id}">Liberar PC</button>` : ""}
            <button type="button" class="btn btn-sm" data-action="regen-key" data-id="${l.id}">Nova Chave</button>
            <span class="spacer"></span>
            <button type="button" class="btn btn-sm btn-err" data-action="delete" data-id="${l.id}">Excluir</button>
          </div>
        </article>
      `;
    }).join("");

    container.innerHTML = `<div class="lic-grid">${cards}</div>`;
  }

  function renderAudit() {
    $("navCountAudit").textContent = String(auditLogs.length);
    const el = $("auditContainer");
    if (auditLogs.length === 0) {
      el.innerHTML = `<div class="empty-state">Nenhum evento de auditoria encontrado.</div>`;
      return;
    }

    const rows = auditLogs.map((row) => {
      const m = ACTION_META[row.action] || { cls: "b-neutral", label: row.action };
      return `
        <tr>
          <td class="mono" style="white-space:nowrap; font-size:0.74rem;">${esc(formatDateTime(row.created_at))}</td>
          <td><span class="badge ${esc(m.cls)}">${esc(m.label)}</span></td>
          <td><strong>${esc(row.actor)}</strong></td>
          <td>${esc(row.target || "--")}</td>
          <td class="muted">${esc(row.details || "--")}</td>
          <td class="mono muted" style="font-size:0.73rem;">${esc(row.ip || "--")}</td>
        </tr>
      `;
    }).join("");

    el.innerHTML = `
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              <th>Data/Hora</th>
              <th>Evento</th>
              <th>Ator</th>
              <th>Alvo</th>
              <th>Detalhes</th>
              <th>IP</th>
            </tr>
          </thead>
          <tbody>${rows}</tbody>
        </table>
      </div>
    `;
  }

  function renderSystem() {
    $("pubKeyText").value = meta.publicKey || "";
    const serverOrigin = window.location.origin;
    const singleLinePub = (meta.publicKey || "").replace(/\r?\n/g, "\\n");
    $("envSnippet").value = `LICENSE_SERVER_URL=${serverOrigin}\nLICENSE_PUBLIC_KEY="${singleLinePub}"`;

    const el = $("backupsList");
    if (!backups.length) {
      el.innerHTML = `<div class="empty-state" style="padding:1.5rem;">Nenhum backup automático gerado ainda.<br/><small>Clique em <strong>Gerar backup agora</strong>.</small></div>`;
      return;
    }
    el.innerHTML = backups.map((b) => `
      <div class="backup-row">
        <div style="min-width:0;">
          <div class="mono" style="font-weight:600; overflow:hidden; text-overflow:ellipsis;">${esc(b.filename)}</div>
          <div class="b-meta">${esc(formatDateTime(b.createdAt))}</div>
        </div>
        <span class="badge b-neutral">${esc(b.sizeKb)} KB</span>
      </div>
    `).join("");
  }

  function renderFeatureToggles(features) {
    $("fFeatures").innerHTML = FEATURE_GROUPS.map((group) => `
      <div class="feat-group">
        <div class="feat-group-title">${esc(group.title)}</div>
        <div class="toggle-grid">
          ${group.items.map((item) => {
            const on = Boolean(features?.[item.key]);
            return `
              <label class="toggle-card ${on ? "checked" : ""}">
                <div class="toggle-info">
                  <strong>${esc(item.label)}</strong>
                  <small>${esc(item.desc)}</small>
                </div>
                <span class="switch">
                  <input type="checkbox" data-feat="${esc(item.key)}" ${on ? "checked" : ""} />
                  <span class="slider"></span>
                </span>
              </label>
            `;
          }).join("")}
        </div>
      </div>
    `).join("");

    $("fFeatures").querySelectorAll("input[data-feat]").forEach((cb) => {
      cb.addEventListener("change", () => {
        cb.closest(".toggle-card")?.classList.toggle("checked", cb.checked);
      });
    });
  }

  function openEditModal(lic, isClone = false) {
    $("fId").value = lic && !isClone ? lic.id : "";
    $("modalTitle").textContent = !lic
      ? "Novo Cliente / Licença"
      : isClone
        ? `Clonar de: ${lic.clientName}`
        : `Editar: ${lic.clientName}`;
    $("modalSub").textContent = !lic || isClone
      ? "Uma nova chave única será gerada automaticamente ao salvar"
      : `Chave atual: ${lic.licenseKey}`;

    $("fClient").value = lic ? (isClone ? `${lic.clientName} (Cópia)` : lic.clientName) : "";
    $("fProduct").value = lic ? lic.product : "idpulse";
    $("fContact").value = lic ? (isClone ? "" : lic.contact) : "";
    $("fStatus").value = lic ? lic.status : "active";
    $("fExpires").value = lic ? (lic.expiresAt || "") : "";
    $("fLocked").value = lic ? String(lic.machineLocked) : "true";
    $("fMsg").value = lic ? lic.message : "";
    $("fMaxCondos").value = lic ? (lic.limits?.maxCondos || 0) : 0;
    $("fMaxUsers").value = lic ? (lic.limits?.maxUsers || 0) : 0;
    $("fNotes").value = lic ? lic.notes : "";
    renderFeatureToggles(lic ? lic.features : PRESETS.full);

    $("editOverlay").classList.remove("hidden");
    $("fClient").focus();
  }

  function switchTab(tab) {
    activeTab = tab;
    document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.tab === tab);
    });
    ["licenses", "audit", "system"].forEach((t) => {
      $(`tab-${t}`).classList.toggle("hidden", t !== tab);
    });

    const titles = {
      licenses: ["Clientes & Licenças", "Gestão remota de chaves, módulos liberados e validade"],
      audit: ["Auditoria & Segurança", "Histórico imutável de acessos, alterações e tentativas bloqueadas"],
      system: ["Backups & Chave Ed25519", "Chave pública criptográfica e cópias locais de licenses.db"],
    };
    $("pageTitle").textContent = titles[tab][0];
    $("pageSub").textContent = titles[tab][1];
    closeMobileSidebar();
    if (tab === "audit") loadAuditFiltered();
  }

  function setViewMode(mode) {
    viewMode = mode === "table" ? "table" : "cards";
    localStorage.setItem("lic_view_mode", viewMode);
    document.querySelectorAll("[data-view]").forEach((btn) => {
      btn.classList.toggle("active", btn.dataset.view === viewMode);
    });
    renderLicenses();
  }

  function closeMobileSidebar() {
    $("sidebar").classList.remove("open");
    $("sidebarBackdrop").classList.add("hidden");
  }

  async function downloadWithAuth(url, fallbackName) {
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) {
        clearSession();
        showLogin();
        return;
      }
      if (!res.ok) throw new Error(`Erro HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="([^"]+)"/i);
      a.download = match ? match[1] : fallbackName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      toast(`Download iniciado: ${a.download}`);
    } catch (err) {
      toast(err.message, "err");
    }
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copiado!`);
    } catch {
      toast("Não foi possível copiar automaticamente.", "warn");
    }
  }

  // Delegação de ações em Cards/Tabela
  $("licensesContainer").addEventListener("click", async (e) => {
    const btn = e.target.closest("[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    const id = Number(btn.dataset.id);
    const lic = licenses.find((x) => x.id === id);

    if (action === "copy") {
      return copyText(btn.dataset.key, `Chave ${btn.dataset.key}`);
    }
    if (!lic) return;

    try {
      if (action === "edit") {
        openEditModal(lic, false);
      } else if (action === "clone") {
        openEditModal(lic, true);
      } else if (action === "status") {
        const status = btn.dataset.status;
        if (status === "disabled") {
          const ok = await askConfirm({
            title: "Desativar licença",
            text: `O cliente "${lic.clientName}" será bloqueado remotamente na próxima verificação. Continuar?`,
            okLabel: "Desativar agora",
            danger: true,
          });
          if (!ok) return;
        }
        await api(`/api/admin/licenses/${id}`, { method: "PUT", body: JSON.stringify({ status }) });
        toast(`Status de "${lic.clientName}" alterado para ${status.toUpperCase()}.`, status === "disabled" ? "warn" : "ok");
        await loadAll();
      } else if (action === "extend30") {
        const res = await api(`/api/admin/licenses/${id}/extend`, { method: "POST", body: JSON.stringify({ days: 30 }) });
        toast(`Validade estendida até ${formatDateBr(res.license.expiresAt)}!`);
        await loadAll();
      } else if (action === "reset-machine") {
        const ok = await askConfirm({
          title: "Liberar troca de computador",
          text: `Isso desvinculará o PC atual de "${lic.clientName}" para permitir ativação em outra máquina.`,
          okLabel: "Liberar PC",
          danger: false,
        });
        if (!ok) return;
        await api(`/api/admin/licenses/${id}/reset-machine`, { method: "POST" });
        toast("Trava de computador liberada!");
        await loadAll();
      } else if (action === "regen-key") {
        const ok = await askConfirm({
          title: "Regenerar chave de licença",
          text: `A chave atual (${lic.licenseKey}) deixará de funcionar imediatamente e uma nova será gerada para "${lic.clientName}". Continuar?`,
          okLabel: "Gerar nova chave",
          danger: true,
        });
        if (!ok) return;
        const res = await api(`/api/admin/licenses/${id}/regenerate-key`, {
          method: "POST",
          body: JSON.stringify({ resetMachine: true }),
        });
        toast(`Nova chave gerada: ${res.license.licenseKey}`, "warn");
        await loadAll();
      } else if (action === "delete") {
        const ok = await askConfirm({
          title: "Excluir licença",
          text: `Excluir definitivamente a licença de "${lic.clientName}" (${lic.licenseKey})? Esta ação não pode ser desfeita.`,
          okLabel: "Excluir definitivamente",
          danger: true,
        });
        if (!ok) return;
        await api(`/api/admin/licenses/${id}`, { method: "DELETE" });
        toast("Licença removida.");
        await loadAll();
      }
    } catch (err) {
      toast(err.message, "err");
    }
  });

  // Eventos principais
  document.querySelectorAll(".nav-item[data-tab]").forEach((btn) => {
    btn.addEventListener("click", () => switchTab(btn.dataset.tab));
  });

  document.querySelectorAll("[data-view]").forEach((btn) => {
    btn.addEventListener("click", () => setViewMode(btn.dataset.view));
  });

  document.querySelectorAll("[data-close]").forEach((btn) => {
    btn.addEventListener("click", () => $(btn.dataset.close).classList.add("hidden"));
  });

  document.querySelectorAll("[data-preset]").forEach((btn) => {
    btn.addEventListener("click", () => {
      renderFeatureToggles(PRESETS[btn.dataset.preset]);
      toast(`Preset "${btn.textContent}" aplicado (clique em Salvar).`);
    });
  });

  document.querySelectorAll("[data-exp-days]").forEach((btn) => {
    btn.addEventListener("click", () => {
      const days = Number(btn.dataset.expDays);
      $("fExpires").value = days === 0 ? "" : addDaysLocal(days);
    });
  });

  $("btnConfirmCancel").addEventListener("click", () => resolveConfirm(false));
  $("btnConfirmOk").addEventListener("click", () => resolveConfirm(true));
  $("confirmOverlay").addEventListener("click", (e) => {
    if (e.target === $("confirmOverlay")) resolveConfirm(false);
  });
  $("editOverlay").addEventListener("click", (e) => {
    if (e.target === $("editOverlay")) $("editOverlay").classList.add("hidden");
  });

  $("btnMobileMenu").addEventListener("click", () => {
    $("sidebar").classList.add("open");
    $("sidebarBackdrop").classList.remove("hidden");
  });
  $("sidebarBackdrop").addEventListener("click", closeMobileSidebar);

  $("btnTogglePw").addEventListener("click", () => {
    const inp = $("lPass");
    inp.type = inp.type === "password" ? "text" : "password";
  });

  $("btnNew").addEventListener("click", () => openEditModal(null, false));
  $("btnRefresh").addEventListener("click", () => {
    loadAll();
    toast("Dados sincronizados.");
  });
  $("btnExportCsv").addEventListener("click", () => downloadWithAuth("/api/admin/licenses/export.csv", "licencas.csv"));

  $("qSearch").addEventListener("input", renderLicenses);
  $("qStatus").addEventListener("change", renderLicenses);
  $("qProduct").addEventListener("change", renderLicenses);
  $("qPresence").addEventListener("change", renderLicenses);

  $("auditAction").addEventListener("change", loadAuditFiltered);
  $("auditSearch").addEventListener("input", () => {
    clearTimeout(window._auditSearchT);
    window._auditSearchT = setTimeout(loadAuditFiltered, 220);
  });
  $("btnAuditRefresh").addEventListener("click", loadAuditFiltered);

  $("btnCopyPub").addEventListener("click", () => copyText(meta.publicKey || "", "Chave pública Ed25519"));
  $("btnCopyEnv").addEventListener("click", () => copyText($("envSnippet").value, "Snippet .env"));
  $("btnDownloadDb").addEventListener("click", () => downloadWithAuth("/api/admin/backups/download", "licenses.db"));
  $("btnRunBackup").addEventListener("click", async () => {
    try {
      const res = await api("/api/admin/backups/run", { method: "POST" });
      backups = res.backups || backups;
      renderSystem();
      toast(`Backup criado: ${res.backup?.filename || "OK"}`);
    } catch (err) {
      toast(err.message, "err");
    }
  });

  $("btnLogout").addEventListener("click", async () => {
    try {
      if (token) await api("/api/admin/logout", { method: "POST" });
    } catch { /* ignora erro ao sair */ }
    clearSession();
    showLogin();
  });

  $("loginForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const errEl = $("lErr");
    const submitBtn = $("btnLoginSubmit");
    errEl.classList.add("hidden");
    submitBtn.disabled = true;
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({
          username: $("lUser").value.trim(),
          password: $("lPass").value,
        }),
      });
      token = data.token;
      localStorage.setItem("lic_admin_token", token);
      $("lPass").value = "";
      showApp();
    } catch (err) {
      errEl.textContent = err.message;
      errEl.classList.remove("hidden");
    } finally {
      submitBtn.disabled = false;
    }
  });

  $("editForm").addEventListener("submit", async (e) => {
    e.preventDefault();
    const id = $("fId").value;
    const features = {};
    $("fFeatures").querySelectorAll("input[data-feat]").forEach((cb) => {
      features[cb.dataset.feat] = cb.checked;
    });
    const body = {
      clientName: $("fClient").value.trim(),
      product: $("fProduct").value.trim() || "idpulse",
      contact: $("fContact").value.trim(),
      status: $("fStatus").value,
      expiresAt: $("fExpires").value,
      machineLocked: $("fLocked").value === "true",
      message: $("fMsg").value.trim(),
      limits: {
        maxCondos: Number($("fMaxCondos").value) || 0,
        maxUsers: Number($("fMaxUsers").value) || 0,
      },
      features,
      notes: $("fNotes").value.trim(),
    };
    const saveBtn = $("btnSaveLicense");
    saveBtn.disabled = true;
    try {
      if (id) {
        await api(`/api/admin/licenses/${id}`, { method: "PUT", body: JSON.stringify(body) });
        toast("Licença e privilégios atualizados!");
      } else {
        const res = await api("/api/admin/licenses", { method: "POST", body: JSON.stringify(body) });
        toast(`Licença criada: ${res.license.licenseKey}`);
      }
      $("editOverlay").classList.add("hidden");
      await loadAll();
    } catch (err) {
      toast(err.message, "err");
    } finally {
      saveBtn.disabled = false;
    }
  });

  // Atalhos de teclado
  document.addEventListener("keydown", (e) => {
    if (e.key === "Escape") {
      if (!$("confirmOverlay").classList.contains("hidden")) resolveConfirm(false);
      else if (!$("editOverlay").classList.contains("hidden")) $("editOverlay").classList.add("hidden");
      closeMobileSidebar();
    } else if (
      e.key === "/" &&
      activeTab === "licenses" &&
      document.activeElement?.tagName !== "INPUT" &&
      document.activeElement?.tagName !== "TEXTAREA" &&
      $("editOverlay").classList.contains("hidden")
    ) {
      e.preventDefault();
      $("qSearch").focus();
    }
  });

  if (token) showApp();
  else showLogin();
})();
