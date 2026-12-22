const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");

const router = express.Router();

function sanitizeWhatsapp(raw) {
  const digits = String(raw || "").replace(/[^\d]/g, "");
  if (!digits) return "";
  // Se digitou DDD + número (10 ou 11 dígitos), adiciona código do Brasil (55)
  if (digits.length === 10 || digits.length === 11) {
    return `55${digits}`;
  }
  return digits.slice(0, 20);
}

router.get("/", authRequired("viewer"), async (_req, res) => {
  try {
    const result = await db.query("SELECT * FROM partners ORDER BY name");
    res.json({ partners: result.rows });
  } catch (err) {
    console.error("GET /api/partners erro:", err.message);
    res.status(500).json({ error: "Erro ao listar parceiros" });
  }
});

router.post("/", authRequired("admin"), async (req, res) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim().replace(/\s+/g, " ") : "";
  const whatsapp = sanitizeWhatsapp(req.body.whatsapp);
  const notes = typeof req.body.notes === "string" ? req.body.notes.trim().slice(0, 300) : "";

  if (!name || name.length > 100) {
    return res.status(400).json({ error: "Nome do parceiro é obrigatório (máx. 100 caracteres)" });
  }

  try {
    const existing = await db.query("SELECT id FROM partners WHERE LOWER(name) = LOWER($1)", [name]);
    if (existing.rows.length > 0) {
      return res.status(409).json({ error: "Já existe um parceiro cadastrado com este nome" });
    }
    const result = await db.query(
      "INSERT INTO partners (name, whatsapp, notes) VALUES ($1, $2, $3) RETURNING *",
      [name, whatsapp, notes]
    );
    await logAudit(req, "CRIAR_PARCEIRO", name, whatsapp ? `WhatsApp ${whatsapp}` : "");
    res.json({ success: true, partner: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Já existe um parceiro cadastrado com este nome" });
    }
    console.error("POST /api/partners erro:", err.message);
    res.status(500).json({ error: "Erro ao criar parceiro" });
  }
});

router.put("/:id", authRequired("admin"), async (req, res) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim().replace(/\s+/g, " ") : "";
  const whatsapp = sanitizeWhatsapp(req.body.whatsapp);
  const notes = typeof req.body.notes === "string" ? req.body.notes.trim().slice(0, 300) : "";

  if (!name || name.length > 100) {
    return res.status(400).json({ error: "Nome do parceiro é obrigatório (máx. 100 caracteres)" });
  }

  try {
    const prevRes = await db.query("SELECT name FROM partners WHERE id = $1", [req.params.id]);
    if (prevRes.rows.length === 0) {
      return res.status(404).json({ error: "Parceiro não encontrado" });
    }
    const oldName = prevRes.rows[0].name;

    const result = await db.query(
      "UPDATE partners SET name=$1, whatsapp=$2, notes=$3 WHERE id=$4 RETURNING *",
      [name, whatsapp, notes, req.params.id]
    );

    // Se renomeou o parceiro, atualiza os condomínios que usavam o nome antigo
    if (oldName && oldName !== name) {
      await db.query("UPDATE condos SET partner = $1 WHERE LOWER(TRIM(partner)) = LOWER(TRIM($2))", [name, oldName]);
    }

    await logAudit(req, "EDITAR_PARCEIRO", name, whatsapp ? `WhatsApp ${whatsapp}` : "");
    res.json({ success: true, partner: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Já existe um parceiro com este nome" });
    }
    console.error("PUT /api/partners erro:", err.message);
    res.status(500).json({ error: "Erro ao atualizar parceiro" });
  }
});

router.delete("/:id", authRequired("admin"), async (req, res) => {
  try {
    const existing = await db.query("SELECT name FROM partners WHERE id = $1", [req.params.id]);
    await db.query("DELETE FROM partners WHERE id = $1", [req.params.id]);
    await logAudit(req, "EXCLUIR_PARCEIRO", existing.rows[0]?.name || `#${req.params.id}`);
    res.json({ success: true });
  } catch (err) {
    console.error("DELETE /api/partners erro:", err.message);
    res.status(500).json({ error: "Erro ao excluir parceiro" });
  }
});

module.exports = router;
