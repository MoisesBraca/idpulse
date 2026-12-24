const { testDeviceSip } = require("../services/monitor");
const { isLicenseActive, hasFeature } = require("../services/license");

let isRunning = false;
const CONCURRENCY_LIMIT = 12;

// Mapa em memória das ligações ativas: deviceId -> { callId, condoId, condoName, deviceName, sipRamal, startedAtMs, concurrentPeak }
const activeCalls = new Map();

async function runWithConcurrency(items, limit, workerFn) {
  let index = 0;
  async function next() {
    while (index < items.length) {
      const current = index++;
      try {
        await workerFn(items[current]);
      } catch {
        // Erros individuais não interrompem o ciclo
      }
    }
  }
  const workers = Array.from({ length: Math.min(limit, items.length) }, () => next());
  await Promise.all(workers);
}

async function finishCall(db, deviceId) {
  const active = activeCalls.get(deviceId);
  if (!active) return;
  activeCalls.delete(deviceId);

  const endedAt = new Date();
  const durationSeconds = Math.max(1, Math.round((endedAt.getTime() - active.startedAtMs) / 1000));

  try {
    await db.query(
      "UPDATE calls SET ended_at = $1, duration_seconds = $2, concurrent_peak = $3 WHERE id = $4",
      [endedAt, durationSeconds, active.concurrentPeak, active.callId]
    );
  } catch (err) {
    console.error("[CallWorker] Erro ao finalizar chamada:", err.message);
  }
}

async function startCall(db, d) {
  const startedAt = new Date();
  const currentConcurrent = activeCalls.size + 1;

  // Atualiza o pico simultâneo de todas as chamadas em andamento
  for (const [, existing] of activeCalls.entries()) {
    if (currentConcurrent > existing.concurrentPeak) {
      existing.concurrentPeak = currentConcurrent;
    }
  }

  try {
    const res = await db.query(
      `INSERT INTO calls (condo_id, device_id, condo_name, device_name, sip_ramal, started_at, concurrent_peak)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
      [
        d.condo_id,
        d.id,
        d.condo_name || "Desconhecido",
        d.name,
        d.sip_ramal || null,
        startedAt,
        currentConcurrent,
      ]
    );
    const callId = res.rows[0]?.id;
    activeCalls.set(d.id, {
      callId,
      deviceId: d.id,
      condoId: d.condo_id,
      condoName: d.condo_name || "Desconhecido",
      deviceName: d.name,
      sipRamal: d.sip_ramal || null,
      startedAtMs: startedAt.getTime(),
      startedAt: startedAt.toISOString(),
      concurrentPeak: currentConcurrent,
    });
  } catch (err) {
    console.error("[CallWorker] Erro ao registrar início de chamada:", err.message);
  }
}

async function runCallWorker(db) {
  if (!isLicenseActive() || !hasFeature("sip_calls")) return;
  if (isRunning) return;
  isRunning = true;

  try {
    const result = await db.query(
      `SELECT d.id, d.condo_id, d.name, d.ip, d.port, d.login, d.senha, d.sip_ramal, d.status, c.name AS condo_name
       FROM devices d
       LEFT JOIN condos c ON c.id = d.condo_id
       WHERE d.type = 'facial' AND d.sip_enabled = TRUE`
    );
    const devices = result.rows;
    const activeIdsInDb = new Set(devices.map((d) => d.id));

    // Fecha chamadas de dispositivos removidos ou que ficaram offline
    for (const [devId] of activeCalls.entries()) {
      const dev = devices.find((d) => d.id === devId);
      if (!activeIdsInDb.has(devId) || (dev && dev.status === "offline")) {
        await finishCall(db, devId);
      }
    }

    const onlineDevices = devices.filter((d) => d.status === "online");
    if (onlineDevices.length === 0) return;

    await runWithConcurrency(onlineDevices, CONCURRENCY_LIMIT, async (d) => {
      const sipRes = await testDeviceSip(d);
      const inCall = Boolean(sipRes.inCall);
      const wasInCall = activeCalls.has(d.id);

      if (inCall && !wasInCall) {
        await startCall(db, d);
      } else if (!inCall && wasInCall) {
        await finishCall(db, d.id);
      }
    });
  } catch (err) {
    console.error("[CallWorker] Erro:", err.message);
  } finally {
    isRunning = false;
  }
}

function getActiveCalls() {
  const now = Date.now();
  return Array.from(activeCalls.values()).map((c) => ({
    deviceId: c.deviceId,
    condoId: c.condoId,
    condoName: c.condoName,
    deviceName: c.deviceName,
    sipRamal: c.sipRamal,
    startedAt: c.startedAt,
    elapsedSeconds: Math.max(1, Math.round((now - c.startedAtMs) / 1000)),
  }));
}

function getActiveCallDeviceIds() {
  return new Set(activeCalls.keys());
}

async function flushActiveCalls(db) {
  const ids = Array.from(activeCalls.keys());
  for (const id of ids) {
    await finishCall(db, id);
  }
}

async function checkDevicesCallStatusNow(db, deviceIds) {
  const cleanIds = Array.from(
    new Set(
      (Array.isArray(deviceIds) ? deviceIds : [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0)
    )
  ).slice(0, 5);

  if (cleanIds.length === 0) {
    return { activeIds: [] };
  }

  const placeholders = cleanIds.map((_, i) => `$${i + 1}`).join(",");
  const res = await db.query(
    `SELECT d.id, d.condo_id, d.name, d.ip, d.port, d.login, d.senha, d.sip_ramal, d.status, c.name AS condo_name
     FROM devices d
     LEFT JOIN condos c ON c.id = d.condo_id
     WHERE d.id IN (${placeholders}) AND d.type = 'facial' AND d.sip_enabled = TRUE`,
    cleanIds
  );

  const activeIds = [];
  await Promise.all(
    res.rows.map(async (d) => {
      try {
        const sipRes = await testDeviceSip(d);
        if (sipRes.queryFailed) {
          // Erro transitório de rede/FCGI: preserva o estado atual para não fechar vídeo indevidamente
          if (activeCalls.has(d.id)) activeIds.push(d.id);
          return;
        }
        const inCall = Boolean(sipRes.inCall);
        const wasInCall = activeCalls.has(d.id);
        if (inCall && !wasInCall) {
          await startCall(db, d);
        } else if (!inCall && wasInCall) {
          await finishCall(db, d.id);
        }
        if (inCall) activeIds.push(d.id);
      } catch {
        if (activeCalls.has(d.id)) activeIds.push(d.id);
      }
    })
  );

  return { activeIds };
}

module.exports = { runCallWorker, checkDevicesCallStatusNow, getActiveCalls, getActiveCallDeviceIds, flushActiveCalls };
