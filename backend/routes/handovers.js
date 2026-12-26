const express = require("express");
const db = require("../db");
const { authRequired } = require("../middleware/auth");
const { logAudit } = require("../services/audit");
const { getTelegramConfig, sendTelegramRaw, escapeHtml } = require("../services/telegram");
const { validateLogoBase64 } = require("../services/security");

const router = express.Router();
const MAX_HANDOVER_PHOTO_LEN = 450000;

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
  let photoBase64 = "";
  if (typeof req.body?.photo_base64 === "string" && req.body.photo_base64.trim()) {
    const rawPhoto = req.body.photo_base64.trim();
    if (rawPhoto.length > MAX_HANDOVER_PHOTO_LEN) {
      return res.status(400).json({ error: "Foto muito grande. Envie uma imagem comprimida (máx. ~300 KB)." });
    }
    try {
      photoBase64 = validateLogoBase64(rawPhoto);
    } catch {
      return res.status(400).json({ error: "Foto inválida. Envie PNG, JPEG ou WEBP válida." });
    }
  } else if (req.body?.photo_base64 != null && req.body?.photo_base64 !== "") {
    return res.status(400).json({ error: "Foto inválida. Envie PNG, JPEG ou WEBP válida." });
  }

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
      `INSERT INTO shift_handovers (user_id, username, shift_label, online_count, offline_count, offline_summary, notes, photo_base64)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING *`,
      [req.user.id, req.user.username, shiftLabel, onlineCount, offlineCount, offlineSummary, notes, photoBase64]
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

router.patch("/:id/resolve", authRequired("operator"), async (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return res.status(400).json({ error: "ID de ocorrência inválido" });
  }
  const resolved = req.body?.resolved !== false;
  const resolvedAt = resolved ? new Date() : null;
  const resolvedBy = resolved ? String(req.user.name || req.user.username || "").slice(0, 50) : "";

  try {
    const result = await db.query(
      `UPDATE shift_handovers
       SET resolved = $1, resolved_at = $2, resolved_by = $3
       WHERE id = $4 RETURNING *`,
      [resolved, resolvedAt, resolvedBy, id]
    );
    if (result.rows.length === 0) {
      return res.status(404).json({ error: "Ocorrência não encontrada" });
    }
    const row = result.rows[0];
    await logAudit(
      req,
      resolved ? "RESOLVER_PLANTAO" : "REABRIR_PLANTAO",
      row.shift_label || `#${id}`,
      row.notes ? String(row.notes).slice(0, 80) : ""
    );
    res.json({ success: true, handover: row });
  } catch (err) {
    console.error("PATCH /api/handovers/:id/resolve erro:", err.message);
    res.status(500).json({ error: "Erro ao atualizar status da ocorrência" });
  }
});

module.exports = router;
