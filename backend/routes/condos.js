const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const { getLimits } = require("../services/license");
const { voipEngine } = require("../services/voipEngine");

const router = express.Router();
const TIME_REGEX = /^([01]\d|2[0-3]):([0-5]\d)$/;

function sanitizeVoipContacts(raw) {
  let list = [];
  if (Array.isArray(raw)) {
    list = raw;
  } else if (typeof raw === "string" && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (Array.isArray(parsed)) list = parsed;
    } catch {
      list = [];
    }
  }
  const cleaned = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const role = String(item.role || "").trim().slice(0, 40);
    const name = String(item.name || "").trim().slice(0, 60);
    const ext = String(item.ext || "").trim().slice(0, 30);
    if (!role && !name && !ext) continue;
    cleaned.push({ role, name, ext });
    if (cleaned.length >= 12) break;
  }
  return JSON.stringify(cleaned);
}

function parseCondoBody(body) {
  const name = typeof body.name === "string" ? body.name.trim() : "";
  const city = typeof body.city === "string" ? body.city.trim() : "";
  const partner = typeof body.partner === "string" ? body.partner.trim() : "";
  const notes = typeof body.notes === "string" ? body.notes.trim() : "";
  const hybrid_enabled = Boolean(body.hybrid_enabled);
  const remote_start = typeof body.remote_start === "string" && TIME_REGEX.test(body.remote_start.trim())
    ? body.remote_start.trim()
    : "19:00";
  const remote_end = typeof body.remote_end === "string" && TIME_REGEX.test(body.remote_end.trim())
    ? body.remote_end.trim()
    : "07:00";
  const remote_weekends_24h = Boolean(body.remote_weekends_24h);
  const voip_instructions = typeof body.voip_instructions === "string"
    ? body.voip_instructions.trim().slice(0, 2000)
    : "";
  const voip_contacts_json = sanitizeVoipContacts(body.voip_contacts_json ?? body.voip_contacts);

  if (!name || name.length > 100) {
    return { error: "Nome do condomínio é obrigatório (máx. 100 caracteres)" };
  }

  return {
    data: {
      name,
      city: city.slice(0, 100),
      partner: partner.slice(0, 100),
      notes: notes.slice(0, 500),
      hybrid_enabled,
      remote_start,
      remote_end,
      remote_weekends_24h,
      voip_instructions,
      voip_contacts_json,
    },
  };
}

router.get("/", authRequired("viewer"), async (_req, res) => {
  try {
    const result = await db.query(
      "SELECT id, name, city, partner FROM condos ORDER BY name ASC"
    );
    res.json({ condos: result.rows || [] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao listar condomínios" });
  }
});

router.post("/", authRequired("admin"), async (req, res) => {
  const parsed = parseCondoBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const {
    name, city, partner, notes, hybrid_enabled, remote_start, remote_end, remote_weekends_24h,
    voip_instructions, voip_contacts_json,
  } = parsed.data;

  try {
    const { maxCondos } = getLimits();
    if (maxCondos > 0) {
      const cntRes = await db.query("SELECT COUNT(*) AS cnt FROM condos");
      const current = Number(cntRes.rows[0]?.cnt || 0);
      if (current >= maxCondos) {
        return res.status(403).json({
          error: `Limite da licença atingido: máximo de ${maxCondos} condomínio${maxCondos !== 1 ? "s" : ""}.`,
          code: "LIMIT_REACHED",
        });
      }
    }
    const result = await db.query(
      `INSERT INTO condos (name, city, partner, notes, hybrid_enabled, remote_start, remote_end, remote_weekends_24h, voip_instructions, voip_contacts_json)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING *`,
      [name, city, partner, notes, hybrid_enabled, remote_start, remote_end, remote_weekends_24h, voip_instructions, voip_contacts_json]
    );
    voipEngine.invalidateDeviceCache();
    await logAudit(req, "CRIAR_CONDOMINIO", name, partner || city);
    res.json({ success: true, condo: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao criar condomínio" });
  }
});

router.put("/:id", authRequired("admin"), async (req, res) => {
  const parsed = parseCondoBody(req.body);
  if (parsed.error) return res.status(400).json({ error: parsed.error });
  const {
    name, city, partner, notes, hybrid_enabled, remote_start, remote_end, remote_weekends_24h,
    voip_instructions, voip_contacts_json,
  } = parsed.data;

  try {
    const result = await db.query(
      `UPDATE condos
       SET name=$1, city=$2, partner=$3, notes=$4, hybrid_enabled=$5, remote_start=$6, remote_end=$7, remote_weekends_24h=$8, voip_instructions=$9, voip_contacts_json=$10
       WHERE id=$11 RETURNING *`,
      [name, city, partner, notes, hybrid_enabled, remote_start, remote_end, remote_weekends_24h, voip_instructions, voip_contacts_json, req.params.id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Condomínio não encontrado" });
    }
    voipEngine.invalidateDeviceCache();
    await logAudit(req, "EDITAR_CONDOMINIO", name, hybrid_enabled ? `Híbrido ${remote_start}-${remote_end}` : city);
    res.json({ success: true, condo: result.rows[0] });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao atualizar condomínio" });
  }
});

router.delete("/:id", authRequired("admin"), async (req, res) => {
  try {
    const existing = await db.query("SELECT name FROM condos WHERE id=$1", [req.params.id]);
    await db.query("DELETE FROM condos WHERE id=$1", [req.params.id]);
    await logAudit(req, "EXCLUIR_CONDOMINIO", existing.rows[0]?.name || `#${req.params.id}`);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao excluir condomínio" });
  }
});

module.exports = router;
