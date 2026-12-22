const db = require("../db");

async function logAudit(req, action, target = "", details = "") {
  try {
    const userId = req?.user?.id || null;
    const username = req?.user?.username || "sistema";
    await db.query(
      `INSERT INTO audit_logs (user_id, username, action, target, details)
       VALUES ($1, $2, $3, $4, $5)`,
      [
        userId,
        String(username).slice(0, 50),
        String(action).slice(0, 50),
        String(target || "").slice(0, 150),
        String(details || "").slice(0, 255),
      ]
    );
  } catch (err) {
    console.warn("[Audit] Falha ao registrar auditoria:", err.message);
  }
}

module.exports = { logAudit };
