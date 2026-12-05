const cron = require('node-cron');
const { pool } = require('./db');

// Elimina le chiavi scadute e quelle non scritte da più di un mese; restituisce quante ne ha eliminate
async function cleanup() {
  const { rowCount } = await pool.query(
    "DELETE FROM kv WHERE updated_at < now() - interval '1 month' OR expires_at < now()"
  );
  return rowCount;
}

// Pianifica la pulizia ogni giorno alle 03:00
function startCleanup() {
  cron.schedule('0 3 * * *', async () => {
    const rowCount = await cleanup();
    console.log(`cleanup: deleted ${rowCount} records`);
  });
}

module.exports = { cleanup, startCleanup };
