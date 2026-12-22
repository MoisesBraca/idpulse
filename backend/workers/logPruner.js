async function runLogPruning(db) {
  try {
    console.log("🧹 [Pruner] Executando expurgo de logs antigos...");
    const limitDate = new Date();
    limitDate.setDate(limitDate.getDate() - 30);
    const res = await db.query("DELETE FROM events WHERE created_at < $1", [limitDate]);

    const callsLimit = new Date();
    callsLimit.setDate(callsLimit.getDate() - 90);
    const callsRes = await db.query("DELETE FROM calls WHERE started_at < $1", [callsLimit]);

    console.log(`✅ [Pruner] Limpeza concluída. Eventos: ${res.rowCount || 0}, Chamadas (>90d): ${callsRes.rowCount || 0}`);
  } catch (err) {
    console.error("❌ [Pruner Error]:", err.message);
  }
}

module.exports = { runLogPruning };
