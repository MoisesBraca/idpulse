const { upsertSetting } = require("./telegram");
const { validateLogoBase64 } = require("./security");

const DEFAULTS = {
  pollingIntervalSec: 30,
  callPollingSec: 5,
  concurrentAlertThreshold: 3,
  highLatencyMs: 250,
  companyName: "Grupo FOX Protege — Serviços e Sistemas",
  companyLogoBase64: "",
  voipEnabled: false,
  voipHost: "",
  voipPort: 5060,
  voipSuppressSip: true,
  voipFailureThreshold: 3,
  deviceFailureThreshold: 2,
};

const KEYS = [
  "app_polling_interval_sec",
  "app_call_polling_sec",
  "app_concurrent_threshold",
  "app_high_latency_ms",
  "app_company_name",
  "app_company_logo_base64",
  "app_voip_enabled",
  "app_voip_host",
  "app_voip_port",
  "app_voip_suppress_sip",
  "app_voip_failure_threshold",
  "app_device_failure_threshold",
];

async function getAppSettings(db) {
  try {
    const placeholders = KEYS.map((_, i) => `$${i + 1}`).join(",");
    const res = await db.query(
      `SELECT key, value FROM settings WHERE key IN (${placeholders})`,
      KEYS
    );
    const map = {};
    for (const r of res.rows) map[r.key] = r.value;

    const pollingIntervalSec = parseInt(map.app_polling_interval_sec, 10);
    const callPollingSec = map.app_call_polling_sec != null ? parseInt(map.app_call_polling_sec, 10) : DEFAULTS.callPollingSec;
    const concurrentAlertThreshold = parseInt(map.app_concurrent_threshold, 10);
    const highLatencyMs = map.app_high_latency_ms != null ? parseInt(map.app_high_latency_ms, 10) : DEFAULTS.highLatencyMs;
    const voipFailureThreshold = parseInt(map.app_voip_failure_threshold, 10);
    const deviceFailureThreshold = parseInt(map.app_device_failure_threshold, 10);

    return {
      pollingIntervalSec: Number.isFinite(pollingIntervalSec) && pollingIntervalSec >= 10 ? pollingIntervalSec : DEFAULTS.pollingIntervalSec,
      callPollingSec: Number.isFinite(callPollingSec) && callPollingSec >= 0 ? callPollingSec : DEFAULTS.callPollingSec,
      concurrentAlertThreshold: Number.isFinite(concurrentAlertThreshold) && concurrentAlertThreshold >= 1 ? concurrentAlertThreshold : DEFAULTS.concurrentAlertThreshold,
      highLatencyMs: Number.isFinite(highLatencyMs) && highLatencyMs >= 0 ? highLatencyMs : DEFAULTS.highLatencyMs,
      companyName: map.app_company_name || DEFAULTS.companyName,
      companyLogoBase64: map.app_company_logo_base64 || "",
      voipEnabled: map.app_voip_enabled === "true",
      voipHost: map.app_voip_host || "",
      voipPort: Number.isFinite(parseInt(map.app_voip_port, 10)) && parseInt(map.app_voip_port, 10) >= 1 && parseInt(map.app_voip_port, 10) <= 65535
        ? parseInt(map.app_voip_port, 10)
        : DEFAULTS.voipPort,
      voipSuppressSip: map.app_voip_suppress_sip !== "false",
      voipFailureThreshold: Number.isFinite(voipFailureThreshold) && voipFailureThreshold >= 1 && voipFailureThreshold <= 10
        ? voipFailureThreshold
        : DEFAULTS.voipFailureThreshold,
      deviceFailureThreshold: Number.isFinite(deviceFailureThreshold) && deviceFailureThreshold >= 1 && deviceFailureThreshold <= 10
        ? deviceFailureThreshold
        : DEFAULTS.deviceFailureThreshold,
    };
  } catch {
    return { ...DEFAULTS };
  }
}

async function saveAppSettings(db, input) {
  if (input.pollingIntervalSec != null) {
    const v = Math.min(300, Math.max(10, parseInt(input.pollingIntervalSec, 10) || 30));
    await upsertSetting(db, "app_polling_interval_sec", String(v));
  }
  if (input.callPollingSec != null) {
    const raw = parseInt(input.callPollingSec, 10);
    const v = Number.isNaN(raw) ? 5 : raw <= 0 ? 0 : Math.min(60, Math.max(3, raw));
    await upsertSetting(db, "app_call_polling_sec", String(v));
  }
  if (input.concurrentAlertThreshold != null) {
    const v = Math.min(20, Math.max(1, parseInt(input.concurrentAlertThreshold, 10) || 3));
    await upsertSetting(db, "app_concurrent_threshold", String(v));
  }
  if (input.highLatencyMs != null) {
    const raw = parseInt(input.highLatencyMs, 10);
    const v = Number.isNaN(raw) ? 250 : Math.min(5000, Math.max(0, raw));
    await upsertSetting(db, "app_high_latency_ms", String(v));
  }
  if (typeof input.companyName === "string") {
    await upsertSetting(db, "app_company_name", input.companyName.trim().slice(0, 120) || DEFAULTS.companyName);
  }
  if (typeof input.companyLogoBase64 === "string") {
    const validatedLogo = validateLogoBase64(input.companyLogoBase64);
    await upsertSetting(db, "app_company_logo_base64", validatedLogo);
  }
  if (input.voipEnabled != null) {
    await upsertSetting(db, "app_voip_enabled", input.voipEnabled ? "true" : "false");
  }
  if (typeof input.voipHost === "string") {
    const cleanHost = input.voipHost.trim().replace(/^https?:\/\//i, "").replace(/\/.*$/, "").slice(0, 100);
    await upsertSetting(db, "app_voip_host", cleanHost);
  }
  if (input.voipPort != null) {
    const p = parseInt(input.voipPort, 10);
    const validPort = Number.isInteger(p) && p >= 1 && p <= 65535 ? p : 5060;
    await upsertSetting(db, "app_voip_port", String(validPort));
  }
  if (input.voipSuppressSip != null) {
    await upsertSetting(db, "app_voip_suppress_sip", input.voipSuppressSip ? "true" : "false");
  }
  if (input.voipFailureThreshold != null) {
    const v = Math.min(10, Math.max(1, parseInt(input.voipFailureThreshold, 10) || DEFAULTS.voipFailureThreshold));
    await upsertSetting(db, "app_voip_failure_threshold", String(v));
  }
  if (input.deviceFailureThreshold != null) {
    const v = Math.min(10, Math.max(1, parseInt(input.deviceFailureThreshold, 10) || DEFAULTS.deviceFailureThreshold));
    await upsertSetting(db, "app_device_failure_threshold", String(v));
  }
  return getAppSettings(db);
}

module.exports = { getAppSettings, saveAppSettings, DEFAULTS };
