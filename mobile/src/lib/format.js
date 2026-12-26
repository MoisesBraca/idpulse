export function formatDuration(totalSeconds) {
  const sec = Math.max(0, Math.floor(Number(totalSeconds) || 0));
  if (sec < 60) return `${sec}s`;
  const min = Math.floor(sec / 60);
  const remSec = sec % 60;
  if (min < 60) return remSec > 0 ? `${min}m ${remSec}s` : `${min}m`;
  const hr = Math.floor(min / 60);
  const remMin = min % 60;
  if (hr < 24) return remMin > 0 ? `${hr}h ${remMin}m` : `${hr}h`;
  const days = Math.floor(hr / 24);
  const remHr = hr % 24;
  return remHr > 0 ? `${days}d ${remHr}h` : `${days}d`;
}

export function formatOfflineSince(isoDate) {
  if (!isoDate) return "";
  const ts = new Date(isoDate).getTime();
  if (Number.isNaN(ts)) return "";
  const sec = Math.max(0, Math.floor((Date.now() - ts) / 1000));
  return formatDuration(sec);
}

export function formatDateTimeBr(isoDate) {
  if (!isoDate) return "—";
  const dt = new Date(isoDate);
  if (Number.isNaN(dt.getTime())) return "—";
  return dt.toLocaleString("pt-BR", {
    day: "2-digit",
    month: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
  });
}

export function classifyOutageReason(device, condoHasVpnDown) {
  if (device.type === "vpn" && device.status === "offline") {
    return "VPN / Internet";
  }
  if (device.status === "offline" && condoHasVpnDown) {
    return "VPN do Condomínio";
  }
  if (device.type === "voip" && device.status === "offline") {
    return "Servidor VoIP";
  }
  if (device.status === "offline") {
    return "Equipamento Offline";
  }
  if (device.type === "facial" && device.sip_enabled && device.sip_registered === false) {
    return "Falha VoIP / SIP";
  }
  return "Instável";
}

export function isDeviceFailing(device) {
  if (!device) return false;
  if (device.status === "offline") return true;
  if (device.type === "facial" && device.sip_enabled && device.sip_registered === false) return true;
  return false;
}

export function deviceTypeLabel(type) {
  const map = {
    facial: "Facial",
    centralizadora: "Controladora",
    vpn: "VPN / Link",
    nvr: "NVR / DVR",
    voip: "Servidor VoIP",
  };
  return map[type] || type || "Dispositivo";
}
