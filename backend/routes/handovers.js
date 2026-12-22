const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const { getTelegramConfig, sendTelegramRaw, escapeHtml } = require("../services/telegram");

const router = express.Router();

router.get("/", authRequired("viewer"), async (_req, res) => {
  try {
    const result = await db.query(
      "SELECT * FROM shift_handovers ORDER BY created_at DESC LIMIT 100"
    );
    res.json({ handovers: result.rows });
  } catch (err) {
    console.error("GET /api/handovers erro:", err.message);
    res.status(500).json({ error: "Erro ao carregar passagens de plantão" });
  }
});

router.post("/", authRequired("operator"), async (req, res) => {
  const shiftLabel = typeof req.body?.shift_label === "string"
    ? req.body.shift_label.trim().slice(0, 60)
    : "Troca de Turno";
  const notes = typeof req.body?.notes === "string"
    ? req.body.notes.trim().slice(0, 1000)
    : "";
  const notifyTelegram = Boolean(req.body?.notify_telegram);

  try {
    const devicesRes = await db.query(
      `SELECT d.name, d.type, d.status, d.sip_enabled, d.sip_registered, c.name AS condo_name
       FROM devices d LEFT JOIN condos c ON c.id = d.condo_id
       ORDER BY c.name, d.name`
    );
    const all = devicesRes.rows;
    const failing = all.filter((d) =>
      d.status === "offline" || (d.type === "facial" && d.sip_enabled && d.sip_registered === false)
    );
    const onlineCount = all.length - failing.length;
    const offlineCount = failing.length;
    const offlineSummary = failing.length === 0
      ? "Todos os equipamentos online"
      : failing
          .slice(0, 25)
          .map((d) => {
            const reason = d.status === "offline" ? (d.type === "vpn" ? "VPN OFF" : "OFFLINE") : "SIP OFF";
            return `${d.condo_name || "Local"} — ${d.name} (${reason})`;
          })
          .join("\n");

    const result = await db.query(
      `INSERT INTO shift_handovers (user_id, username, shift_label, online_count, offline_count, offline_summary, notes)
       VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING *`,
      [req.user.id, req.user.username, shiftLabel, onlineCount, offlineCount, offlineSummary, notes]
    );

    await logAudit(
      req,
      "PASSAGEM_PLANTAO",
      shiftLabel,
      `${onlineCount} online • ${offlineCount} offline${notes ? ` • ${notes.slice(0, 80)}` : ""}`
    );

    if (notifyTelegram) {
      try {
        const cfg = await getTelegramConfig(db);
        if (cfg.enabled && cfg.botToken && cfg.chatIds.length > 0) {
          const msg = [
            `📋 <b>PASSAGEM DE PLANTÃO — ${escapeHtml(shiftLabel)}</b>`,
            `👤 <b>Operador:</b> ${escapeHtml(req.user.name || req.user.username)}`,
            `📊 <b>Status:</b> ✅ ${onlineCount} online • 🔴 ${offlineCount} com falha`,
            offlineCount > 0 ? `\n⚠️ <b>Pendências:</b>\n${escapeHtml(offlineSummary)}` : `\n✅ Sem pendências de equipamentos.`,
            notes ? `\n📝 <b>Observações:</b>\n${escapeHtml(notes)}` : null,
            `\n🕒 ${new Date().toLocaleString("pt-BR")}`,
          ].filter(Boolean).join("\n");

          for (const cid of cfg.chatIds) {
            await sendTelegramRaw(cfg.botToken, cid, msg);
          }
        }
      } catch (tgErr) {
        console.warn("[Handover] Aviso ao enviar para Telegram:", tgErr.message);
      }
    }

    res.json({ success: true, handover: result.rows[0] });
  } catch (err) {
    console.error("POST /api/handovers erro:", err.message);
    res.status(500).json({ error: "Erro ao registrar passagem de plantão" });
  }
});

module.exports = router;
