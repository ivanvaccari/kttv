// Utility condivise dai test di integrazione.
// I test cancellano i dati: usano SOLO TEST_DATABASE_URL (mai DATABASE_URL),
// con default sul Postgres di docker-compose.test.yml.
process.env.DATABASE_URL = process.env.TEST_DATABASE_URL || 'postgres://kv:kv@localhost:5433/kv_test';

const { pool, init } = require('../src/db');
const { createApp } = require('../src/app');

// Token validi (almeno 20 caratteri alfanumerici)
const TOKEN = 'abcdefghij0123456789';
const OTHER_TOKEN = 'ZYXWVUTSRQ9876543210';

// Configurazione di default per i test: rate limit alto per non interferire
const DEFAULT_CONFIG = { maxKeys: 1000, maxBody: '50kb', rateLimit: 10000, trustProxy: 0 };

// Crea un'app con la configurazione di test, sovrascrivibile per singolo test
const makeApp = (overrides = {}) => createApp({ ...DEFAULT_CONFIG, ...overrides });

// Crea lo schema (idempotente) e svuota la tabella
async function resetDb() {
  await init();
  await pool.query('TRUNCATE kv');
}

// Legge la riga grezza dal db (per verificare cosa viene salvato davvero)
async function rawRow(key) {
  const { rows } = await pool.query('SELECT * FROM kv WHERE key = $1', [key]);
  return rows[0];
}

module.exports = { pool, makeApp, resetDb, rawRow, TOKEN, OTHER_TOKEN };
