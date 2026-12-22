const jwt = require("jsonwebtoken");
const db = require("../db");

const ROLE_LEVEL = { viewer: 1, operator: 2, admin: 3 };

/**
 * @param {"viewer"|"operator"|"admin"} minRole
 * @param {{ allowPasswordChange?: boolean }} [options]
 *   allowPasswordChange: permite o acesso mesmo quando o usuário precisa trocar a senha
 *   (usado apenas nas rotas /api/me e /api/me/password).
 */
function authRequired(minRole, options = {}) {
  return async (req, res, next) => {
    const header = req.headers.authorization;
    if (!header) return res.status(401).json({ error: "Token necessário" });

    const token = header.split(" ")[1];
    if (!token) return res.status(401).json({ error: "Token inválido" });

    try {
      const decoded = jwt.verify(token, process.env.JWT_SECRET);

      const userRes = await db.query(
        "SELECT id, username, name, role, active, must_change_password, token_version FROM users WHERE id = $1",
        [decoded.id]
      );
      if (userRes.rows.length === 0 || !userRes.rows[0].active) {
        return res.status(401).json({ error: "Usuário desativado ou inexistente" });
      }

      const currentUser = userRes.rows[0];
      // Invalida tokens antigos após logout/troca de senha do usuário.
      const currentVersion = Number(currentUser.token_version) || 0;
      const tokenVersion = decoded.tv == null ? 0 : Number(decoded.tv);
      if (tokenVersion !== currentVersion) {
        return res.status(401).json({ error: "Sessão expirada. Faça login novamente." });
      }

      req.user = currentUser;

      if (currentUser.must_change_password && !options.allowPasswordChange) {
        return res.status(403).json({
          error: "É necessário definir uma nova senha antes de continuar",
          code: "PASSWORD_CHANGE_REQUIRED",
        });
      }

      const requiredLevel = ROLE_LEVEL[minRole] || 1;
      const userLevel = ROLE_LEVEL[currentUser.role] || 1;
      if (userLevel < requiredLevel) {
        return res.status(403).json({
          error: minRole === "admin"
            ? "Acesso restrito a administradores"
            : "Acesso restrito a operadores ou administradores",
        });
      }
      next();
    } catch {
      return res.status(401).json({ error: "Token expirado ou inválido" });
    }
  };
}

module.exports = { authRequired };
