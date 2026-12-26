async function runLogPruning(db) {
  try {
    console.log("🧹 [Pruner] Executando expurgo de logs antigos...");
    const limitDate = new Date();
    limitDate.setDate(limitDate.getDate() - 30);
    const res = await db.query("DELETE FROM events WHERE created_at < $1", [limitDate]);

    const callsLimit = new Date();
    callsLimit.setDate(callsLimit.getDate() - 90);
    const callsRes = await db.query("DELETE FROM calls WHERE started_at < $1", [callsLimit]);

    // Histórico da Central VoIP: retenção ampla (padrão 180 dias; 0 desliga o expurgo)
    const voipDaysRaw = Number(process.env.VOIP_LOGS_RETENTION_DAYS);
    const voipDays = Number.isFinite(voipDaysRaw) ? voipDaysRaw : 180;
    let voipDeleted = 0;
    if (voipDays >= 30) {
      const voipLimit = new Date();
      voipLimit.setDate(voipLimit.getDate() - voipDays);
      const voipRes = await db.query("DELETE FROM voip_call_logs WHERE ended_at < $1", [voipLimit]);
      voipDeleted = voipRes.rowCount || 0;
    }

    console.log(`✅ [Pruner] Limpeza concluída. Eventos: ${res.rowCount || 0}, Chamadas (>90d): ${callsRes.rowCount || 0}, Logs VoIP: ${voipDeleted}`);
  } catch (err) {
    console.error("❌ [Pruner Error]:", err.message);
  }
}

module.exports = { runLogPruning };
