const express = require("express");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const crypto = require("crypto");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const {
  checkAccountLockout,
  recordLoginFailure,
  clearLoginFailures,
  closeUserWebSockets,
  logSecurityEvent,
} = require("../services/security");

const router = express.Router();

const DEFAULT_ADMIN_PASSWORD = "admin123";
const MIN_NEW_PASSWORD_LENGTH = 8;
const TOKEN_EXPIRES_IN = process.env.JWT_EXPIRES_IN || "24h";

function signUserToken(user, tokenVersion) {
  return jwt.sign(
    {
      id: user.id,
      username: user.username,
      name: user.name,
      role: user.role,
      tv: tokenVersion != null ? Number(tokenVersion) : (Number(user.token_version) || 0),
      jti: crypto.randomUUID(),
    },
    process.env.JWT_SECRET,
    { expiresIn: TOKEN_EXPIRES_IN }
  );
}

function publicUser(user) {
  return {
    id: user.id,
    name: user.name,
    username: user.username,
    role: user.role,
    mustChangePassword: Boolean(user.must_change_password),
  };
}

router.post("/login", async (req, res) => {
  const { username, password } = req.body;
  if (!username || !password) {
    return res.status(400).json({ error: "Usuário e senha são obrigatórios" });
  }

  const cleanUsername = String(username).trim();
  const lockStatus = checkAccountLockout(cleanUsername);
  if (lockStatus.locked) {
    res.setHeader("Retry-After", String(lockStatus.retryAfterSec));
    return res.status(429).json({
      error: "Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.",
    });
  }

  try {
    const result = await db.query(
      "SELECT * FROM users WHERE username = $1 AND active = TRUE",
      [cleanUsername]
    );

    if (result.rows.length === 0) {
      const fail = recordLoginFailure(cleanUsername);
      if (fail.justLocked) {
        logSecurityEvent(
          db,
          { user: { username: cleanUsername } },
          "BRUTEFORCE_BLOQUEADO",
          cleanUsername,
          `Conta bloqueada após ${fail.count} tentativas falhas (IP: ${req.ip || "desconhecido"})`,
          { notifyTelegram: true }
        ).catch(() => {});
        res.setHeader("Retry-After", String(fail.retryAfterSec));
        return res.status(429).json({
          error: "Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.",
        });
      }
      logSecurityEvent(
        db,
        { user: { username: cleanUsername } },
        "LOGIN_FALHO",
        cleanUsername,
        `Usuário não encontrado ou inativo (IP: ${req.ip || "desconhecido"})`
      ).catch(() => {});
      return res.status(401).json({ error: "Usuário ou senha incorretos" });
    }

    const user = result.rows[0];
    const valid = await bcrypt.compare(password, user.password);

    if (!valid) {
      const fail = recordLoginFailure(cleanUsername);
      if (fail.justLocked) {
        logSecurityEvent(
          db,
          { user: { id: user.id, username: user.username } },
          "BRUTEFORCE_BLOQUEADO",
          user.username,
          `Conta bloqueada após ${fail.count} tentativas falhas (IP: ${req.ip || "desconhecido"})`,
          { notifyTelegram: true }
        ).catch(() => {});
        res.setHeader("Retry-After", String(fail.retryAfterSec));
        return res.status(429).json({
          error: "Conta temporariamente bloqueada por excesso de tentativas. Aguarde alguns minutos.",
        });
      }
      logSecurityEvent(
        db,
        { user: { id: user.id, username: user.username } },
        "LOGIN_FALHO",
        user.username,
        `Senha incorreta (IP: ${req.ip || "desconhecido"})`
      ).catch(() => {});
      return res.status(401).json({ error: "Usuário ou senha incorretos" });
    }

    clearLoginFailures(cleanUsername);

    // Quem entra com a senha padrão de fábrica é obrigado a trocá-la
    if (password === DEFAULT_ADMIN_PASSWORD && !user.must_change_password) {
      await db.query("UPDATE users SET must_change_password = TRUE WHERE id = $1", [user.id]);
      user.must_change_password = true;
    }

    const token = signUserToken(user);

    res.json({ token, user: publicUser(user) });
  } catch (err) {
    console.error("Erro no login:", err);
    res.status(500).json({ error: "Erro interno do servidor" });
  }
});

/** Dados do usuário logado (inclui se precisa trocar a senha) */
router.get("/me", authRequired("viewer", { allowPasswordChange: true }), (req, res) => {
  res.json({ user: publicUser(req.user) });
});

/** Renova a sessão ativa (mantém a central logada 24/7 sem perder segurança do token_version) */
router.post("/refresh", authRequired("viewer", { allowPasswordChange: true }), (req, res) => {
  const token = signUserToken(req.user);
  res.json({ token, user: publicUser(req.user) });
});

/** Troca da própria senha */
router.post("/me/password", authRequired("viewer", { allowPasswordChange: true }), async (req, res) => {
  const currentPassword = typeof req.body.currentPassword === "string" ? req.body.currentPassword : "";
  const newPassword = typeof req.body.newPassword === "string" ? req.body.newPassword : "";

  if (!currentPassword || !newPassword) {
    return res.status(400).json({ error: "Informe a senha atual e a nova senha" });
  }
  if (newPassword.length < MIN_NEW_PASSWORD_LENGTH) {
    return res.status(400).json({ error: `A nova senha deve ter pelo menos ${MIN_NEW_PASSWORD_LENGTH} caracteres` });
  }
  if (newPassword === currentPassword) {
    return res.status(400).json({ error: "A nova senha deve ser diferente da atual" });
  }
  if (newPassword === DEFAULT_ADMIN_PASSWORD) {
    return res.status(400).json({ error: "Não é permitido usar a senha padrão" });
  }

  try {
    const result = await db.query("SELECT password FROM users WHERE id = $1", [req.user.id]);
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Usuário não encontrado" });
    }

    const valid = await bcrypt.compare(currentPassword, result.rows[0].password);
    if (!valid) {
      return res.status(400).json({ error: "Senha atual incorreta" });
    }

    const hash = await bcrypt.hash(newPassword, 10);
    const newVersion = (Number(req.user.token_version) || 0) + 1;
    await db.query(
      "UPDATE users SET password = $1, must_change_password = FALSE, token_version = $2 WHERE id = $3",
      [hash, newVersion, req.user.id]
    );
    closeUserWebSockets(req.user.id);

    // Emite um novo token já com a versão atualizada, para não derrubar a sessão atual.
    const token = signUserToken(req.user, newVersion);

    res.json({
      success: true,
      token,
      user: publicUser({ ...req.user, must_change_password: false }),
    });
  } catch (err) {
    console.error("Erro ao trocar senha:", err);
    res.status(500).json({ error: "Erro ao trocar senha" });
  }
});

/**
 * Logout com invalidação de sessão.
 * Incrementa token_version e derruba WebSockets ativos do usuário.
 */
router.post("/logout", authRequired("viewer", { allowPasswordChange: true }), async (req, res) => {
  try {
    await db.query(
      "UPDATE users SET token_version = COALESCE(token_version, 0) + 1 WHERE id = $1",
      [req.user.id]
    );
    closeUserWebSockets(req.user.id);
    res.json({ success: true });
  } catch (err) {
    console.error("Erro no logout:", err);
    // O cliente limpa a sessão local mesmo se o servidor falhar.
    res.status(500).json({ error: "Erro ao encerrar sessão" });
  }
});

module.exports = router;
