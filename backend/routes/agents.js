const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { testDevicePing } = require("../services/monitor");
const { logAudit } = require("../services/audit");

const router = express.Router();

const IPV4_REGEX = /^(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)(\.(25[0-5]|2[0-4]\d|1\d\d|[1-9]?\d)){3}$/;
const HOSTNAME_REGEX = /^[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?(\.[a-zA-Z0-9]([a-zA-Z0-9-]{0,61}[a-zA-Z0-9])?)*$/;
const ALLOWED_STATES = new Set(["available", "pause", "offline"]);

function validateAgent(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const operator_name = typeof body.operator_name === "string" ? body.operator_name.trim() : "";
  const ramal = typeof body.ramal === "string" ? body.ramal.trim() : "";
  const ip = typeof body.ip === "string" ? body.ip.trim() : "";
  const portStr = body.port != null && String(body.port).trim() !== "" ? String(body.port).trim() : "80";
  const portNum = Number(portStr);
  const agent_state = ALLOWED_STATES.has(body.agent_state) ? body.agent_state : "available";

  if (!name || name.length > 100) {
    return { error: "Nome da mesa/agente é obrigatório (máx. 100 caracteres)" };
  }
  if (!ip || ip.length > 50 || (!IPV4_REGEX.test(ip) && !HOSTNAME_REGEX.test(ip))) {
    return { error: "Endereço IP do TIP 125i inválido" };
  }
  if (!Number.isInteger(portNum) || portNum < 1 || portNum > 65535) {
    return { error: "Porta inválida (1 a 65535)" };
  }

  return {
    data: {
      name,
      operator_name: operator_name.slice(0, 100),
      ramal: ramal.slice(0, 20),
      ip,
      port: String(portNum),
      agent_state,
    },
  };
}

async function checkAgentPhone(agent) {
  const res = await testDevicePing({ ip: agent.ip });
  const status = res.online ? "online" : "offline";
  const upd = await db.query(
    "UPDATE agents SET phone_status = $1, latency = $2, last_checked = NOW() WHERE id = $3 RETURNING *",
    [status, res.latency, agent.id]
  );
  return upd.rows[0];
}

router.get("/", authRequired("viewer"), async (_req, res) => {
  try {
    const result = await db.query("SELECT * FROM agents ORDER BY created_at");
    res.json({ agents: result.rows });
  } catch (err) {
    console.error("GET /api/agents erro:", err.message);
    res.status(500).json({ error: "Erro ao listar agentes" });
  }
});

router.post("/", authRequired("admin"), async (req, res) => {
  const parsed = validateAgent(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const { name, operator_name, ramal, ip, port, agent_state } = parsed.data;
  try {
    const result = await db.query(
      `INSERT INTO agents (name, operator_name, ramal, ip, port, agent_state)
       VALUES ($1,$2,$3,$4,$5,$6) RETURNING *`,
      [name, operator_name, ramal, ip, port, agent_state]
    );
    const created = await checkAgentPhone(result.rows[0]);
    await logAudit(req, "CRIAR_AGENTE", name, `TIP 125i • ${ip}${ramal ? ` • Ramal ${ramal}` : ""}`);
    res.json({ success: true, agent: created });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao cadastrar agente" });
  }
});

router.put("/:id", authRequired("admin"), async (req, res) => {
  const parsed = validateAgent(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });

  const { name, operator_name, ramal, ip, port, agent_state } = parsed.data;
  try {
    const result = await db.query(
      `UPDATE agents SET name=$1, operator_name=$2, ramal=$3, ip=$4, port=$5, agent_state=$6
       WHERE id=$7 RETURNING *`,
      [name, operator_name, ramal, ip, port, agent_state, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Agente não encontrado" });
    }
    const updated = await checkAgentPhone(result.rows[0]);
    await logAudit(req, "EDITAR_AGENTE", name, `TIP 125i • ${ip}`);
    res.json({ success: true, agent: updated });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao atualizar agente" });
  }
});

router.patch("/:id/state", authRequired("viewer"), async (req, res) => {
  const state = ALLOWED_STATES.has(req.body?.agent_state) ? req.body.agent_state : null;
  if (!state) {
    return res.status(400).json({ error: "Estado inválido (available, pause ou offline)" });
  }
  try {
    const result = await db.query(
      "UPDATE agents SET agent_state=$1 WHERE id=$2 RETURNING *",
      [state, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Agente não encontrado" });
    }
    res.json({ success: true, agent: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao alterar status da mesa" });
  }
});

router.post("/:id/refresh", authRequired("viewer"), async (req, res) => {
  try {
    const found = await db.query("SELECT * FROM agents WHERE id=$1", [req.params.id]);
    if (found.rows.length === 0) {
      return res.status(404).json({ error: "Agente não encontrado" });
    }
    const updated = await checkAgentPhone(found.rows[0]);
    res.json({ success: true, agent: updated });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao testar TIP 125i" });
  }
});

router.delete("/:id", authRequired("admin"), async (req, res) => {
  try {
    const existing = await db.query("SELECT name, ip FROM agents WHERE id=$1", [req.params.id]);
    await db.query("DELETE FROM agents WHERE id=$1", [req.params.id]);
    await logAudit(req, "EXCLUIR_AGENTE", existing.rows[0]?.name || `#${req.params.id}`, existing.rows[0]?.ip || "");
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao excluir agente" });
  }
});

module.exports = router;
