const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");

const router = express.Router();

router.get("/", authRequired("admin"), async (req, res) => {
  try {
    const limit = Math.min(parseInt(req.query.limit, 10) || 200, 500);
    const result = await db.query(
      "SELECT * FROM audit_logs ORDER BY created_at DESC LIMIT $1",
      [limit]
    );
    res.json({ logs: result.rows });
  } catch (err) {
    console.error("GET /api/audit erro:", err.message);
    res.status(500).json({ error: "Erro ao carregar auditoria" });
  }
});

module.exports = router;
