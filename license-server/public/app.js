(() => {
  "use strict";

  const FEATURES = [
    { key: "sip_calls", label: "Atendimentos & SIP", group: "Operação" },
    { key: "voip_center", label: "Central VoIP + IA", group: "Operação" },
    { key: "rtsp_popup", label: "Vídeo RTSP & Pop-up", group: "Operação" },
    { key: "agents", label: "Agentes TIP 125i", group: "Operação" },
    { key: "digifort", label: "Digifort (CFTV)", group: "Integração" },
    { key: "partner_reports", label: "Relatórios Parceiro", group: "Integração" },
    { key: "telegram", label: "Bot Telegram & PDFs", group: "Integração" },
    { key: "tv_mode", label: "Modo TV / Videowall", group: "Painel" },
    { key: "handover", label: "Passagem de Plantão", group: "Painel" },
    { key: "branding", label: "Marca Própria", group: "Painel" },
  ];

  const PLANS = {
    basic: {
      name: "Básico", price: 149, desc: "Monitoramento essencial sem VoIP nem CFTV",
      maxCondos: 5, maxUsers: 2,
      features: { sip_calls: false, voip_center: false, rtsp_popup: false, agents: false, digifort: false, partner_reports: false, telegram: true, tv_mode: true, handover: false, branding: false },
    },
    pro: {
      name: "Pro", price: 290, desc: "RTSP, Digifort e relatórios por parceiro",
      maxCondos: 15, maxUsers: 6,
      features: { sip_calls: true, voip_center: false, rtsp_popup: true, agents: false, digifort: true, partner_reports: true, telegram: true, tv_mode: true, handover: true, branding: true },
    },
    enterprise: {
      name: "Enterprise", price: 490, desc: "Central completa com VoIP Multi-Conta e IA",
      maxCondos: 0, maxUsers: 0,
      features: { sip_calls: true, voip_center: true, rtsp_popup: true, agents: true, digifort: true, partner_reports: true, telegram: true, tv_mode: true, handover: true, branding: true },
    },
  };

  let token = localStorage.getItem("lic_admin_token") || "";
  const storedTheme = localStorage.getItem("lic_theme");
  let theme = storedTheme === "obsidian" ? "obsidian" : "enterprise";
  let nav = "cockpit";
  let chartMetric = "mrr";
  let chartType = "area";
  let chartRange = 30;
  let chartPointIdx = null;
  let stFilter = "all";
  let sevFilter = "all";
  let catFilter = "all";
  let selClientId = null;
  let drawerOpen = false;
  let remoteClientId = null;
  let selAuditId = null;
  let inspTab = "features";
  let drawerFeatsDirty = false;
  let legacyRelayNoiseCount = 0;
  let cmdkActiveIdx = 0;
  let cmdkItems = [];

  let meta = {
    publicKey: "",
    graceDays: 3,
    serverVersion: "4.0.0",
    uptimeSec: 0,
    stats: {},
    telemetry: [],
    legacyRelayNoiseCount: 0,
    relaySummary: { onlineCount: 0, conflictCount: 0, totalRequests: 0, conflicts: [] },
  };
  let licenses = [];
  let allCommands = [];
  let remoteDetail = { inventory: { condos: [], devices: [] }, inventoryUpdatedAt: "", commands: [] };
  let auditLogs = [];
  let backups = [];
  let confirmResolver = null;
  let refreshTimer = null;
  let pollTimer = null;
  let auditSearchTimer = null;
  let initialLoaded = false;
  let syncErrorMsg = "";

  const $ = (id) => document.getElementById(id);

  function esc(val) {
    return String(val == null ? "" : val)
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function fmtDateBr(dateStr) {
    if (!dateStr || !/^\d{4}-\d{2}-\d{2}$/.test(dateStr)) return "Vitalícia";
    const [y, m, d] = dateStr.split("-");
    return `${d}/${m}/${y}`;
  }

  function fmtDateTime(iso) {
    if (!iso) return "--";
    const d = new Date(iso);
    return Number.isNaN(d.getTime()) ? iso : d.toLocaleString("pt-BR");
  }

  function fmtRel(iso) {
    if (!iso) return "Nunca";
    const ms = Date.now() - new Date(iso).getTime();
    if (Number.isNaN(ms)) return iso;
    const min = Math.floor(ms / 60000);
    if (min < 1) return "agora";
    if (min < 60) return `há ${min}m`;
    const hr = Math.floor(min / 60);
    if (hr < 24) return `há ${hr}h`;
    return `há ${Math.floor(hr / 24)}d`;
  }

  function fmtUptime(sec) {
    const s = Math.max(0, Number(sec) || 0);
    const d = Math.floor(s / 86400);
    const h = Math.floor((s % 86400) / 3600);
    const m = Math.floor((s % 3600) / 60);
    if (d > 0) return `${d}d ${h}h`;
    if (h > 0) return `${h}h ${m}m`;
    return `${m}m`;
  }

  function isOnlineNow(l) {
    return Boolean(l.lastSeenAt) && Date.now() - new Date(l.lastSeenAt).getTime() < 5 * 60 * 1000;
  }

  function isOnline24h(l) {
    return Boolean(l.lastSeenAt) && Date.now() - new Date(l.lastSeenAt).getTime() < 86400 * 1000;
  }

  function toast(msg, kind = "ok") {
    const stack = $("toastStack");
    const el = document.createElement("div");
    el.className = `toast ${kind === "warn" ? "warn" : kind === "err" ? "err" : ""}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => el.remove(), 3400);
  }

  function askConfirm(title, text, okLabel = "Confirmar", danger = true) {
    $("confirmTitle").textContent = title;
    $("confirmText").textContent = text;
    const okBtn = $("btnConfirmOk");
    okBtn.textContent = okLabel;
    okBtn.className = `btn ${danger ? "btn-err" : "btn-primary"}`;
    $("confirmOverlay").classList.remove("hidden");
    okBtn.focus();
    return new Promise((resolve) => { confirmResolver = resolve; });
  }

  function resolveConfirm(ans) {
    $("confirmOverlay").classList.add("hidden");
    if (confirmResolver) {
      const fn = confirmResolver;
      confirmResolver = null;
      fn(ans);
    }
  }

  function applyTheme(t) {
    theme = t === "obsidian" ? "obsidian" : "enterprise";
    localStorage.setItem("lic_theme", theme);
    document.body.classList.toggle("mode-obsidian", theme === "obsidian");
    document.body.classList.toggle("mode-enterprise", theme === "enterprise");
    $("themeTxt").textContent = theme === "obsidian" ? "Claro" : "Obsidian";
  }

  async function api(url, opts = {}) {
    const headers = { "Content-Type": "application/json", ...(opts.headers || {}) };
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401 && !url.includes("/api/admin/login")) {
      clearSession();
      showLogin();
      throw new Error("Sessão expirada.");
    }
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(data.error || `Erro HTTP ${res.status}`);
    return data;
  }

  function clearSession() {
    token = "";
    initialLoaded = false;
    closeClientDrawer();
    closeCmdk();
    localStorage.removeItem("lic_admin_token");
    if (refreshTimer) { clearInterval(refreshTimer); refreshTimer = null; }
    if (pollTimer) { clearInterval(pollTimer); pollTimer = null; }
  }

  function showLogin() {
    $("loginView").classList.remove("hidden");
    $("appView").classList.add("hidden");
    $("lPass").focus();
  }

  function showApp() {
    $("loginView").classList.add("hidden");
    $("appView").classList.remove("hidden");
    $("tab-cockpit").classList.toggle("is-loading", !initialLoaded);
    updateGreeting();
    startTimers();
    loadAll();
  }

  function updateGreeting() {
    const now = new Date();
    $("heroGreeting").textContent = "Visão Geral";
    $("heroDate").textContent = now.toLocaleDateString("pt-BR", { weekday: "long", day: "2-digit", month: "long" });
  }

  function startTimers() {
    if (refreshTimer) clearInterval(refreshTimer);
    refreshTimer = setInterval(async () => {
      if (!token) return;
      try {
        const res = await api("/api/admin/refresh", { method: "POST" });
        if (res?.token) { token = res.token; localStorage.setItem("lic_admin_token", token); }
      } catch { /* 401 redireciona */ }
    }, 6 * 60 * 60 * 1000);

    if (pollTimer) clearInterval(pollTimer);
    pollTimer = setInterval(() => {
      if (!token) return;
      const hasPending = allCommands.some((c) => c.status === "pending");
      if (hasPending && (nav === "remote" || nav === "cockpit")) {
        loadAll(true);
      }
    }, 10000);
  }

  async function loadAll(silent = false) {
    try {
      const [m, l, cmd, a, b] = await Promise.all([
        api("/api/admin/meta"),
        api("/api/admin/licenses"),
        api("/api/admin/commands"),
        api("/api/admin/audit?limit=150"),
        api("/api/admin/backups"),
      ]);
      meta = m;
      licenses = l.licenses || [];
      allCommands = cmd.commands || [];
      auditLogs = a.logs || [];
      legacyRelayNoiseCount = Number(a.legacyNoiseCount ?? m.legacyRelayNoiseCount) || 0;
      backups = b.backups || [];

      if (licenses.length > 0) {
        if (!selClientId || !licenses.some((x) => x.id === selClientId)) selClientId = licenses[0].id;
        if (!remoteClientId || !licenses.some((x) => x.id === remoteClientId)) remoteClientId = licenses[0].id;
      } else {
        selClientId = null;
        remoteClientId = null;
        if (drawerOpen) closeClientDrawer();
      }

      if (auditLogs.length > 0 && (!selAuditId || !auditLogs.some((x) => x.id === selAuditId))) {
        selAuditId = auditLogs[0].id;
      }

      if (remoteClientId) {
        await loadRemoteDetail(remoteClientId);
      }

      initialLoaded = true;
      syncErrorMsg = "";
      $("syncErrorBanner").classList.add("hidden");
      $("tab-cockpit").classList.remove("is-loading");
      renderAll();
      if (drawerOpen && !(silent && inspTab === "features" && drawerFeatsDirty)) {
        renderClientDrawer();
      }
    } catch (err) {
      initialLoaded = true;
      syncErrorMsg = err?.message || "Erro ao consultar o servidor.";
      $("syncErrorMsg").textContent = syncErrorMsg;
      $("syncErrorBanner").classList.remove("hidden");
      $("tab-cockpit").classList.remove("is-loading");
      renderAll();
      if (!silent) toast(err.message, "err");
    }
  }

  async function loadRemoteDetail(clientId) {
    if (!clientId) {
      remoteDetail = { inventory: { condos: [], devices: [] }, inventoryUpdatedAt: "", commands: [] };
      return;
    }
    try {
      const res = await api(`/api/admin/licenses/${clientId}/remote`);
      remoteDetail = {
        inventory: res.inventory || { condos: [], devices: [] },
        inventoryUpdatedAt: res.inventoryUpdatedAt || "",
        commands: res.commands || [],
      };
    } catch (err) {
      toast(err.message, "err");
    }
  }

  function auditSeverity(action) {
    if (["BRUTEFORCE_BLOQUEADO", "MACHINE_MISMATCH", "REMOTE_CMD_FAILED", "EXCLUIR_LICENCA"].includes(action)) return "critical";
    if ([
      "LOGIN_FALHO",
      "CHAVE_INVALIDA",
      "STATUS_ALTERADO",
      "REGENERAR_CHAVE",
      "REMOTE_CMD_CANCELADO",
      "RELAY_CONFLITO_2PC",
      "RELAY_MACHINE_MISMATCH",
      "RELAY_AUTH_FALHA",
    ].includes(action)) return "warning";
    return "info";
  }

  function auditCategory(action) {
    const a = String(action || "").toUpperCase();
    if (a.startsWith("RELAY_")) return "relay";
    if (a.startsWith("REMOTE_") || a.includes("PROVISIONAMENTO")) return "remoto";
    if (a.includes("LICENCA") || a.includes("PRIVILEGIO") || a.includes("STATUS") || a.includes("CHAVE") || a.includes("MAQUINA")) return "licencas";
    return "seguranca";
  }

  function auditAdvice(action) {
    const a = String(action || "").toUpperCase();
    if (a === "RELAY_CONFLITO_2PC") return "Recomendação: crie uma chave dedicada (Posto Extra, R$ 0) para o 2º computador. Enquanto isso, o servidor pausa reconexões duplicadas por 5 min.";
    if (a === "MACHINE_MISMATCH" || a === "RELAY_MACHINE_MISMATCH") return "Confirme com o cliente se houve troca de computador. Se autorizado, use \"Liberar troca de PC\" no painel lateral da licença.";
    if (a === "CHAVE_INVALIDA" || a === "RELAY_AUTH_FALHA") return "Verifique se o cliente digitou a chave corretamente ou se o IP está realizando varredura não autorizada.";
    if (a === "BRUTEFORCE_BLOQUEADO") return "IP bloqueado automaticamente pela proteção anti brute-force (15 min).";
    return "Registro imutável para fins de auditoria operacional e conformidade.";
  }

  function statusBadge(st) {
    if (st === "active") return `<span class="badge b-ok">Ativa</span>`;
    if (st === "warning") return `<span class="badge b-warn">Aviso</span>`;
    return `<span class="badge b-err">Bloqueada</span>`;
  }

  function setSidebarOpen(open) {
    $("sidebar").classList.toggle("open", open);
    $("mobBackdrop").classList.toggle("hidden", !open);
    $("btnOpenNav").setAttribute("aria-expanded", String(open));
  }

  function renderAll() {
    document.querySelectorAll(".nav-item[data-nav]").forEach((b) => {
      const active = b.dataset.nav === nav;
      b.classList.toggle("active", active);
      if (active) b.setAttribute("aria-current", "page");
      else b.removeAttribute("aria-current");
    });
    ["cockpit", "remote", "clients", "plans", "audit", "infra"].forEach((k) => {
      $(`tab-${k}`).classList.toggle("hidden", k !== nav);
    });

    const critCount = auditLogs.filter((r) => auditSeverity(r.action) === "critical").length;
    const warnCount = auditLogs.filter((r) => auditSeverity(r.action) === "warning").length;
    const pendCount = Number(meta.stats?.pendingCommandsCount) || allCommands.filter((c) => c.status === "pending").length;
    const alertBadge = critCount + (meta.relaySummary?.conflictCount || 0);
    $("navClientsCount").textContent = String(licenses.length);
    $("navQueueCount").textContent = String(pendCount);
    $("navAlertsCount").textContent = String(alertBadge);
    $("navAlertsCount").classList.toggle("hidden", alertBadge === 0);
    $("bellDot").classList.toggle("hidden", alertBadge === 0);

    $("serverVerLabel").textContent = `Control Plane • v${meta.serverVersion || "4.0.0"}`;
    $("sideUptime").textContent = `Online • ${fmtUptime(meta.uptimeSec)}`;

    const withVer = licenses.filter((l) => l.lastVersion);
    const maxVer = withVer.map((l) => l.lastVersion).sort().pop() || "";
    const upPct = withVer.length ? Math.round((withVer.filter((l) => l.lastVersion === maxVer).length / withVer.length) * 100) : 100;
    $("sideUpPct").textContent = `${upPct}%`;
    $("sideUpBar").style.width = `${upPct}%`;

    renderCockpit(upPct, maxVer, critCount, warnCount);
    renderRemote();
    renderClients();
    renderPlans(upPct, maxVer);
    renderAudit();
    renderInfra();
  }

  function formatChartAxis(val) {
    if (chartMetric === "mrr") {
      if (val === 0) return "R$ 0";
      if (val >= 1000) return `R$ ${(val / 1000).toFixed(1)}k`;
      return `R$ ${val}`;
    }
    return String(val);
  }

  function renderCockpitChart(mrr) {
    const rawSeries = (meta.telemetry || []).slice(-chartRange);
    const points = rawSeries.length >= 2
      ? rawSeries
      : [
          { day: "Ontem", validations: 0, mrr_snapshot: mrr },
          { day: "Hoje", validations: Number(rawSeries[0]?.validations) || 0, mrr_snapshot: mrr },
        ];
    const values = points.map((p) => (chartMetric === "mrr" ? Number(p.mrr_snapshot) || 0 : Number(p.validations) || 0));
    const maxVal = Math.max(10, ...values);
    const totalVal = chartMetric === "mrr" ? mrr : values.reduce((s, v) => s + v, 0);

    if (chartPointIdx === null || chartPointIdx >= values.length || chartPointIdx < 0) {
      chartPointIdx = values.length - 1;
    }
    const activeDay = points[chartPointIdx]?.day || "Hoje";
    const activeVal = values[chartPointIdx] || 0;
    const activeLabel = chartMetric === "mrr"
      ? `${activeDay}: R$ ${activeVal.toLocaleString("pt-BR")}`
      : `${activeDay}: ${activeVal.toLocaleString("pt-BR")} syncs`;

    $("chartSubtitle").textContent = chartMetric === "mrr" ? `Receita Recorrente (MRR) • últimos ${chartRange}d` : `Validações Ed25519 • últimos ${chartRange}d`;
    $("chartHeroVal").textContent = chartMetric === "mrr" ? `R$ ${totalVal.toLocaleString("pt-BR")}` : `${totalVal.toLocaleString("pt-BR")} syncs`;
    $("chartPointPill").textContent = activeLabel;

    if (chartType === "area") {
      const w = 680, h = 210, padL = 62, padR = 20, padT = 18, padB = 28;
      const innerW = w - padL - padR;
      const innerH = h - padT - padB;
      const x = (i) => padL + (i * innerW) / Math.max(1, values.length - 1);
      const y = (v) => padT + innerH - (v / maxVal) * innerH;

      const linePath = values.map((v, i) => {
        if (i === 0) return `M ${x(0).toFixed(1)} ${y(v).toFixed(1)}`;
        const cx = ((x(i - 1) + x(i)) / 2).toFixed(1);
        return `C ${cx} ${y(values[i - 1]).toFixed(1)}, ${cx} ${y(v).toFixed(1)}, ${x(i).toFixed(1)} ${y(v).toFixed(1)}`;
      }).join(" ");
      const areaPath = `${linePath} L ${x(values.length - 1).toFixed(1)} ${(padT + innerH).toFixed(1)} L ${x(0).toFixed(1)} ${(padT + innerH).toFixed(1)} Z`;

      const grid = [0, 0.5, 1].map((g) => {
        const gy = padT + innerH - g * innerH;
        const gv = Math.round(g * maxVal);
        return `<line x1="${padL}" y1="${gy.toFixed(1)}" x2="${w - padR}" y2="${gy.toFixed(1)}" stroke="var(--border-strong)" stroke-dasharray="3 4" stroke-width="1"/>
                <text x="${padL - 10}" y="${(gy + 4).toFixed(1)}" text-anchor="end" fill="var(--muted)" font-size="12">${esc(formatChartAxis(gv))}</text>`;
      }).join("");

      const curX = x(chartPointIdx);
      const crosshair = `<line x1="${curX.toFixed(1)}" y1="${padT}" x2="${curX.toFixed(1)}" y2="${padT + innerH}" stroke="var(--primary)" stroke-opacity="0.38" stroke-dasharray="3 3" stroke-width="1.2"/>`;

      const nodes = values.map((v, i) => {
        const px = x(i).toFixed(1);
        const py = y(v).toFixed(1);
        const isLast = i === values.length - 1;
        const isSel = i === chartPointIdx;
        const ariaTxt = chartMetric === "mrr" ? `${points[i]?.day || ""}: R$ ${v.toLocaleString("pt-BR")}` : `${points[i]?.day || ""}: ${v} syncs`;
        return `<g class="chart-hit" tabindex="0" role="button" aria-label="${esc(ariaTxt)}" data-chart-pt="${i}">
          <circle cx="${px}" cy="${py}" r="14" fill="transparent"/>
          ${isLast ? `<circle cx="${px}" cy="${py}" r="8" fill="var(--primary)" class="ping-ring"/>` : ""}
          <circle cx="${px}" cy="${py}" r="${isSel ? 5.5 : 3.5}" fill="${isSel ? "var(--primary)" : "var(--surface)"}" stroke="var(--primary)" stroke-width="2.2"/>
        </g>`;
      }).join("");

      $("chartBox").innerHTML = `
        <svg viewBox="0 0 ${w} ${h}" class="chart-svg" role="img" aria-label="Gráfico de telemetria">
          <defs>
            <linearGradient id="cGrad" x1="0" y1="0" x2="0" y2="1">
              <stop offset="0%" stop-color="var(--primary)" stop-opacity="0.22"/>
              <stop offset="100%" stop-color="var(--primary)" stop-opacity="0"/>
            </linearGradient>
          </defs>
          ${grid}
          ${crosshair}
          <path d="${areaPath}" fill="url(#cGrad)"/>
          <path d="${linePath}" fill="none" stroke="var(--primary)" stroke-width="2.5" stroke-linecap="round"/>
          ${nodes}
        </svg>
        <div class="chart-foot">
          <span class="mono">${esc(points[0]?.day || "")}</span>
          <span>Clique ou use Tab nos pontos para inspecionar</span>
          <span class="mono">${esc(points[points.length - 1]?.day || "Hoje")}</span>
        </div>
      `;
    } else {
      $("chartBox").innerHTML = `
        <div class="chart-bars">
          ${values.map((v, i) => {
            const pct = Math.max(8, Math.round((v / maxVal) * 100));
            const tip = chartMetric === "mrr" ? `R$ ${v.toLocaleString("pt-BR")}` : `${v} syncs`;
            const isSel = i === chartPointIdx;
            return `<div class="bar-wrap ${isSel ? "active" : ""}" tabindex="0" role="button" aria-label="${esc((points[i]?.day || "") + ": " + tip)}" data-chart-pt="${i}"><span class="bar-tip">${esc(tip)}</span><div class="bar-el ${i >= values.length - 2 ? "peak" : ""}" style="height:${pct}%"></div></div>`;
          }).join("")}
        </div>
        <div class="chart-foot">
          <span class="mono">${esc(points[0]?.day || "")}</span>
          <span>Toque, clique ou use Tab para ver valores</span>
          <span class="mono">${esc(points[points.length - 1]?.day || "Hoje")}</span>
        </div>
      `;
    }
  }

  function renderCockpit(upPct, maxVer, critCount, warnCount) {
    const online24 = licenses.filter(isOnline24h).length;
    const mrr = licenses.filter((l) => l.status !== "disabled").reduce((s, l) => s + (l.monthlyPrice || 0), 0);
    const paying = licenses.filter((l) => l.status !== "disabled" && (l.monthlyPrice || 0) > 0).length;
    const warnLic = licenses.filter((l) => l.status === "warning").length;
    const blkLic = licenses.filter((l) => l.status === "disabled").length;
    const devs = Number(meta.stats?.totalManagedDevices) || licenses.reduce((s, l) => s + (l.inventorySummary?.devices || 0), 0);
    const condosTotal = licenses.reduce((s, l) => s + (l.inventorySummary?.condos || 0), 0);
    const acked = Number(meta.stats?.ackedCommandsCount) || allCommands.filter((c) => c.status === "acked").length;
    const pend = allCommands.filter((c) => c.status === "pending").length;
    const relaySum = meta.relaySummary || { onlineCount: 0, conflictCount: 0, totalRequests: 0, conflicts: [] };

    $("heroSub").textContent = `${licenses.length} licença(s) • ${devs} dispositivo(s) • ${relaySum.onlineCount} túnel(eis) WSS ativo(s)`;
    const heroStatus = $("heroStatusBadge");
    if (syncErrorMsg) {
      heroStatus.className = "badge b-err";
      heroStatus.innerHTML = `<span class="status-dot err"></span>Sem sincronização`;
    } else if (relaySum.conflictCount > 0) {
      heroStatus.className = "badge b-warn";
      heroStatus.innerHTML = `<span class="status-dot warn live-pulse"></span>Conflito Relay`;
    } else {
      heroStatus.className = "badge b-ok";
      heroStatus.innerHTML = `<span class="status-dot ok live-pulse"></span>Operacional`;
    }

    $("kpiMrr").textContent = `R$ ${mrr.toLocaleString("pt-BR")}`;
    $("kpiMrrSub").textContent = `${paying} pagante(s) • ${licenses.length - paying} extra(s)/inativa(s)`;

    // Sparkline real gerada a partir de meta.telemetry (nunca curva fake fixa)
    const sparkVals = (meta.telemetry || []).slice(-14).map((p) => Number(p.mrr_snapshot) || 0);
    const sparkSlot = $("kpiMrrSpark");
    if (sparkVals.length >= 2 && sparkVals.some((v) => v > 0)) {
      const sMin = Math.min(...sparkVals);
      const sMax = Math.max(...sparkVals);
      const span = Math.max(1, sMax - sMin);
      const sPath = sparkVals.map((v, idx) => {
        const sx = 2 + (idx / (sparkVals.length - 1)) * 60;
        const sy = sMax === sMin ? 12 : 20 - ((v - sMin) / span) * 16;
        return `${idx === 0 ? "M" : "L"}${sx.toFixed(1)} ${sy.toFixed(1)}`;
      }).join(" ");
      const trendCol = sparkVals[sparkVals.length - 1] >= sparkVals[0] ? "var(--ok-ink)" : "var(--warn-ink)";
      sparkSlot.innerHTML = `<svg width="64" height="24" viewBox="0 0 64 24" class="spark-svg"><path d="${sPath}" fill="none" stroke="${trendCol}" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"/></svg>`;
    } else {
      sparkSlot.innerHTML = "";
    }
    $("kpiOnline").textContent = `${online24} / ${licenses.length}`;
    $("kpiOnlineBadge").textContent = licenses.length ? `${Math.round((online24 / licenses.length) * 100)}%` : "0%";
    $("kpiOnlineDots").innerHTML = licenses.slice(0, 6).map((l) => {
      const ok = isOnline24h(l);
      return `<span class="status-dot ${ok ? "ok" : "warn"}" title="${esc(l.clientName)}"></span>`;
    }).join("");
    $("kpiOnlineSub").textContent = `${warnLic} aviso • ${blkLic} bloqueada(s)`;
    $("kpiDevs").textContent = String(devs);
    $("kpiVerBadge").textContent = maxVer ? `v${maxVer}` : "--";
    $("kpiDevsSub").textContent = `${condosTotal} cond. • ${upPct}% atualizados`;
    $("kpiAlerts").textContent = String(critCount);
    $("kpiWssBadge").textContent = `${relaySum.onlineCount} WSS`;
    $("kpiAlertsSub").textContent = `${warnCount} aviso(s) • ${auditLogs.length} úteis`;
    $("kpiAck").textContent = String(acked);
    $("kpiRelayReqs").textContent = String(relaySum.totalRequests || 0);
    $("kpiNoiseFiltered").textContent = String(legacyRelayNoiseCount);
    $("liveSub").textContent = `${pend} pendente(s) • ${acked} ACK`;

    // Banner de Conflito Relay
    const banner = $("relayConflictBanner");
    if (relaySum.conflicts && relaySum.conflicts.length > 0) {
      const cf = relaySum.conflicts[0];
      banner.classList.remove("hidden");
      banner.innerHTML = `
        <div class="alert-banner-left">
          <div class="alert-ico">!</div>
          <div>
            <strong>Conflito de chave no Cloud Relay — ${esc(cf.clientName)}</strong>
            <p><span class="mono">${esc(cf.hosts)}</span> disputaram a mesma licença. Reconexão duplicada pausada por 5 min. Mova o 2º PC para uma chave dedicada (<em>Posto Extra, R$ 0</em>).</p>
          </div>
        </div>
        <button type="button" class="btn btn-sm btn-primary" data-open-drawer="${cf.licenseId}" data-drawer-tab="key">Resolver licença</button>
      `;
    } else {
      banner.classList.add("hidden");
      banner.innerHTML = "";
    }

    // Radar WSS ao vivo
    $("relayHealthBadge").textContent = `${relaySum.onlineCount} ativo(s)`;
    $("relayHealthBadge").className = `badge ${relaySum.conflictCount > 0 ? "b-warn" : relaySum.onlineCount > 0 ? "b-ok" : "b-muted"}`;
    const relayRows = licenses.filter((l) => l.mobileRelayEnabled !== false).slice(0, 6);
    $("relayHealthList").innerHTML = relayRows.length
      ? relayRows.map((l) => {
          const ri = l.relayInfo || {};
          const isConf = Boolean(ri.conflict?.active);
          const dotCls = isConf ? "warn" : ri.online ? "ok live-pulse" : "warn";
          const bCls = isConf ? "b-warn" : ri.online ? "b-ok" : "b-muted";
          const bTxt = isConf ? "Conflito" : ri.online ? "Online" : "Offline";
          return `
            <button type="button" class="radar-row" data-open-drawer="${l.id}" data-drawer-tab="key">
              <div class="truncate">
                <div class="radar-name"><span class="status-dot ${dotCls}"></span><span class="truncate">${esc(l.clientName)}</span></div>
                <div class="radar-sub mono truncate">${esc(ri.hostname || l.lastHostname || "--")} • ${ri.requestsCount || 0} req</div>
              </div>
              <span class="badge ${bCls}">${bTxt}</span>
            </button>
          `;
        }).join("")
      : `<div class="empty">Nenhuma licença com Relay ativo.</div>`;

    renderCockpitChart(mrr);

    // Atividade Recente (comandos remotos + auditoria útil, sem duplicar o Radar WSS)
    const liveItems = [];
    for (const q of allCommands.slice(0, 4)) {
      const target = q.payload?.name || q.payload?.deviceName || q.action;
      liveItems.push(`
        <button type="button" class="activity-row" data-go-remote="${q.licenseId}">
          <div class="truncate"><strong class="truncate">${esc(target)}</strong><small class="truncate">${esc(q.clientName || "")} • ${esc(q.commandUid)}</small></div>
          <span class="badge ${q.status === "acked" ? "b-ok" : q.status === "failed" ? "b-err" : "b-warn"}">${q.status === "acked" ? "ACK" : q.status === "failed" ? "ERRO" : "FILA"}</span>
        </button>
      `);
    }
    for (const ev of auditLogs.slice(0, Math.max(0, 6 - liveItems.length))) {
      const sev = auditSeverity(ev.action);
      const sCls = sev === "critical" ? "b-err" : sev === "warning" ? "b-warn" : "b-info";
      liveItems.push(`
        <button type="button" class="activity-row" data-open-audit-id="${ev.id}">
          <div class="truncate"><strong class="truncate mono">${esc(ev.action)}</strong><small class="truncate">${esc(ev.target || ev.actor || "--")} • ${esc(fmtRel(ev.created_at))}</small></div>
          <span class="badge ${sCls}">${sev === "critical" ? "Crítico" : sev === "warning" ? "Aviso" : "Info"}</span>
        </button>
      `);
    }
    $("liveFeed").innerHTML = liveItems.join("") || `<div class="empty">Nenhum evento recente registrado.</div>`;
  }

  function renderRemote() {
    const sel = $("remoteClientSel");
    if (!licenses.length) {
      sel.innerHTML = `<option value="">Nenhum cliente cadastrado</option>`;
      $("remoteInventory").innerHTML = `<div class="surface empty">Cadastre uma licença primeiro para gerenciar dispositivos remotos.</div>`;
      $("commandQueue").innerHTML = `<div class="empty">Sem comandos.</div>`;
      return;
    }

    sel.innerHTML = licenses.map((l) =>
      `<option value="${l.id}" ${l.id === remoteClientId ? "selected" : ""}>${esc(l.clientName)} — ${esc(isOnlineNow(l) ? "Online" : fmtRel(l.lastSeenAt))}</option>`
    ).join("");

    const condos = remoteDetail.inventory?.condos || [];
    const devices = remoteDetail.inventory?.devices || [];
    const devsByCondo = new Map();
    for (const d of devices) {
      const cid = Number(d.condo_id) || 0;
      if (!devsByCondo.has(cid)) devsByCondo.set(cid, []);
      devsByCondo.get(cid).push(d);
    }

    if (!condos.length) {
      $("remoteInventory").innerHTML = `
        <div class="surface empty">
          <strong>Inventário ainda não sincronizado</strong>
          <p style="margin:0.35rem 0 0;">Assim que o ID Pulse deste cliente consultar o servidor, os condomínios e aparelhos aparecerão aqui automaticamente.</p>
          <p style="margin:0.35rem 0 0;" class="mono">${remoteDetail.inventoryUpdatedAt ? `Último sync: ${esc(fmtDateTime(remoteDetail.inventoryUpdatedAt))}` : "Aguardando primeiro /remote/sync"}</p>
        </div>
      `;
    } else {
      $("remoteInventory").innerHTML = condos.map((cd) => {
        const list = devsByCondo.get(Number(cd.id)) || [];
        return `
          <div class="surface condo-panel">
            <div class="condo-head">
              <div>
                <div class="condo-title">${esc(cd.name)}</div>
                <div class="condo-sub">${esc(cd.partner || "Próprio")} • ${list.length} dispositivo(s)</div>
              </div>
              <button type="button" class="btn btn-sm btn-soft" data-add-in-condo="${cd.id}">+ Add neste cond.</button>
            </div>
            ${list.length ? `
              <div class="table-wrap">
                <table>
                  <thead>
                    <tr>
                      <th>Dispositivo</th>
                      <th>Tipo</th>
                      <th>Endereço</th>
                      <th>Ramal</th>
                      <th>Status</th>
                      <th class="text-right">Ação</th>
                    </tr>
                  </thead>
                  <tbody>
                    ${list.map((d) => `
                      <tr>
                        <td><strong>${esc(d.name)}</strong>${d.rtsp_url ? ` <span class="badge b-info">RTSP</span>` : ""}</td>
                        <td><span class="badge ${d.type === "vpn" ? "b-info" : d.type === "controladora" ? "b-warn" : "b-muted"}">${esc(d.type)}</span></td>
                        <td class="mono muted">${esc(d.ip)}${d.port && d.port !== "0" ? `:${esc(d.port)}` : ""}</td>
                        <td class="mono">${esc(d.sip_ramal || "--")}</td>
                        <td><span class="badge ${d.status === "online" ? "b-ok" : "b-muted"}">${esc(d.status || "checking")}</span></td>
                        <td class="text-right">
                          <button type="button" class="btn btn-sm btn-err" data-del-dev="${d.id}" data-dev-name="${esc(d.name)}">Remover</button>
                        </td>
                      </tr>
                    `).join("")}
                  </tbody>
                </table>
              </div>
            ` : `<div class="empty">Nenhum dispositivo neste condomínio.</div>`}
          </div>
        `;
      }).join("");
    }

    const q = remoteDetail.commands || [];
    $("commandQueue").innerHTML = q.length
      ? q.map((cmd) => {
          const target = cmd.payload?.name || cmd.payload?.deviceName || `#${cmd.payload?.deviceId || ""}`;
          const stBadge = cmd.status === "pending"
            ? `<span class="badge b-warn"><span class="spinner-sm"></span>Pendente</span>`
            : cmd.status === "acked"
              ? `<span class="badge b-ok">Aplicado</span>`
              : `<span class="badge b-err">Falhou</span>`;
          return `
            <div class="q-card">
              <div class="q-top">
                <span class="mono q-uid">${esc(cmd.commandUid)}</span>
                ${stBadge}
              </div>
              <div class="q-target">${esc(target)}</div>
              <div class="q-meta">${esc(cmd.action)}${cmd.resultMessage ? ` • ${esc(cmd.resultMessage)}` : ""}</div>
              <div class="q-foot">
                <span class="mono">${esc(String(cmd.signature || "").slice(0, 12))}</span>
                <span>${cmd.status === "pending"
                  ? `<button type="button" class="btn btn-xs btn-err" data-cancel-cmd="${esc(cmd.commandUid)}">Cancelar</button>`
                  : esc(fmtRel(cmd.ackedAt || cmd.issuedAt))}</span>
              </div>
            </div>
          `;
        }).join("")
      : `<div class="empty">Nenhum comando enviado para este cliente.</div>`;
  }

  function renderClients() {
    const q = ($("clientSearch").value || "").trim().toLowerCase();
    const list = licenses.filter((l) => {
      if (stFilter !== "all" && l.status !== stFilter) return false;
      if (q && !`${l.clientName} ${l.licenseKey} ${l.contact} ${l.lastHostname} ${l.product}`.toLowerCase().includes(q)) return false;
      return true;
    });

    $("clientTableBody").innerHTML = list.length
      ? list.map((l) => {
          const ri = l.relayInfo || {};
          const isConf = Boolean(ri.conflict?.active);
          const relayBadge = isConf
            ? `<span class="badge b-warn">Conflito 2PC</span>`
            : l.mobileRelayEnabled === false
              ? `<span class="badge b-err">Bloqueado</span>`
              : ri.online
                ? `<span class="badge b-ok">WSS Online • ${ri.requestsCount || 0} req</span>`
                : `<span class="badge b-muted">WSS Offline</span>`;
          return `
            <tr class="clickable ${drawerOpen && l.id === selClientId ? "selected" : ""}" tabindex="0" data-open-drawer="${l.id}">
              <td>
                <div class="cell-title">${esc(l.clientName)}</div>
                <div class="cell-sub mono">${esc(l.lastHostname || "Sem estação")} • ${esc(l.licenseKey)}${l.lastVersion ? ` • v${esc(l.lastVersion)}` : ""}</div>
              </td>
              <td>${statusBadge(l.status)}</td>
              <td>${relayBadge}</td>
              <td class="mono tabular">${esc(l.inventorySummary?.devices || 0)}</td>
              <td class="mono tabular text-right"><strong>R$ ${Number(l.monthlyPrice || 0).toLocaleString("pt-BR")}</strong></td>
              <td class="text-right"><span style="color:var(--primary-soft-ink);font-weight:600;">Inspecionar →</span></td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="6" class="empty">Nenhum cliente encontrado com este filtro.</td></tr>`;
  }

  function openClientDrawer(clientId, tabName = null) {
    selClientId = Number(clientId);
    if (tabName) inspTab = tabName;
    drawerFeatsDirty = false;
    drawerOpen = true;
    $("clientDrawerOverlay").classList.remove("hidden");
    renderClientDrawer();
    renderClients();
    const closeBtn = $("btnCloseDrawer");
    if (closeBtn) closeBtn.focus();
  }

  function closeClientDrawer() {
    drawerOpen = false;
    drawerFeatsDirty = false;
    $("clientDrawerOverlay").classList.add("hidden");
    renderClients();
  }

  function renderClientDrawer() {
    const c = licenses.find((x) => x.id === selClientId);
    const insp = $("clientInspector");
    if (!c) {
      insp.innerHTML = `<div class="empty">Selecione uma licença.</div>`;
      return;
    }

    let tabBody = "";
    if (inspTab === "features") {
      tabBody = `
        <div class="row-between">
          <span class="lbl-sm">Preset de plano:</span>
          <div class="row-inline">
            <button type="button" class="btn btn-sm" data-apply-preset="basic">Básico</button>
            <button type="button" class="btn btn-sm btn-soft" data-apply-preset="pro">Pro</button>
            <button type="button" class="btn btn-sm btn-primary" data-apply-preset="enterprise">Enterprise</button>
          </div>
        </div>
        <div class="toggle-list">
          ${FEATURES.map((f) => {
            const on = Boolean(c.features?.[f.key]);
            return `
              <label class="toggle-row">
                <div class="truncate"><strong>${esc(f.label)}</strong><small>${esc(f.group)}</small></div>
                <span class="switch">
                  <input type="checkbox" data-feat-toggle="${esc(f.key)}" ${on ? "checked" : ""} />
                  <span class="slider"></span>
                </span>
              </label>
            `;
          }).join("")}
        </div>
        <div class="row-between">
          <span class="lbl-sm">Aplicado em até 30s no cliente.</span>
          <button type="button" id="btnSaveFeats" class="btn btn-primary">Salvar Privilégios</button>
        </div>
      `;
    } else if (inspTab === "status") {
      const previewHtml = c.status === "disabled"
        ? `<div class="preview-block">
            <div class="preview-block-title">Acesso Bloqueado — ID Pulse</div>
            <div class="preview-block-msg">${esc(c.message || "Licença desativada pelo administrador.")}</div>
          </div>`
        : c.status === "warning"
          ? `<div class="preview-box">
              <div class="preview-warn-bar">Aviso: ${esc(c.message || "Mensagem da central de licenças.")}</div>
              <div class="preview-body">O cliente continua operando normalmente com esta faixa fixa no topo do ID Pulse.</div>
            </div>`
          : `<div class="preview-ok"><span class="status-dot ok live-pulse"></span><span><strong>Licença ativa:</strong> nenhuma faixa ou bloqueio aparece no cliente.</span></div>`;

      tabBody = `
        <div class="grid-3">
          ${[["active", "Ativa"], ["warning", "Em Aviso"], ["disabled", "Bloquear"]].map(([st, lbl]) =>
            `<button type="button" class="btn ${c.status === st ? "btn-primary" : ""}" data-quick-status="${st}">${lbl}</button>`
          ).join("")}
        </div>
        <div class="field field-last">
          <label for="inpInspMsg">Mensagem personalizada</label>
          <div class="msg-row">
            <input id="inpInspMsg" value="${esc(c.message || "")}" placeholder="Ex: Mensalidade em aberto" />
            <button type="button" id="btnSaveMsg" class="btn btn-soft">Salvar</button>
          </div>
        </div>
        <div>
          <div class="lbl-sm" style="margin-bottom:0.4rem;">Preview no ID Pulse do cliente</div>
          ${previewHtml}
        </div>
        <div class="row-inline">
          <span class="lbl-sm">Validade (${esc(fmtDateBr(c.expiresAt))}):</span>
          <button type="button" class="btn btn-sm btn-ok" data-ext-days="30">+30d</button>
          <button type="button" class="btn btn-sm" data-ext-days="90">+90d</button>
          <button type="button" class="btn btn-sm" data-ext-days="365">+1 ano</button>
          <button type="button" class="btn btn-sm" data-ext-days="0">Vitalícia</button>
        </div>
      `;
    } else {
      const ri = c.relayInfo || {};
      const confHtml = ri.conflict?.active ? `
        <div class="alert-banner">
          <div class="alert-banner-left">
            <div class="alert-ico">!</div>
            <div>
              <strong>Conflito detectado: <span class="mono">${esc(ri.conflict.hosts)}</span></strong>
              <p>2 estações tentaram conectar com esta mesma chave (${ri.conflict.count || 1}×). Crie uma licença <em>Posto Extra (R$ 0)</em> para o 2º PC.</p>
            </div>
          </div>
        </div>
      ` : "";
      tabBody = `
        ${confHtml}
        <div class="kv-list">
          <div class="kv-row"><span class="kv-lbl">Hostname</span><strong class="mono">${esc(c.lastHostname || "--")}</strong></div>
          <div class="kv-row"><span class="kv-lbl">IP Remoto</span><strong class="mono">${esc(c.lastIp || "--")}</strong></div>
          <div class="kv-row"><span class="kv-lbl">Versão</span><strong class="mono">${c.lastVersion ? `v${esc(c.lastVersion)}` : "--"}</strong></div>
          <div class="kv-row"><span class="kv-lbl">Último Acesso</span><strong>${esc(fmtDateTime(c.lastSeenAt))}</strong></div>
          <div class="kv-row">
            <div>
              <div class="kv-lbl">Chave de Licença</div>
              <div class="mono kv-key">${esc(c.licenseKey)}</div>
            </div>
            <div class="row-inline">
              <button type="button" class="btn btn-sm" data-copy-key="${esc(c.licenseKey)}">Copiar</button>
              <button type="button" class="btn btn-sm btn-warn" data-regen-key="${c.id}">Regenerar</button>
            </div>
          </div>
          <div class="kv-row">
            <div style="min-width:0;">
              <div class="kv-lbl">Machine ID</div>
              <div class="mono kv-machine">${esc(c.machineId || "Aguardando 1ª ativação")}</div>
            </div>
            <button type="button" class="btn btn-sm btn-soft" data-reset-pc="${c.id}">Liberar PC</button>
          </div>
          <div class="kv-row" style="align-items:flex-start;flex-direction:column;">
            <div class="row-between" style="width:100%;">
              <span class="kv-lbl">Cloud Relay (App Mobile)</span>
              <div class="row-inline">
                <span class="badge ${c.relayOnline ? "b-ok" : "b-warn"}">${c.relayOnline ? "WSS Online" : "WSS Offline"}</span>
                <span class="badge ${c.mobileRelayEnabled !== false ? "b-info" : "b-err"}">${c.mobileRelayEnabled !== false ? "Liberado" : "Bloqueado"}</span>
                <span class="badge b-muted mono">${ri.requestsCount || 0} req</span>
              </div>
            </div>
            ${!c.relayOnline && ri.lastDisconnectReason ? `<div class="cell-sub">Último motivo: ${esc(ri.lastDisconnectReason)}</div>` : ""}
            <div class="row-inline" style="margin-top:0.45rem;">
              <button type="button" class="btn btn-sm" data-copy-app="1">Copiar Link App</button>
              <button type="button" class="btn btn-sm ${c.mobileRelayEnabled !== false ? "btn-err" : "btn-soft"}" data-toggle-relay="${c.id}" data-relay-next="${c.mobileRelayEnabled !== false ? "false" : "true"}">${c.mobileRelayEnabled !== false ? "Bloquear Relay" : "Liberar Relay"}</button>
            </div>
          </div>
        </div>
        <div class="insp-footer">
          <button type="button" class="btn btn-sm" data-edit-lic="${c.id}">Editar dados / MRR</button>
          <button type="button" class="btn btn-sm btn-err" data-del-lic="${c.id}">Excluir licença</button>
        </div>
      `;
    }

    insp.innerHTML = `
      <div class="drawer-head">
        <div style="min-width:0;">
          <div class="row-inline">
            <h2 id="drawerClientTitle" class="truncate">${esc(c.clientName)}</h2>
            ${statusBadge(c.status)}
          </div>
          <div class="cell-sub">${esc(c.product)} • R$ ${Number(c.monthlyPrice || 0).toLocaleString("pt-BR")}/mês • ${esc(c.inventorySummary?.devices || 0)} disp.</div>
        </div>
        <button type="button" id="btnCloseDrawer" class="icon-btn" aria-label="Fechar painel lateral">✕</button>
      </div>
      <div class="row-between">
        <div class="seg drawer-tabs" role="tablist" aria-label="Seções da licença">
          <button type="button" role="tab" aria-selected="${inspTab === "features"}" data-it="features" class="${inspTab === "features" ? "active" : ""}">Privilégios</button>
          <button type="button" role="tab" aria-selected="${inspTab === "status"}" data-it="status" class="${inspTab === "status" ? "active" : ""}">Status</button>
          <button type="button" role="tab" aria-selected="${inspTab === "key"}" data-it="key" class="${inspTab === "key" ? "active" : ""}">Telemetria &amp; Relay</button>
        </div>
      </div>
      <button type="button" class="btn btn-soft btn-full" data-go-remote="${c.id}">Abrir Dispositivos Remotos desta licença →</button>
      <div class="insp-stack">${tabBody}</div>
    `;
  }

  function renderPlans(upPct, maxVer) {
    const mrr = licenses.filter((l) => l.status !== "disabled").reduce((s, l) => s + (l.monthlyPrice || 0), 0);
    const acked = Number(meta.stats?.ackedCommandsCount) || 0;
    const failed = Number(meta.stats?.failedCommandsCount) || 0;
    const ackRate = acked + failed > 0 ? Math.round((acked / (acked + failed)) * 100) : 100;
    const mrrTarget = Math.max(1000, Math.ceil((mrr + 500) / 500) * 500);
    const mrrPct = Math.min(100, Math.round((mrr / mrrTarget) * 100));

    const rings = [
      { title: "Meta de MRR", pct: mrrPct, cur: `R$ ${mrr.toLocaleString("pt-BR")}`, goal: `R$ ${mrrTarget.toLocaleString("pt-BR")}`, col: "#2867ec" },
      { title: maxVer ? `Frota em v${maxVer}` : "Frota Atualizada", pct: upPct, cur: `${upPct}%`, goal: "100%", col: "#10b981" },
      { title: "Taxa de ACK Remoto", pct: ackRate, cur: `${ackRate}%`, goal: `${acked} entregues`, col: "#0284c7" },
    ];
    const circ = 2 * Math.PI * 36;
    $("goalRings").innerHTML = rings.map((r) => `
      <div class="surface ring-card">
        <svg width="86" height="86" viewBox="0 0 86 86" style="flex-shrink:0;" aria-hidden="true">
          <circle cx="43" cy="43" r="36" fill="none" stroke="var(--border-strong)" stroke-width="8"/>
          <circle cx="43" cy="43" r="36" fill="none" stroke="${r.col}" stroke-width="8" stroke-linecap="round" stroke-dasharray="${circ}" stroke-dashoffset="${circ - (r.pct / 100) * circ}" transform="rotate(-90 43 43)" style="transition:stroke-dashoffset 0.45s ease;"/>
          <text x="43" y="48" text-anchor="middle" fill="currentColor" font-size="14" font-weight="700">${r.pct}%</text>
        </svg>
        <div>
          <strong>${esc(r.title)}</strong>
          <small>Atual: <span class="mono">${esc(r.cur)}</span></small>
          <small>Meta: <span class="mono">${esc(r.goal)}</span></small>
        </div>
      </div>
    `).join("");

    $("plansGrid").innerHTML = Object.entries(PLANS).map(([key, p]) => `
      <div class="surface plan-card">
        <div class="row-between">
          <strong class="plan-title">${esc(p.name)}</strong>
          ${key === "pro" ? `<span class="badge b-info">Recomendado</span>` : ""}
        </div>
        <div class="lbl-sm">${esc(p.desc)}</div>
        <div class="plan-price">R$ ${p.price}<span> /mês</span></div>
        <div class="plan-limits">
          ${p.maxCondos || "Ilimitados"} cond. • ${p.maxUsers || "Ilimitados"} usuários
        </div>
        <div class="plan-feats">
          ${FEATURES.filter((f) => p.features[f.key]).map((f) => `<div class="plan-feat-row"><span class="plan-plus">+</span><span>${esc(f.label)}</span></div>`).join("")}
        </div>
        <button type="button" class="btn ${key === "pro" ? "btn-primary" : "btn-soft"} btn-full" data-new-plan="${key}">Emitir neste plano</button>
      </div>
    `).join("");
  }

  function renderAudit() {
    const q = ($("auditSearch").value || "").trim().toLowerCase();
    const critTotal = auditLogs.filter((r) => auditSeverity(r.action) === "critical").length;
    const warnTotal = auditLogs.filter((r) => auditSeverity(r.action) === "warning").length;

    $("audStatTotal").textContent = String(auditLogs.length);
    $("audStatCrit").textContent = String(critTotal);
    $("audStatWarn").textContent = String(warnTotal);
    $("audStatNoise").textContent = String(legacyRelayNoiseCount);
    $("auditNoisePill").textContent = legacyRelayNoiseCount > 0
      ? `${legacyRelayNoiseCount} legado(s) oculto(s)`
      : "0 ruído legado";

    const cleanBtn = $("btnCleanRelayNoise");
    const noiseBanner = $("auditNoiseBanner");
    if (legacyRelayNoiseCount > 0) {
      cleanBtn.classList.remove("hidden");
      noiseBanner.classList.remove("hidden");
      cleanBtn.textContent = `Limpar ruído Relay legado (${legacyRelayNoiseCount})`;
    } else {
      cleanBtn.classList.add("hidden");
      noiseBanner.classList.add("hidden");
    }

    const rows = auditLogs.filter((r) => {
      const sev = auditSeverity(r.action);
      const cat = auditCategory(r.action);
      if (sevFilter !== "all" && sev !== sevFilter) return false;
      if (catFilter !== "all" && cat !== catFilter) return false;
      if (q && !`${r.action} ${r.actor} ${r.target} ${r.details} ${r.ip}`.toLowerCase().includes(q)) return false;
      return true;
    });

    const selected = rows.find((r) => r.id === selAuditId) || rows[0] || null;
    if (selected) selAuditId = selected.id;

    $("auditBody").innerHTML = rows.length
      ? rows.map((r) => {
          const sev = auditSeverity(r.action);
          const sCls = sev === "critical" ? "b-err" : sev === "warning" ? "b-warn" : "b-info";
          const sLbl = sev === "critical" ? "Crítico" : sev === "warning" ? "Aviso" : "Info";
          const isSel = selected && selected.id === r.id;
          return `
            <tr class="clickable ${isSel ? "selected" : ""}" tabindex="0" data-sel-audit="${r.id}">
              <td class="mono muted nowrap">${esc(fmtDateTime(r.created_at))}</td>
              <td><span class="badge ${sCls}">${sLbl}</span></td>
              <td>
                <div class="mono" style="font-weight:700;">${esc(r.action)}</div>
                <div class="cell-sub">${esc(r.details || "--")}</div>
              </td>
              <td>${esc(r.target || "--")}</td>
              <td class="mono muted nowrap">${esc(r.ip || "--")}</td>
            </tr>
          `;
        }).join("")
      : `<tr><td colspan="5" class="empty">Nenhum evento de auditoria encontrado com este filtro.</td></tr>`;

    const insp = $("auditInspector");
    if (!selected) {
      insp.innerHTML = `<div class="empty">Selecione um evento na tabela para inspecionar os detalhes.</div>`;
    } else {
      const sev = auditSeverity(selected.action);
      const sCls = sev === "critical" ? "b-err" : sev === "warning" ? "b-warn" : "b-info";
      insp.innerHTML = `
        <div class="card-head" style="margin-bottom:0.35rem;">
          <h2>Detalhe do Evento</h2>
          <span class="badge ${sCls} mono">${esc(selected.action)}</span>
        </div>
        <div>
          <div class="aud-kv"><span>Categoria</span><strong style="text-transform:capitalize;">${esc(auditCategory(selected.action))}</strong></div>
          <div class="aud-kv"><span>Ator</span><strong class="mono">${esc(selected.actor)}</strong></div>
          <div class="aud-kv"><span>Alvo</span><strong>${esc(selected.target || "--")}</strong></div>
          <div class="aud-kv"><span>IP de origem</span><strong class="mono">${esc(selected.ip || "--")}</strong></div>
          <div class="aud-kv"><span>Data/Hora</span><strong class="mono">${esc(fmtDateTime(selected.created_at))}</strong></div>
        </div>
        <div class="subpanel" style="font-size:12.5px;">${esc(selected.details || "Sem detalhes adicionais.")}</div>
        <div class="aud-tip">${esc(auditAdvice(selected.action))}</div>
      `;
    }
  }

  function renderInfra() {
    $("infraGrace").textContent = `Tolerância offline: ${meta.graceDays || 3} dias`;
    $("infraVersion").textContent = `v${meta.serverVersion || "4.0.0"}`;
    $("infraUptime").textContent = `Uptime: ${fmtUptime(meta.uptimeSec)}`;
    $("pubKeyText").value = meta.publicKey || "";
    const single = (meta.publicKey || "").replace(/\r?\n/g, "\\n");
    $("envSnippet").value = `LICENSE_SERVER_URL=${window.location.origin}/api/license\nLICENSE_PUBLIC_KEY="${single}"`;

    $("backupsList").innerHTML = backups.length
      ? backups.map((b) => `
          <div class="bkp-row">
            <div class="truncate"><div class="mono bkp-name">${esc(b.filename)}</div><div class="bkp-date">${esc(fmtDateTime(b.createdAt))}</div></div>
            <span class="badge b-info mono">${esc(b.sizeKb)} KB</span>
          </div>
        `).join("")
      : `<div class="empty">Nenhum backup gerado ainda.</div>`;
  }

  // Command Palette (Ctrl+K)
  function openCmdk() {
    $("cmdkOverlay").classList.remove("hidden");
    const inp = $("cmdkInput");
    inp.value = "";
    cmdkActiveIdx = 0;
    renderCmdkList("");
    inp.focus();
  }

  function closeCmdk() {
    $("cmdkOverlay").classList.add("hidden");
  }

  function buildCmdkCatalog() {
    return [
      ...licenses.map((l) => ({
        label: l.clientName,
        sub: `${l.lastHostname || l.licenseKey} • ${l.relayInfo?.online ? "WSS ON" : "Licença"}`,
        run: () => openClientDrawer(l.id, "key"),
      })),
      { label: "Ir para Dashboard", sub: "Visão Executiva", run: () => switchNav("cockpit") },
      { label: "Ir para Clientes & Licenças", sub: "Tabela Executiva", run: () => switchNav("clients") },
      { label: "Ir para Dispositivos Remotos", sub: "Provisionamento Ed25519", run: () => switchNav("remote") },
      { label: "Ir para Metas & Planos", sub: "Comercial", run: () => switchNav("plans") },
      { label: "Ir para Auditoria Zero-Noise", sub: "Governança", run: () => switchNav("audit") },
      { label: "Ir para Ed25519 & Backups", sub: "Infraestrutura", run: () => switchNav("infra") },
      { label: "Nova Licença", sub: "Ação rápida", run: () => openLicModal(null, "enterprise") },
      { label: "Alternar Tema Visual", sub: theme === "obsidian" ? "Mudar para Claro" : "Mudar para Obsidian", run: () => { applyTheme(theme === "obsidian" ? "enterprise" : "obsidian"); renderAll(); } },
    ];
  }

  function renderCmdkList(query) {
    const q = String(query || "").trim().toLowerCase();
    cmdkItems = buildCmdkCatalog().filter((it) => !q || `${it.label} ${it.sub}`.toLowerCase().includes(q));
    if (cmdkActiveIdx >= cmdkItems.length) cmdkActiveIdx = 0;
    $("cmdkList").innerHTML = cmdkItems.length
      ? cmdkItems.map((it, idx) => `
          <button type="button" class="cmdk-item ${idx === cmdkActiveIdx ? "active" : ""}" data-cmdk-idx="${idx}">
            <span><strong>${esc(it.label)}</strong></span>
            <small class="mono">${esc(it.sub)}</small>
          </button>
        `).join("")
      : `<div class="empty">Nenhum resultado para "${esc(query)}".</div>`;
  }

  function switchNav(next) {
    nav = next;
    setSidebarOpen(false);
    renderAll();
  }

  function openLicModal(lic = null, presetKey = null) {
    $("fId").value = lic ? lic.id : "";
    $("licModalTitle").textContent = lic ? `Editar: ${lic.clientName}` : "Nova Licença";
    $("licModalSub").textContent = lic ? `Chave: ${lic.licenseKey}` : "Uma chave única Ed25519 será gerada automaticamente";
    const resolvedPreset = lic ? null : (presetKey && PLANS[presetKey] ? presetKey : "enterprise");
    const p = resolvedPreset ? PLANS[resolvedPreset] : null;
    $("fClient").value = lic ? lic.clientName : "";
    $("fProduct").value = lic ? lic.product : "idpulse";
    $("fContact").value = lic ? lic.contact : "";
    $("fPlanName").value = lic ? (lic.planName || "") : (p ? p.name : "Enterprise");
    $("fPrice").value = lic ? (lic.monthlyPrice || 0) : (p ? p.price : 490);
    $("fStatus").value = lic ? lic.status : "active";
    $("fExpires").value = lic ? (lic.expiresAt || "") : "";
    $("fLocked").value = lic ? String(lic.machineLocked) : "true";
    $("fMaxCondos").value = lic ? (lic.limits?.maxCondos || 0) : (p ? p.maxCondos : 0);
    $("fMaxUsers").value = lic ? (lic.limits?.maxUsers || 0) : (p ? p.maxUsers : 0);
    $("fMsg").value = lic ? lic.message : "";
    $("fNotes").value = lic ? lic.notes : "";
    const featsSrc = lic ? (lic.features || {}) : (p ? p.features : PLANS.enterprise.features);
    $("licModalFeats").innerHTML = FEATURES.map((f) => {
      const on = featsSrc[f.key] !== false;
      return `
        <label class="toggle-row">
          <div class="truncate"><strong>${esc(f.label)}</strong><small>${esc(f.group)}</small></div>
          <span class="switch">
            <input type="checkbox" data-modal-feat="${esc(f.key)}" ${on ? "checked" : ""} />
            <span class="slider"></span>
          </span>
        </label>
      `;
    }).join("");
    $("licForm").dataset.preset = resolvedPreset || "";
    $("licModal").classList.remove("hidden");
    $("fClient").focus();
  }

  function openDevModal(preCondoId = null) {
    if (!remoteClientId) {
      toast("Selecione ou cadastre um cliente primeiro.", "warn");
      return;
    }
    const c = licenses.find((x) => x.id === remoteClientId);
    const condos = remoteDetail.inventory?.condos || [];
    $("devModalSub").textContent = `Destino: ${c ? c.clientName : "--"} • Assinado com Ed25519`;
    $("dCondo").innerHTML = condos.length
      ? condos.map((cd) => `<option value="${cd.id}" ${Number(preCondoId) === Number(cd.id) ? "selected" : ""}>${esc(cd.name)}</option>`).join("")
      : `<option value="">(Criar novo no campo ao lado)</option>`;
    $("devModal").classList.remove("hidden");
    $("dName").focus();
  }

  async function copyText(text, label) {
    try {
      await navigator.clipboard.writeText(text);
      toast(`${label} copiado!`);
    } catch {
      toast("Falha ao copiar automaticamente.", "warn");
    }
  }

  async function downloadWithAuth(url, fallback) {
    try {
      const res = await fetch(url, { headers: { Authorization: `Bearer ${token}` } });
      if (res.status === 401) { clearSession(); showLogin(); return; }
      if (!res.ok) throw new Error(`Erro HTTP ${res.status}`);
      const blob = await res.blob();
      const objUrl = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = objUrl;
      const cd = res.headers.get("content-disposition") || "";
      const match = cd.match(/filename="([^"]+)"/i);
      a.download = match ? match[1] : fallback;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(objUrl), 2000);
      toast(`Download iniciado: ${a.download}`);
    } catch (err) {
      toast(err.message, "err");
    }
  }

  // Event bindings
  document.querySelectorAll(".nav-item[data-nav]").forEach((b) => { b.onclick = () => switchNav(b.dataset.nav); });
  $("btnOpenNav").onclick = () => setSidebarOpen(true);
  $("btnCloseNav").onclick = $("mobBackdrop").onclick = () => setSidebarOpen(false);
  $("btnOpenCmdk").onclick = openCmdk;
  $("btnCloseCmdk").onclick = closeCmdk;
  $("cmdkOverlay").onclick = (e) => { if (e.target.id === "cmdkOverlay") closeCmdk(); };
  $("cmdkInput").addEventListener("input", (e) => { cmdkActiveIdx = 0; renderCmdkList(e.target.value); });
  $("cmdkInput").addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" && cmdkItems.length) {
      e.preventDefault();
      cmdkActiveIdx = (cmdkActiveIdx + 1) % cmdkItems.length;
      renderCmdkList(e.target.value);
    } else if (e.key === "ArrowUp" && cmdkItems.length) {
      e.preventDefault();
      cmdkActiveIdx = (cmdkActiveIdx - 1 + cmdkItems.length) % cmdkItems.length;
      renderCmdkList(e.target.value);
    } else if (e.key === "Enter" && cmdkItems[cmdkActiveIdx]) {
      e.preventDefault();
      const chosen = cmdkItems[cmdkActiveIdx];
      closeCmdk();
      chosen.run();
    }
  });
  $("clientDrawerOverlay").onclick = (e) => { if (e.target.id === "clientDrawerOverlay") closeClientDrawer(); };

  $("btnTheme").onclick = () => { applyTheme(theme === "obsidian" ? "enterprise" : "obsidian"); renderAll(); };
  $("btnRefreshAll").onclick = () => { loadAll(); toast("Dados sincronizados."); };
  $("btnRetrySync").onclick = () => { loadAll(); };
  $("btnAlertBell").onclick = () => { sevFilter = "critical"; switchNav("audit"); };
  $("btnDashViewAudit").onclick = () => switchNav("audit");
  $("btnTogglePw").onclick = () => { $("lPass").type = $("lPass").type === "password" ? "text" : "password"; };
  $("btnHeroAddDev").onclick = () => { switchNav("remote"); openDevModal(); };
  $("btnHeroNewLic").onclick = () => openLicModal(null, "enterprise");
  $("btnNewRemoteDev").onclick = () => openDevModal();
  $("btnNewRemoteCondo").onclick = () => {
    if (!remoteClientId) return toast("Cadastre um cliente primeiro.", "warn");
    $("condoModal").classList.remove("hidden");
    $("cName").focus();
  };
  $("btnRefreshRemote").onclick = async () => { await loadRemoteDetail(remoteClientId); renderRemote(); toast("Fila atualizada."); };
  $("remoteClientSel").onchange = async (e) => { remoteClientId = Number(e.target.value); await loadRemoteDetail(remoteClientId); renderRemote(); };
  $("btnNewClient").onclick = () => openLicModal(null, "enterprise");
  $("btnExportCsv").onclick = () => downloadWithAuth("/api/admin/licenses/export.csv", "licencas.csv");
  $("btnExportAuditCsv").onclick = () => {
    const q = encodeURIComponent(($("auditSearch").value || "").trim());
    downloadWithAuth(`/api/admin/audit/export.csv${q ? `?q=${q}` : ""}`, "auditoria_idpulse.csv");
  };
  $("btnCleanRelayNoise").onclick = async () => {
    const ok = await askConfirm(
      "Limpar ruído Relay legado",
      `Remover ${legacyRelayNoiseCount} registro(s) antigos de RELAY_CONECTADO da auditoria? Os demais eventos de segurança serão preservados.`,
      "Limpar registros",
      false
    );
    if (!ok) return;
    try {
      const res = await api("/api/admin/audit/relay-noise", { method: "DELETE" });
      toast(`${res.deleted || 0} registro(s) legado(s) removido(s)!`);
      await loadAll();
    } catch (err) { toast(err.message, "err"); }
  };
  $("btnCopyPub").onclick = () => copyText(meta.publicKey || "", "Chave pública Ed25519");
  $("btnCopyEnv").onclick = () => copyText($("envSnippet").value, "Snippet .env");
  $("btnDownloadDb").onclick = () => downloadWithAuth("/api/admin/backups/download", "licenses.db");
  $("btnRunBackup").onclick = async () => {
    try {
      const res = await api("/api/admin/backups/run", { method: "POST" });
      backups = res.backups || backups;
      renderInfra();
      toast(`Backup criado: ${res.backup?.filename || "OK"}`);
    } catch (err) { toast(err.message, "err"); }
  };

  $("btnLogout").onclick = async () => {
    try { if (token) await api("/api/admin/logout", { method: "POST" }); } catch { /* ignore */ }
    clearSession();
    showLogin();
  };

  $("btnConfirmCancel").onclick = () => resolveConfirm(false);
  $("btnConfirmOk").onclick = () => resolveConfirm(true);

  document.querySelectorAll("[data-close]").forEach((b) => {
    b.onclick = () => $(b.dataset.close).classList.add("hidden");
  });

  document.querySelectorAll("[data-range]").forEach((b) => {
    b.onclick = () => {
      chartRange = Number(b.dataset.range);
      chartPointIdx = null;
      document.querySelectorAll("[data-range]").forEach((x) => x.classList.toggle("active", x === b));
      renderAll();
    };
  });
  document.querySelectorAll("[data-metric]").forEach((b) => {
    b.onclick = () => {
      chartMetric = b.dataset.metric;
      chartPointIdx = null;
      document.querySelectorAll("[data-metric]").forEach((x) => x.classList.toggle("active", x === b));
      renderAll();
    };
  });
  document.querySelectorAll("[data-ctype]").forEach((b) => {
    b.onclick = () => {
      chartType = b.dataset.ctype;
      document.querySelectorAll("[data-ctype]").forEach((x) => x.classList.toggle("active", x === b));
      renderAll();
    };
  });
  document.querySelectorAll("[data-st]").forEach((b) => {
    b.onclick = () => {
      stFilter = b.dataset.st;
      document.querySelectorAll("[data-st]").forEach((x) => x.classList.toggle("active", x === b));
      renderClients();
    };
  });
  document.querySelectorAll("[data-sev]").forEach((b) => {
    b.onclick = () => {
      sevFilter = b.dataset.sev;
      document.querySelectorAll("[data-sev]").forEach((x) => x.classList.toggle("active", x === b));
      renderAudit();
    };
  });
  $("auditCategory").onchange = (e) => { catFilter = e.target.value; renderAudit(); };

  $("clientSearch").addEventListener("input", renderClients);
  $("auditSearch").addEventListener("input", () => {
    clearTimeout(auditSearchTimer);
    auditSearchTimer = setTimeout(renderAudit, 180);
  });

  // Teclado para elementos focáveis (gráfico, tabela de clientes e tabela de auditoria)
  document.body.addEventListener("keydown", (e) => {
    if (e.key !== "Enter" && e.key !== " ") return;
    const pt = e.target.closest("[data-chart-pt]");
    if (pt) {
      e.preventDefault();
      chartPointIdx = Number(pt.dataset.chartPt);
      const mrr = licenses.filter((l) => l.status !== "disabled").reduce((s, l) => s + (l.monthlyPrice || 0), 0);
      renderCockpitChart(mrr);
      return;
    }
    const drw = e.target.closest("tr[data-open-drawer]");
    if (drw) {
      e.preventDefault();
      openClientDrawer(Number(drw.dataset.openDrawer), drw.dataset.drawerTab || null);
      return;
    }
    const aud = e.target.closest("tr[data-sel-audit]");
    if (aud) {
      e.preventDefault();
      selAuditId = Number(aud.dataset.selAudit);
      renderAudit();
    }
  });

  // Delegação de mudança nos switches de privilégios para evitar reset pelo auto-refresh
  $("clientInspector").addEventListener("change", (e) => {
    if (e.target.matches("[data-feat-toggle]")) {
      drawerFeatsDirty = true;
    }
  });

  // Delegação global para botões dinâmicos
  document.body.addEventListener("click", async (e) => {
    if (e.target.closest("#btnCloseDrawer")) { closeClientDrawer(); return; }
    const cmdkOpt = e.target.closest("[data-cmdk-idx]");
    if (cmdkOpt) {
      const chosen = cmdkItems[Number(cmdkOpt.dataset.cmdkIdx)];
      closeCmdk();
      if (chosen) chosen.run();
      return;
    }
    const chartPtEl = e.target.closest("[data-chart-pt]");
    if (chartPtEl) {
      chartPointIdx = Number(chartPtEl.dataset.chartPt);
      const mrr = licenses.filter((l) => l.status !== "disabled").reduce((s, l) => s + (l.monthlyPrice || 0), 0);
      renderCockpitChart(mrr);
      return;
    }
    const openDrw = e.target.closest("[data-open-drawer]");
    if (openDrw) {
      openClientDrawer(Number(openDrw.dataset.openDrawer), openDrw.dataset.drawerTab || null);
      return;
    }
    const goRemote = e.target.closest("[data-go-remote]");
    if (goRemote) {
      closeClientDrawer();
      remoteClientId = Number(goRemote.dataset.goRemote);
      await loadRemoteDetail(remoteClientId);
      switchNav("remote");
      return;
    }
    const openAudit = e.target.closest("[data-open-audit-id]");
    if (openAudit) {
      selAuditId = Number(openAudit.dataset.openAuditId);
      switchNav("audit");
      return;
    }
    const selAud = e.target.closest("[data-sel-audit]");
    if (selAud) { selAuditId = Number(selAud.dataset.selAudit); renderAudit(); return; }
    const it = e.target.closest("[data-it]");
    if (it) { inspTab = it.dataset.it; drawerFeatsDirty = false; renderClientDrawer(); return; }
    const addIn = e.target.closest("[data-add-in-condo]");
    if (addIn) { openDevModal(addIn.dataset.addInCondo); return; }
    const newPlan = e.target.closest("[data-new-plan]");
    if (newPlan) { openLicModal(null, newPlan.dataset.newPlan); return; }
    const copyBtn = e.target.closest("[data-copy-key]");
    if (copyBtn) { copyText(copyBtn.dataset.copyKey, "Chave"); return; }

    const c = licenses.find((x) => x.id === selClientId);
    try {
      const delDev = e.target.closest("[data-del-dev]");
      if (delDev) {
        const ok = await askConfirm("Remover dispositivo remotamente", `Enviar comando assinado para remover "${delDev.dataset.devName}" no cliente?`, "Enviar remoção");
        if (!ok) return;
        await api(`/api/admin/licenses/${remoteClientId}/commands`, {
          method: "POST",
          body: JSON.stringify({ action: "REMOVE_DEVICE", payload: { deviceId: Number(delDev.dataset.delDev), deviceName: delDev.dataset.devName } }),
        });
        toast("Comando REMOVE_DEVICE enviado para a fila!");
        await loadAll();
        return;
      }
      const cancelCmd = e.target.closest("[data-cancel-cmd]");
      if (cancelCmd) {
        await api(`/api/admin/commands/${encodeURIComponent(cancelCmd.dataset.cancelCmd)}`, { method: "DELETE" });
        toast("Comando cancelado.");
        await loadAll();
        return;
      }
      if (e.target.id === "btnSaveFeats" && c) {
        const features = {};
        $("clientInspector").querySelectorAll("[data-feat-toggle]").forEach((cb) => { features[cb.dataset.featToggle] = cb.checked; });
        await api(`/api/admin/licenses/${c.id}`, { method: "PUT", body: JSON.stringify({ features }) });
        drawerFeatsDirty = false;
        toast("Privilégios salvos!");
        await loadAll();
        return;
      }
      const presetBtn = e.target.closest("[data-apply-preset]");
      if (presetBtn && c) {
        const p = PLANS[presetBtn.dataset.applyPreset];
        if (!p) return;
        $("clientInspector").querySelectorAll("[data-feat-toggle]").forEach((cb) => {
          cb.checked = Boolean(p.features[cb.dataset.featToggle]);
        });
        drawerFeatsDirty = true;
        toast(`Preset ${p.name} selecionado — clique em Salvar Privilégios para aplicar.`, "warn");
        return;
      }
      const qs = e.target.closest("[data-quick-status]");
      if (qs && c) {
        await api(`/api/admin/licenses/${c.id}`, { method: "PUT", body: JSON.stringify({ status: qs.dataset.quickStatus }) });
        toast(`Status atualizado para ${qs.dataset.quickStatus.toUpperCase()}!`);
        await loadAll();
        return;
      }
      if (e.target.id === "btnSaveMsg" && c) {
        await api(`/api/admin/licenses/${c.id}`, { method: "PUT", body: JSON.stringify({ message: $("inpInspMsg").value.trim() }) });
        toast("Mensagem atualizada!");
        await loadAll();
        return;
      }
      const extBtn = e.target.closest("[data-ext-days]");
      if (extBtn && c) {
        const res = await api(`/api/admin/licenses/${c.id}/extend`, { method: "POST", body: JSON.stringify({ days: Number(extBtn.dataset.extDays) }) });
        toast(`Validade: ${fmtDateBr(res.license.expiresAt)}`);
        await loadAll();
        return;
      }
      const copyApp = e.target.closest("[data-copy-app]");
      if (copyApp) {
        const link = `${window.location.origin}/api/license/app/`;
        copyText(link, "Link do App");
        return;
      }
      const toggleRelay = e.target.closest("[data-toggle-relay]");
      if (toggleRelay) {
        const enable = toggleRelay.dataset.relayNext === "true";
        const ok = await askConfirm(
          enable ? "Liberar Relay Mobile" : "Bloquear Relay Mobile",
          enable ? "Permitir que o app mobile acesse esta base via túnel WSS?" : "Desconectar o túnel WSS imediatamente e bloquear o acesso mobile a esta base?",
          enable ? "Liberar Relay" : "Bloquear Relay",
          !enable
        );
        if (!ok) return;
        await api(`/api/admin/licenses/${toggleRelay.dataset.toggleRelay}/relay`, { method: "PATCH", body: JSON.stringify({ enabled: enable }) });
        toast(enable ? "Relay Mobile liberado!" : "Relay Mobile bloqueado!", enable ? "ok" : "warn");
        await loadAll();
        return;
      }
      const resetPc = e.target.closest("[data-reset-pc]");
      if (resetPc) {
        const ok = await askConfirm("Liberar troca de PC", "Desvincular o computador atual para permitir ativação em outra máquina?", "Liberar PC", false);
        if (!ok) return;
        await api(`/api/admin/licenses/${resetPc.dataset.resetPc}/reset-machine`, { method: "POST" });
        toast("Trava de PC liberada!");
        await loadAll();
        return;
      }
      const regen = e.target.closest("[data-regen-key]");
      if (regen) {
        const ok = await askConfirm("Regenerar chave", "A chave atual será invalidada imediatamente. Continuar?", "Regenerar");
        if (!ok) return;
        const res = await api(`/api/admin/licenses/${regen.dataset.regenKey}/regenerate-key`, { method: "POST", body: JSON.stringify({ resetMachine: true }) });
        toast(`Nova chave: ${res.license.licenseKey}`, "warn");
        await loadAll();
        return;
      }
      const editLic = e.target.closest("[data-edit-lic]");
      if (editLic) {
        const target = licenses.find((x) => x.id === Number(editLic.dataset.editLic));
        if (target) openLicModal(target);
        return;
      }
      const delLic = e.target.closest("[data-del-lic]");
      if (delLic) {
        const target = licenses.find((x) => x.id === Number(delLic.dataset.delLic));
        if (!target) return;
        const ok = await askConfirm("Excluir licença", `Remover definitivamente "${target.clientName}"?`, "Excluir");
        if (!ok) return;
        await api(`/api/admin/licenses/${target.id}`, { method: "DELETE" });
        closeClientDrawer();
        toast("Licença excluída.");
        await loadAll();
      }
    } catch (err) {
      toast(err.message, "err");
    }
  });

  // Forms
  $("loginForm").onsubmit = async (e) => {
    e.preventDefault();
    $("lErr").classList.add("hidden");
    $("btnLoginSubmit").disabled = true;
    try {
      const data = await api("/api/admin/login", {
        method: "POST",
        body: JSON.stringify({ username: $("lUser").value.trim(), password: $("lPass").value }),
      });
      token = data.token;
      localStorage.setItem("lic_admin_token", token);
      $("lPass").value = "";
      showApp();
    } catch (err) {
      $("lErr").textContent = err.message;
      $("lErr").classList.remove("hidden");
    } finally {
      $("btnLoginSubmit").disabled = false;
    }
  };

  $("licForm").onsubmit = async (e) => {
    e.preventDefault();
    const id = $("fId").value;
    const presetKey = $("licForm").dataset.preset;
    const body = {
      clientName: $("fClient").value.trim(),
      product: $("fProduct").value.trim() || "idpulse",
      contact: $("fContact").value.trim(),
      planName: $("fPlanName").value.trim(),
      monthlyPrice: Number($("fPrice").value) || 0,
      status: $("fStatus").value,
      expiresAt: $("fExpires").value,
      machineLocked: $("fLocked").value === "true",
      limits: { maxCondos: Number($("fMaxCondos").value) || 0, maxUsers: Number($("fMaxUsers").value) || 0 },
      message: $("fMsg").value.trim(),
      notes: $("fNotes").value.trim(),
    };
    const modalFeats = {};
    $("licModalFeats").querySelectorAll("[data-modal-feat]").forEach((cb) => {
      modalFeats[cb.dataset.modalFeat] = cb.checked;
    });
    if (Object.keys(modalFeats).length > 0) {
      body.features = modalFeats;
    } else if (!id && presetKey && PLANS[presetKey]) {
      body.features = PLANS[presetKey].features;
    }
    try {
      if (id) {
        await api(`/api/admin/licenses/${id}`, { method: "PUT", body: JSON.stringify(body) });
        toast("Licença atualizada!");
      } else {
        const res = await api("/api/admin/licenses", { method: "POST", body: JSON.stringify(body) });
        selClientId = res.license.id;
        toast(`Licença emitida: ${res.license.licenseKey}`);
      }
      $("licModal").classList.add("hidden");
      await loadAll();
    } catch (err) { toast(err.message, "err"); }
  };

  $("devForm").onsubmit = async (e) => {
    e.preventDefault();
    const condoNew = $("dCondoNew").value.trim();
    const condoId = condoNew ? 0 : (Number($("dCondo").value) || 0);
    const payload = {
      condoId,
      condoName: condoNew,
      name: $("dName").value.trim(),
      type: $("dType").value,
      ip: $("dIp").value.trim(),
      port: $("dPort").value || "80",
      login: $("dLogin").value.trim() || "admin",
      senha: $("dPass").value,
      sip_ramal: $("dRamal").value.trim(),
      sip_enabled: Boolean($("dRamal").value.trim()),
      rtsp_url: $("dRtsp").value.trim(),
      rtsp_popup_enabled: Boolean($("dRtsp").value.trim()),
    };
    try {
      const res = await api(`/api/admin/licenses/${remoteClientId}/commands`, {
        method: "POST",
        body: JSON.stringify({ action: "ADD_DEVICE", payload }),
      });
      $("devModal").classList.add("hidden");
      $("devForm").reset();
      $("dLogin").value = "admin";
      $("dPort").value = "80";
      toast(`${res.command.commandUid} assinado e enviado para a fila!`);
      await loadAll();
    } catch (err) { toast(err.message, "err"); }
  };

  $("condoForm").onsubmit = async (e) => {
    e.preventDefault();
    try {
      const res = await api(`/api/admin/licenses/${remoteClientId}/commands`, {
        method: "POST",
        body: JSON.stringify({
          action: "ADD_CONDO",
          payload: { name: $("cName").value.trim(), city: $("cCity").value.trim(), partner: $("cPartner").value.trim() },
        }),
      });
      $("condoModal").classList.add("hidden");
      $("condoForm").reset();
      toast(`${res.command.commandUid} enviado para criar condomínio!`);
      await loadAll();
    } catch (err) { toast(err.message, "err"); }
  };

  document.addEventListener("keydown", (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") {
      e.preventDefault();
      if (token) openCmdk();
    } else if (e.key === "Escape") {
      if (!$("cmdkOverlay").classList.contains("hidden")) { closeCmdk(); return; }
      if (!$("confirmOverlay").classList.contains("hidden")) { resolveConfirm(false); return; }
      if (!$("licModal").classList.contains("hidden")) { $("licModal").classList.add("hidden"); return; }
      if (!$("devModal").classList.contains("hidden")) { $("devModal").classList.add("hidden"); return; }
      if (!$("condoModal").classList.contains("hidden")) { $("condoModal").classList.add("hidden"); return; }
      if (drawerOpen) { closeClientDrawer(); return; }
      setSidebarOpen(false);
    }
  });

  applyTheme(theme);
  if (token) showApp();
  else showLogin();
})();
