const { init } = require('./db');
const { startCleanup } = require('./cleanup');
const { createApp } = require('./app');

// Configurazione letta dalle variabili d'ambiente, con i valori di default
const app = createApp({
  maxKeys: Number(process.env.MAX_KEYS) || 1000,
  maxBody: process.env.MAX_BODY || '50kb',
  rateLimit: Number(process.env.RATE_LIMIT) || 60,
  trustProxy: Number(process.env.TRUST_PROXY) || 0,
  // Prefisso davanti a tutte le rotte (es. '/kv' → /kv/api/kv/{key}); default '' = nessun prefisso
  basePath: process.env.BASE_PATH || '',
});

// Avvio: crea/aggiorna lo schema del db, pianifica la pulizia giornaliera, poi apre la porta HTTP
const port = process.env.PORT || 3000;
init().then(() => startCleanup()).then(() => app.listen(port, () => console.log(`listening on ${port}`)));
