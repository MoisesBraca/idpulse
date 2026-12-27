const { checkDevice, testDevicePing, testDeviceVoip } = require("../services/monitor");
const { getAppSettings } = require("../services/appSettings");
const { notifyTelegramEvent, formatDuration, getTelegramConfig, sendTelegramRaw } = require("../services/telegram");
const { isLicenseActive, hasFeature } = require("../services/license");
const { voipEngine } = require("../services/voipEngine");

let isRunning = false;
const CONCURRENCY_LIMIT = 10;
const MASS_OUTAGE_COOLDOWN_MS = 15 * 60 * 1000;
let lastMassBaseAlertAt = 0;
let lastMassVoipAlertAt = 0;
let globalVoipFailureCount = 0;

let globalVoipState = {
  enabled: false,
  host: "",
  port: 5060,
  suppressSip: true,
  status: "checking",
  latency: null,
  offlineSince: null,
  lastChecked: null,
};

function getGlobalVoipStatus() {
  return { ...globalVoipState };
}

async function checkGlobalVoipServer(db, options = {}) {
  try {
    const cfg = await getAppSettings(db);
    if (!cfg.voipEnabled || !cfg.voipHost) {
      globalVoipFailureCount = 0;
      globalVoipState = {
        enabled: false,
        host: cfg.voipHost || "",
        port: cfg.voipPort || 5060,
        suppressSip: cfg.voipSuppressSip !== false,
        status: "checking",
        latency: null,
        offlineSince: null,
        lastChecked: null,
      };
      return getGlobalVoipStatus();
    }

    const targetChanged =
      !globalVoipState.enabled ||
      globalVoipState.host !== cfg.voipHost ||
      Number(globalVoipState.port || 5060) !== Number(cfg.voipPort || 5060);
    if (targetChanged) {
      globalVoipFailureCount = 0;
    }

    const prevStatus = targetChanged ? "checking" : globalVoipState.status;
    const prevOfflineSince = targetChanged ? null : globalVoipState.offlineSince;
    const voipThreshold = options.manual ? 1 : Math.max(1, Number(cfg.voipFailureThreshold) || 3);

    let res = await testDeviceVoip({ ip: cfg.voipHost, port: String(cfg.voipPort || 5060) });
    if (!res.online && prevStatus !== "offline") {
      await new Promise((r) => setTimeout(r, 3000));
      res = await testDeviceVoip({ ip: cfg.voipHost, port: String(cfg.voipPort || 5060) });
    }

    if (res.online) {
      globalVoipFailureCount = 0;
    } else if (prevStatus === "online" && !options.manual) {
      globalVoipFailureCount += 1;
      if (globalVoipFailureCount < voipThreshold) {
        console.log(`[Worker] Servidor VoIP Global: falha ${globalVoipFailureCount}/${voipThreshold} — aguardando confirmação`);
        globalVoipState = {
          ...globalVoipState,
          enabled: true,
          host: cfg.voipHost,
          port: cfg.voipPort || 5060,
          suppressSip: cfg.voipSuppressSip !== false,
          status: "online",
          lastChecked: new Date().toISOString(),
        };
        return getGlobalVoipStatus();
      }
    }

    const newStatus = res.online ? "online" : "offline";
    let durationSeconds = null;
    if (newStatus === "online" && prevOfflineSince) {
      const startMs = new Date(prevOfflineSince).getTime();
      if (!Number.isNaN(startMs)) {
        durationSeconds = Math.max(1, Math.round((Date.now() - startMs) / 1000));
      }
    }

    const changed = prevStatus !== newStatus && !(prevStatus === "checking" && newStatus === "online");
    if (changed) {
      const durLabel = durationSeconds ? ` (ficou fora por ${formatDuration(durationSeconds)})` : "";
      const ev = {
        condo_id: null,
        condo_name: "Global (Nuvem)",
        device_id: null,
        device_name: "Servidor VoIP",
        ip: cfg.voipHost,
        port: String(cfg.voipPort || 5060),
        event_type: "VOIP",
        status: newStatus === "online" ? "VOIP OK" : "VOIP OFF",
        details: newStatus === "online"
          ? `Servidor VoIP restabelecido${durLabel}`
          : `Sem resposta SIP OPTIONS (porta ${cfg.voipPort || 5060})`,
        sip_ramal: null,
        duration_seconds: newStatus === "online" ? durationSeconds : null,
      };
      await db.query(
        `INSERT INTO events (condo_id, condo_name, device_id, device_name, ip, port, event_type, status, details, sip_ramal, duration_seconds)
         VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
        [ev.condo_id, ev.condo_name, ev.device_id, ev.device_name, ev.ip, ev.port, ev.event_type, ev.status, ev.details, ev.sip_ramal, ev.duration_seconds]
      );
      notifyTelegramEvent(db, ev).catch(() => {});
      if (prevStatus === "offline" && newStatus === "online") {
        try {
          const nudged = voipEngine.nudgeOfflineAccounts("global_voip_recovered");
          if (nudged > 0) {
            console.log(`[Worker] Servidor VoIP voltou — reconexão imediata acionada em ${nudged} conta(s).`);
          }
        } catch {
          // não bloqueia o worker
        }
      }
    }

    globalVoipState = {
      enabled: true,
      host: cfg.voipHost,
      port: cfg.voipPort || 5060,
      suppressSip: cfg.voipSuppressSip !== false,
      status: newStatus,
      latency: res.latency,
      offlineSince: newStatus === "offline" ? (prevOfflineSince || new Date().toISOString()) : null,
      lastChecked: new Date().toISOString(),
    };
    return getGlobalVoipStatus();
  } catch (err) {
    console.error("[Worker] Erro ao checar Servidor VoIP Global:", err.message);
    return getGlobalVoipStatus();
  }
}

async function runWithConcurrency(items, limit, workerFn) {
  const results = [];
  let index = 0;

  async function next() {
    while (index < items.length) {
      const current = index++;
      try {
        const value = await workerFn(items[current]);
        results[current] = { status: "fulfilled", value };
      } catch (reason) {
        results[current] = { status: "rejected", reason };
      }
    }
  }

  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
  return results;
}

async function runMonitoringWorker(db) {
  if (!isLicenseActive()) return;
  if (isRunning) {
    console.warn("[Worker] Ciclo anterior ainda em execução — pulando sobreposição.");
    return;
  }

  isRunning = true;
  console.log("🔄 [Worker] Iniciando ciclo de checagem dos dispositivos...");
  try {
    // 1. Checa o Servidor VoIP Global em nuvem (se habilitado)
    const appCfg = await getAppSettings(db);
    await checkGlobalVoipServer(db);

    const checkOpts = {
      deviceFailureThreshold: appCfg.deviceFailureThreshold,
      voipFailureThreshold: appCfg.voipFailureThreshold,
    };

    const result = await db.query(
      `SELECT d.*, c.name AS condo_name
       FROM devices d
       LEFT JOIN condos c ON c.id = d.condo_id`
    );
    const devices = result.rows;

    const results = await runWithConcurrency(devices, CONCURRENCY_LIMIT, (d) => checkDevice(db, d, checkOpts));

    let success = 0;
    let failed = 0;
    for (const r of results) {
      if (r.status === "fulfilled") success++;
      else {
        failed++;
        console.error("❌ [Worker] Falha ao verificar dispositivo:", r.reason?.message);
      }
    }
    console.log(`✅ [Worker] Ciclo concluído. ${success} ok, ${failed} falhas.`);

    // Detecção inteligente de Queda Geral (Rede da Base vs. Queda exclusiva de VoIP/SIP)
    try {
      const freshDevices = (await db.query("SELECT id, condo_id, type, status, sip_enabled, sip_registered FROM devices")).rows;
      const offlineNetCondos = new Set();
      const sipOnlyCondos = new Set();
      let offlineVpnsCount = 0;
      let sipOnlyFacialsCount = 0;

      for (const d of freshDevices) {
        if (d.status === "offline") {
          if (d.type === "vpn") offlineVpnsCount++;
          if (d.type === "vpn" || d.type === "facial" || d.type === "centralizadora") {
            if (d.condo_id) offlineNetCondos.add(d.condo_id);
          }
        } else if (d.type === "facial" && d.sip_enabled && d.sip_registered === false) {
          sipOnlyFacialsCount++;
          if (d.condo_id) sipOnlyCondos.add(d.condo_id);
        }
      }

      const nowMs = Date.now();
      const cfg = await getTelegramConfig(db);
      if (hasFeature("telegram") && cfg.enabled && cfg.notifyMassOutage && cfg.botToken && cfg.chatIds.length > 0) {
        if ((offlineVpnsCount >= 3 || offlineNetCondos.size >= 4) && nowMs - lastMassBaseAlertAt >= MASS_OUTAGE_COOLDOWN_MS) {
          lastMassBaseAlertAt = nowMs;
          const msg = [
            `🚨 <b>QUEDA GERAL DE REDE / BASE DETECTADA</b>`,
            `🏢 <b>Condomínios afetados:</b> ${offlineNetCondos.size} (${offlineVpnsCount} VPNs offline)`,
            `🔎 Verifique o link de internet, roteador ou MikroTik da Base de Operações.`,
            `🕒 ${new Date().toLocaleString("pt-BR")}`,
          ].join("\n");
          for (const cid of cfg.chatIds) {
            sendTelegramRaw(cfg.botToken, cid, msg).catch(() => {});
          }
        } else if (offlineNetCondos.size < 3 && sipOnlyCondos.size >= 3 && nowMs - lastMassVoipAlertAt >= MASS_OUTAGE_COOLDOWN_MS) {
          lastMassVoipAlertAt = nowMs;
          const msg = [
            `📡 <b>QUEDA GERAL DE VOIP / SIP DETECTADA</b>`,
            `🏢 <b>Condomínios sem registro SIP:</b> ${sipOnlyCondos.size} (${sipOnlyFacialsCount} faciais)`,
            `✅ VPNs e acesso HTTP continuam normais — problema provável no <b>Servidor VoIP / PABX em Nuvem</b>.`,
            `🕒 ${new Date().toLocaleString("pt-BR")}`,
          ].join("\n");
          for (const cid of cfg.chatIds) {
            sendTelegramRaw(cfg.botToken, cid, msg).catch(() => {});
          }
        }
      }
    } catch { /* ignore mass outage check */ }

    // Checa também os telefones IP dos agentes (TIP 125i)
    try {
      const agentsRes = await db.query("SELECT * FROM agents");
      if (agentsRes.rows.length > 0) {
        await runWithConcurrency(agentsRes.rows, CONCURRENCY_LIMIT, async (ag) => {
          const pingRes = await testDevicePing({ ip: ag.ip });
          const phoneStatus = pingRes.online ? "online" : "offline";
          await db.query(
            "UPDATE agents SET phone_status = $1, latency = $2, last_checked = NOW() WHERE id = $3",
            [phoneStatus, pingRes.latency, ag.id]
          );
        });
      }
    } catch (agErr) {
      console.error("[Worker] Erro ao checar agentes TIP 125i:", agErr.message);
    }
  } catch (err) {
    console.error("❌ [Worker Error]:", err.message);
  } finally {
    isRunning = false;
  }
}

module.exports = { runMonitoringWorker, checkGlobalVoipServer, getGlobalVoipStatus };
