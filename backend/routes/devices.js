const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { featureRequired } = require("../services/license");
const { checkDevice, testDeviceSip, loginDevice, clearDeviceSession, resetDeviceFailureCounters, rebootDevice, openDeviceDoor } = require("../services/monitor");
const { logAudit } = require("../services/audit");
const { encryptSecret } = require("../services/secrets");

const router = express.Router();

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME_REGEX = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;

function sanitizeDevice(device) {
  if (!device) return device;
  const { senha, ...safe } = device;
  return safe;
}

const ALLOWED_TYPES = new Set(["facial", "centralizadora", "vpn", "nvr", "voip"]);

function validateDeviceInput(body, isCreate) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const ip = typeof body.ip === "string" ? body.ip.trim() : "";
  const type = ALLOWED_TYPES.has(body.type) ? body.type : "facial";
  const isVpn = type === "vpn";
  const isNvr = type === "nvr";
  const isVoip = type === "voip";
  const noHttpAuth = isVpn || isNvr || isVoip;

  const rawPort = body.port != null ? String(body.port).trim() : "";
  const portStr = isVpn
    ? "0"
    : isNvr
      ? (rawPort === "" ? "0" : rawPort)
      : isVoip
        ? (rawPort !== "" ? rawPort : "5060")
        : (rawPort !== "" ? rawPort : "80");
  const portNum = Number(portStr);
  const login = noHttpAuth
    ? ""
    : (typeof body.login === "string" && body.login.trim() ? body.login.trim() : "admin");
  const senha = noHttpAuth ? "" : (typeof body.senha === "string" ? body.senha : "");
  const sip_enabled = type === "facial" ? Boolean(body.sip_enabled) : false;
  const sip_ramal = type === "facial" && typeof body.sip_ramal === "string" && body.sip_ramal.trim()
    ? body.sip_ramal.trim()
    : null;
  const rtsp_url = type === "facial" && typeof body.rtsp_url === "string"
    ? body.rtsp_url.trim().slice(0, 255)
    : "";
  const rtsp_popup_enabled = type === "facial" ? Boolean(body.rtsp_popup_enabled) : false;
  const hide_open_door = (type === "facial" || type === "centralizadora") ? Boolean(body.hide_open_door) : false;
  const suppress_condo_alerts = (isVpn || isVoip) ? body.suppress_condo_alerts !== false : false;

  if (!name || name.length > 100) {
    return { error: "Nome do dispositivo é obrigatório (máx. 100 caracteres)" };
  }
  if (!ip || ip.length > 50 || (!IPV4_REGEX.test(ip) && !HOSTNAME_REGEX.test(ip))) {
    return { error: "Endereço IP ou hostname inválido" };
  }
  if (!isVpn && !(isNvr && portNum === 0) && (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535)) {
    return { error: "Porta inválida (deve estar entre 1 e 65535)" };
  }
  if (sip_ramal && sip_ramal.length > 20) {
    return { error: "Ramal SIP deve ter no máximo 20 caracteres" };
  }
  if (isCreate && !body.condo_id) {
    return { error: "Condomínio é obrigatório" };
  }

  return {
    data: {
      condo_id: body.condo_id,
      name,
      type,
      ip,
      port: String(portNum),
      login: login.slice(0, 50),
      senha,
      sip_enabled,
      sip_ramal,
      rtsp_url,
      rtsp_popup_enabled,
      hide_open_door,
      suppress_condo_alerts,
    },
  };
}

router.post("/", authRequired("admin"), async (req, res) => {
  const parsed = validateDeviceInput(req.body, true);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const { condo_id, name, type, ip, port, login, senha, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts } = parsed.data;
  try {
    const result = await db.query(
      `INSERT INTO devices (condo_id, name, type, ip, port, login, senha, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13) RETURNING *`,
      [condo_id, name, type, ip, port, login, (type === "vpn" || type === "nvr" || type === "voip") ? "" : encryptSecret(senha || "admin"), sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts]
    );
    await logAudit(req, "CRIAR_DISPOSITIVO", name, `${type.toUpperCase()} • ${ip}`);
    res.json({ success: true, device: sanitizeDevice(result.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao criar dispositivo" });
  }
});

router.put("/:id", authRequired("admin"), async (req, res) => {
  const parsed = validateDeviceInput(req.body, false);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const { name, type, ip, port, login, senha, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts } = parsed.data;
  try {
    let result;
    if (senha) {
      result = await db.query(
        `UPDATE devices SET name=$1, type=$2, ip=$3, port=$4, login=$5, senha=$6, sip_enabled=$7, sip_ramal=$8, rtsp_url=$9, rtsp_popup_enabled=$10, hide_open_door=$11, suppress_condo_alerts=$12
         WHERE id=$13 RETURNING *`,
        [name, type, ip, port, login, encryptSecret(senha), sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts, req.params.id]
      );
    } else {
      result = await db.query(
        `UPDATE devices SET name=$1, type=$2, ip=$3, port=$4, login=$5, sip_enabled=$6, sip_ramal=$7, rtsp_url=$8, rtsp_popup_enabled=$9, hide_open_door=$10, suppress_condo_alerts=$11
         WHERE id=$12 RETURNING *`,
        [name, type, ip, port, login, sip_enabled, sip_ramal, rtsp_url, rtsp_popup_enabled, hide_open_door, suppress_condo_alerts, req.params.id]
      );
    }

    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }

    clearDeviceSession(req.params.id);
    resetDeviceFailureCounters(req.params.id);
    await logAudit(req, "EDITAR_DISPOSITIVO", name, `${type.toUpperCase()} • ${ip}`);
    res.json({ success: true, device: sanitizeDevice(result.rows[0]) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao atualizar dispositivo" });
  }
});

router.delete("/:id", authRequired("admin"), async (req, res) => {
  try {
    const existing = await db.query("SELECT name, ip FROM devices WHERE id=$1", [req.params.id]);
    await db.query("DELETE FROM devices WHERE id=$1", [req.params.id]);
    clearDeviceSession(req.params.id);
    resetDeviceFailureCounters(req.params.id);
    await logAudit(req, "EXCLUIR_DISPOSITIVO", existing.rows[0]?.name || `#${req.params.id}`, existing.rows[0]?.ip || "");
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao excluir dispositivo" });
  }
});

router.post("/:id/sip-diag", authRequired("admin"), async (req, res) => {
  const { id } = req.params;
  try {
    const deviceRes = await db.query("SELECT * FROM devices WHERE id = $1", [id]);
    if (deviceRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }
    const d = deviceRes.rows[0];

    const loginResult = await loginDevice(d);
    if (!loginResult.success) {
      return res.json({ success: false, step: "login", error: loginResult.error });
    }

    const sipResult = await testDeviceSip(d, loginResult.session);
    return res.json({
      success: true,
      session: Boolean(loginResult.session),
      sipStatus: sipResult.sipStatus,
      registered: sipResult.registered,
      inCall: sipResult.inCall,
      error: sipResult.sipError || null,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao testar SIP" });
  }
});

router.post("/:id/refresh", authRequired("viewer"), async (req, res) => {
  const { id } = req.params;
  try {
    const deviceRes = await db.query("SELECT * FROM devices WHERE id = $1", [id]);
    if (deviceRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }
    const device = await checkDevice(db, deviceRes.rows[0], { manual: true });
    res.json({ success: true, device: sanitizeDevice(device) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao testar dispositivo" });
  }
});

router.post("/:id/reboot", authRequired("admin"), async (req, res) => {
  const { id } = req.params;
  try {
    const deviceRes = await db.query("SELECT * FROM devices WHERE id = $1", [id]);
    if (deviceRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }
    const d = deviceRes.rows[0];
    if (d.type === "vpn") {
      return res.status(400).json({ error: "Reinicialização remota não disponível para VPN." });
    }
    const result = await rebootDevice(d);
    if (!result.success) {
      return res.status(502).json({ error: result.error || "Não foi possível reiniciar o equipamento" });
    }
    await logAudit(req, "REINICIAR_DISPOSITIVO", d.name, `${d.ip}:${d.port}`);
    res.json({ success: true, message: `Comando de reinicialização enviado para ${d.name}` });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao reiniciar dispositivo" });
  }
});

router.post("/:id/open-door", authRequired("operator"), featureRequired("rtsp_popup"), async (req, res) => {
  const { id } = req.params;
  const reason = typeof req.body?.reason === "string" ? req.body.reason.trim().slice(0, 120) : "";
  try {
    const deviceRes = await db.query(
      `SELECT d.*, c.name AS condo_name
       FROM devices d LEFT JOIN condos c ON c.id = d.condo_id
       WHERE d.id = $1`,
      [id]
    );
    if (deviceRes.rows.length === 0) {
      return res.status(404).json({ error: "Dispositivo não encontrado" });
    }
    const d = deviceRes.rows[0];
    if (d.type !== "facial" && d.type !== "centralizadora") {
      return res.status(400).json({ error: "Abertura de porta disponível apenas para faciais e controladoras." });
    }
    if (d.hide_open_door) {
      return res.status(400).json({ error: "Abertura de porta desabilitada para este equipamento." });
    }
    const doorNum = Math.min(8, Math.max(1, Number(req.body?.door) || 1));
    const rawSecBoxId = req.body?.secBoxId != null ? String(req.body.secBoxId).trim() : "";
    const secBoxId = /^[1-9]\d*$/.test(rawSecBoxId) ? rawSecBoxId : "";
    const result = await openDeviceDoor(d, doorNum, { secBoxId });
    if (!result.success) {
      return res.status(502).json({ error: result.error || "Não foi possível acionar a porta" });
    }
    const viaLabel = result.targetName || (result.method === "sec_box" ? `SecBox #${result.targetId}` : `Relé ${doorNum}`);
    const targetLabel = d.condo_name ? `${d.condo_name} — ${d.name}` : d.name;
    const auditDetail = `${reason || "Acionamento remoto"} (${viaLabel} • ${d.ip}:${d.port})`;
    await logAudit(req, "ABRIR_PORTA", targetLabel, auditDetail);
    res.json({
      success: true,
      method: result.method,
      targetId: result.targetId,
      targetName: viaLabel,
      message: `Porta acionada em ${d.name} (${viaLabel})`,
    });
  } catch (err) {
    console.error("POST /api/devices/:id/open-door erro:", err.message);
    res.status(500).json({ error: "Erro ao acionar porta" });
  }
});

module.exports = router;
