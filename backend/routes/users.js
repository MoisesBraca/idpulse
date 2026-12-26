const express = require("express");
const bcrypt = require("bcryptjs");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const { getLimits } = require("../services/license");
const { closeUserWebSockets } = require("../services/security");

const router = express.Router();
const ALLOWED_ROLES = new Set(["admin", "operator", "viewer"]);
const DEFAULT_ADMIN_PASSWORD = "admin123";

router.get("/", authRequired("admin"), async (req, res) => {
  try {
    const result = await db.query(
      "SELECT id, name, username, role, active, created_at FROM users ORDER BY created_at"
    );
    res.json(result.rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao listar usuários" });
  }
});

router.post("/", authRequired("admin"), async (req, res) => {
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  const username = typeof req.body.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const role = ALLOWED_ROLES.has(req.body.role) ? req.body.role : "viewer";

  if (!name || !username || !password) {
    return res.status(400).json({ error: "Nome, login e senha são obrigatórios" });
  }
  if (password.length < 8) {
    return res.status(400).json({ error: "A senha deve ter pelo menos 8 caracteres" });
  }

  try {
    const { maxUsers } = getLimits();
    if (maxUsers > 0) {
      const cntRes = await db.query("SELECT COUNT(*) AS cnt FROM users WHERE active = TRUE");
      const current = Number(cntRes.rows[0]?.cnt || 0);
      if (current >= maxUsers) {
        return res.status(403).json({
          error: `Limite da licença atingido: máximo de ${maxUsers} funcionário${maxUsers !== 1 ? "s" : ""} ativo${maxUsers !== 1 ? "s" : ""}.`,
          code: "LIMIT_REACHED",
        });
      }
    }
    const hash = await bcrypt.hash(password, 10);
    const mustChange = password === DEFAULT_ADMIN_PASSWORD;
    const result = await db.query(
      "INSERT INTO users (name, username, password, role, must_change_password) VALUES ($1, $2, $3, $4, $5) RETURNING id, name, username, role, active, created_at",
      [name.slice(0, 100), username.slice(0, 50), hash, role, mustChange]
    );
    await logAudit(req, "CRIAR_USUARIO", username, `Perfil: ${role}`);
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Este login já está em uso" });
    }
    console.error(err);
    res.status(500).json({ error: "Erro ao criar usuário" });
  }
});

router.put("/:id", authRequired("admin"), async (req, res) => {
  const { id } = req.params;
  const targetId = parseInt(id, 10);
  const name = typeof req.body.name === "string" ? req.body.name.trim() : "";
  const username = typeof req.body.username === "string" ? req.body.username.trim() : "";
  const password = typeof req.body.password === "string" ? req.body.password : "";
  const role = ALLOWED_ROLES.has(req.body.role) ? req.body.role : "viewer";
  const active = Boolean(req.body.active);

  if (!name || !username) {
    return res.status(400).json({ error: "Nome e login são obrigatórios" });
  }
  if (password && password.length < 8) {
    return res.status(400).json({ error: "A senha deve ter pelo menos 8 caracteres" });
  }
  if (targetId === req.user.id && (!active || role !== "admin")) {
    return res.status(400).json({ error: "Você não pode desativar ou rebaixar sua própria conta" });
  }

  try {
    const prevRes = await db.query("SELECT role, active FROM users WHERE id = $1", [targetId]);
    if (prevRes.rows.length === 0) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }
    const prev = prevRes.rows[0];
    const shouldRevoke = Boolean(password) || !active || role !== prev.role;

    if (password) {
      const hash = await bcrypt.hash(password, 10);
      const mustChange = password === DEFAULT_ADMIN_PASSWORD;
      await db.query(
        `UPDATE users
         SET name=$1, username=$2, password=$3, role=$4, active=$5, must_change_password=$6,
             token_version = COALESCE(token_version, 0) + 1
         WHERE id=$7`,
        [name.slice(0, 100), username.slice(0, 50), hash, role, active, mustChange, targetId]
      );
    } else if (shouldRevoke) {
      await db.query(
        `UPDATE users
         SET name=$1, username=$2, role=$3, active=$4,
             token_version = COALESCE(token_version, 0) + 1
         WHERE id=$5`,
        [name.slice(0, 100), username.slice(0, 50), role, active, targetId]
      );
    } else {
      await db.query(
        "UPDATE users SET name=$1, username=$2, role=$3, active=$4 WHERE id=$5",
        [name.slice(0, 100), username.slice(0, 50), role, active, targetId]
      );
    }

    if (shouldRevoke) {
      closeUserWebSockets(targetId);
    }

    const result = await db.query(
      "SELECT id, name, username, role, active, created_at FROM users WHERE id=$1",
      [targetId]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }
    await logAudit(req, "EDITAR_USUARIO", username, `Perfil: ${role} • Ativo: ${active ? "Sim" : "Não"}`);
    res.json({ success: true, user: result.rows[0] });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({ error: "Este login já está em uso" });
    }
    console.error(err);
    res.status(500).json({ error: "Erro ao atualizar usuário" });
  }
});

router.delete("/:id", authRequired("admin"), async (req, res) => {
  const { id } = req.params;
  if (parseInt(id, 10) === req.user.id) {
    return res.status(400).json({ error: "Você não pode excluir sua própria conta" });
  }
  try {
    const existing = await db.query("SELECT username FROM users WHERE id=$1", [id]);
    await db.query("DELETE FROM users WHERE id=$1", [id]);
    closeUserWebSockets(parseInt(id, 10));
    await logAudit(req, "EXCLUIR_USUARIO", existing.rows[0]?.username || `#${id}`);
    res.json({ success: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Erro ao excluir usuário" });
  }
});

module.exports = router;
