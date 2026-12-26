const jwt = require("jsonwebtoken");
const db = require("../db");
const { logSecurityEvent } = require("../services/security");

const ROLE_LEVEL = { viewer: 1, operator: 2, admin: 3 };

/**
 * Valida token JWT + estado atual do usuário no banco (ativo, token_version,
 * must_change_password e nível mínimo de perfil).
 * Reutilizado por rotas HTTP e handshakes WebSocket (/ws/voip e /api/rtsp/ws/:id).
 */
async function verifyJwtUser(token, minRole = "viewer", options = {}) {
  if (!token || typeof token !== "string") {
    return { ok: false, status: 401, error: "Token inválido" };
  }

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);

    const userRes = await db.query(
      "SELECT id, username, name, role, active, must_change_password, token_version FROM users WHERE id = $1",
      [decoded.id]
    );
    if (!userRes?.rows?.length || !userRes.rows[0].active) {
      return { ok: false, status: 401, error: "Usuário desativado ou inexistente" };
    }

    const currentUser = userRes.rows[0];
    // Invalida tokens antigos após logout, troca de senha, desativação ou mudança de perfil.
    const currentVersion = Number(currentUser.token_version) || 0;
    const tokenVersion = decoded.tv == null ? 0 : Number(decoded.tv);
    if (tokenVersion !== currentVersion) {
      return { ok: false, status: 401, error: "Sessão expirada. Faça login novamente." };
    }

    if (currentUser.must_change_password && !options.allowPasswordChange) {
      return {
        ok: false,
        status: 403,
        error: "É necessário definir uma nova senha antes de continuar",
        code: "PASSWORD_CHANGE_REQUIRED",
        user: currentUser,
      };
    }

    const requiredLevel = ROLE_LEVEL[minRole] || 1;
    const userLevel = ROLE_LEVEL[currentUser.role] || 1;
    if (userLevel < requiredLevel) {
      return {
        ok: false,
        status: 403,
        error: minRole === "admin"
          ? "Acesso restrito a administradores"
          : "Acesso restrito a operadores ou administradores",
        user: currentUser,
      };
    }

    return { ok: true, user: currentUser, decoded };
  } catch {
    return { ok: false, status: 401, error: "Token expirado ou inválido" };
  }
}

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

    const result = await verifyJwtUser(token, minRole, options);
    if (!result.ok) {
      if (result.status === 403 && result.code !== "PASSWORD_CHANGE_REQUIRED") {
        logSecurityEvent(
          db,
          { user: result.user },
          "ACESSO_NEGADO",
          req.originalUrl || req.path || "",
          result.error
        ).catch(() => {});
      }
      const payload = { error: result.error };
      if (result.code) payload.code = result.code;
      return res.status(result.status).json(payload);
    }

    req.user = result.user;
    next();
  };
}

module.exports = { authRequired, verifyJwtUser };
