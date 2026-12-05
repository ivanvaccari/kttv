const path = require('path');
const express = require('express');
const rateLimit = require('express-rate-limit');
const multer = require('multer');
const bytes = require('bytes');
const { pool } = require('./db');
const { hashToken, verifyToken } = require('./token');

// Durata massima di una chiave: 30 giorni
const MAX_TTL = 30 * 24 * 3600;
// Formato del token: almeno 20 caratteri alfanumerici (solo A-Z, a-z, 0-9)
const TOKEN_RE = /^[A-Za-z0-9]{20,}$/;
// Charset ammesso per le chiavi: lettere minuscole, numeri e dash
const KEY_RE = /^[a-z0-9-]+$/;
// Condizione SQL: chiave indicata e non scaduta
const ALIVE = 'key = $1 AND (expires_at IS NULL OR expires_at > now())';

// Token della richiesta: header x-token oppure query string ?token=
const getToken = (req) => req.get('x-token') ?? req.query.token;

// Avvolge un handler async: Express 4 non intercetta le Promise rifiutate,
// quindi l'errore va passato esplicitamente a next() per arrivare al gestore degli errori
const wrap = (fn) => (req, res, next) => fn(req, res, next).catch(next);

// Normalizza il prefisso delle rotte: '' (nessun prefisso) oppure '/qualcosa' senza '/' finale.
// Esempi: undefined → '', '/' → '', 'kv' → '/kv', '/kv/' → '/kv', '/a/b' → '/a/b'
function normalizeBasePath(basePath = '') {
  const trimmed = String(basePath).trim().replace(/^\/+|\/+$/g, '');
  return trimmed ? `/${trimmed}` : '';
}

// Legge una chiave non scaduta (undefined se assente o scaduta)
async function find(key) {
  // updated_at è impostato a now() da ogni POST che salva il valore
  const { rows } = await pool.query(`SELECT payload, token, content_type, updated_at FROM kv WHERE ${ALIVE}`, [key]);
  return rows[0];
}

// Legge una chiave verificando il token; in caso di errore risponde 404/403 e restituisce null
async function load(req, res) {
  const row = await find(req.params.key);
  if (!row) return res.status(404).json({ error: 'not found' }), null;
  if (row.token && !verifyToken(row.token, getToken(req))) return res.status(403).json({ error: 'forbidden' }), null;
  return row;
}

// Converte i campi multipart (sempre stringhe) nello stesso formato del body JSON,
// così da applicare poi esattamente gli stessi vincoli. Restituisce { error } se non valido.
function fromMultipart(req) {
  const { payload, token, ttl, contentType } = req.body ?? {};
  const fields = { payload, token, contentType };
  // ttl arriva come stringa: accettata solo se composta da sole cifre, poi validata come intero
  if (ttl !== undefined) fields.ttl = typeof ttl === 'string' && /^\d+$/.test(ttl) ? Number(ttl) : ttl;
  if (req.file) {
    // payload e file sono alternativi: con entrambi la richiesta è ambigua
    if (payload !== undefined) return { error: 'provide either payload or file, not both' };
    // Il payload è testo: il file deve essere UTF-8 valido e senza byte NUL (non ammessi da Postgres)
    try {
      fields.payload = new TextDecoder('utf-8', { fatal: true }).decode(req.file.buffer);
    } catch {
      return { error: 'file must be UTF-8 text' };
    }
    if (fields.payload.includes('\0')) return { error: 'file must be UTF-8 text' };
  }
  return { fields };
}

/**
 * Crea l'applicazione Express. La configurazione è passata esplicitamente
 * (index.js la legge dalle variabili d'ambiente), così i test possono usare limiti diversi.
 * @param {object} config
 * @param {number} config.maxKeys    numero massimo di chiavi attive
 * @param {string} config.maxBody    dimensione massima del body (es. '50kb')
 * @param {number} config.rateLimit  richieste API al minuto per IP
 * @param {number} config.trustProxy numero di reverse proxy davanti al servizio
 * @param {string} [config.basePath] prefisso aggiunto davanti a tutte le rotte (default '': nessun prefisso)
 */
function createApp({ maxKeys, maxBody, rateLimit: rateLimitPerMinute, trustProxy, basePath }) {
  const app = express();
  app.set('trust proxy', trustProxy);
  app.use(express.json({ limit: maxBody }));

  // Tutte le rotte (pagine statiche e API) sono definite su un router,
  // montato poi sotto il prefisso BASE_PATH (o alla radice se il prefisso è vuoto)
  const router = express.Router();
  router.use(express.static(path.join(__dirname, '..', 'public')));
  router.use('/api', rateLimit({ windowMs: 60 * 1000, limit: rateLimitPerMinute }));

  // Parser multipart/form-data: file tenuto in memoria (finisce comunque nel db come testo).
  // Ogni parte (file o campo) è limitata a maxBody; è ammesso un solo file, nel campo "file".
  const maxBodyBytes = bytes.parse(maxBody);
  const upload = multer({
    storage: multer.memoryStorage(),
    limits: { fileSize: maxBodyBytes, fieldSize: maxBodyBytes, files: 1, fields: 10 },
  }).single('file');

  // Esegue multer solo per le richieste multipart (per le altre non fa nulla)
  // e traduce i suoi errori nelle stesse risposte usate dalla versione JSON.
  function parseMultipart(req, res, next) {
    if (!req.is('multipart/form-data')) return next();
    upload(req, res, (err) => {
      if (!err) return next();
      // File o campo troppo grande → 413, come per il body JSON
      if (err.code === 'LIMIT_FILE_SIZE' || err.code === 'LIMIT_FIELD_VALUE')
        return res.status(413).json({ error: 'request entity too large' });
      // Altri errori (campo file con nome diverso da "file", più file, multipart malformato) → 400
      return res.status(400).json({ error: `invalid multipart body: ${err.message}` });
    });
  }

  // Validatore unico della chiave: Express lo esegue per ogni rotta che contiene :key
  // (GET, GET /payload, GET /updatedAt, POST, DELETE), prima dell'handler della rotta
  router.param('key', (req, res, next, key) => {
    if (!KEY_RE.test(key))
      return res.status(400).json({ error: 'key must contain only lowercase letters, digits and -' });
    next();
  });

  router.get('/api/kv/:key', wrap(async (req, res) => {
    const row = await load(req, res);
    // updatedAt è un Date: res.json lo serializza in ISO 8601 (UTC)
    if (row) res.json({ payload: row.payload, updatedAt: row.updated_at });
  }));

  router.get('/api/kv/:key/payload', wrap(async (req, res) => {
    const row = await load(req, res);
    if (!row) return;
    res.set('X-Content-Type-Options', 'nosniff');
    res.set('Content-Security-Policy', 'sandbox');
    // Il payload grezzo non ha un body JSON: la data di aggiornamento va nell'header standard Last-Modified
    res.set('Last-Modified', row.updated_at.toUTCString());
    res.type(row.content_type || 'text/plain').send(row.payload);
  }));

  // Restituisce solo la data di ultimo aggiornamento, in testo semplice (ISO 8601, UTC).
  // Stesse regole di accesso della GET: 404 se assente/scaduta, 403 se il token è errato.
  router.get('/api/kv/:key/updatedAt', wrap(async (req, res) => {
    const row = await load(req, res);
    if (row) res.type('text/plain').send(row.updated_at.toISOString());
  }));

  // Statistiche del db, calcolate sulle chiavi attive (non scadute):
  // totale chiavi e quante sono state aggiornate (updated_at) nell'ultimo minuto e nell'ultima ora.
  // Più POST sulla stessa chiave contano come una sola chiave aggiornata.
  router.get('/api/stats', wrap(async (req, res) => {
    const { rows: [stats] } = await pool.query(
      `SELECT
         count(*)::int AS keys,
         count(*) FILTER (WHERE updated_at > now() - interval '1 minute')::int AS "keysUpdatedLastMinute",
         count(*) FILTER (WHERE updated_at > now() - interval '1 hour')::int AS "keysUpdatedLastHour"
       FROM kv WHERE expires_at IS NULL OR expires_at > now()`
    );
    res.json(stats);
  }));

  // Salva un valore. Accetta body JSON oppure multipart/form-data con gli stessi campi;
  // nel multipart il payload può essere sostituito da un file allegato nel campo "file".
  router.post('/api/kv/:key', parseMultipart, wrap(async (req, res) => {
    let body = req.body ?? {};
    if (req.is('multipart/form-data')) {
      const { fields, error } = fromMultipart(req);
      if (error) return res.status(400).json({ error });
      body = fields;
    }
    // Da qui in poi i vincoli sono gli stessi per JSON e multipart
    const { payload, token, ttl, contentType } = body;
    // Il token è facoltativo, ma se presente deve rispettare il formato
    if (token !== undefined && !(typeof token === 'string' && TOKEN_RE.test(token)))
      return res.status(400).json({ error: 'token must be at least 20 alphanumeric characters' });
    if (typeof payload !== 'string') return res.status(400).json({ error: 'payload must be a string' });
    if (ttl !== undefined && !(Number.isInteger(ttl) && ttl > 0 && ttl <= MAX_TTL))
      return res.status(400).json({ error: `ttl must be an integer between 1 and ${MAX_TTL}` });
    if (contentType !== undefined && typeof contentType !== 'string')
      return res.status(400).json({ error: 'contentType must be a string' });
    const row = await find(req.params.key);
    // Il limite di chiavi blocca solo la creazione di nuove chiavi, non l'aggiornamento
    if (!row) {
      const { rows: [{ n }] } = await pool.query('SELECT count(*)::int AS n FROM kv WHERE expires_at IS NULL OR expires_at > now()');
      if (n >= maxKeys) return res.status(507).json({ error: 'key limit reached' });
    }
    // Per sovrascrivere una chiave protetta serve il token attuale
    if (row && row.token && !verifyToken(row.token, getToken(req))) return res.status(403).json({ error: 'forbidden' });
    await pool.query(
      `INSERT INTO kv (key, payload, token, content_type, expires_at, updated_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5), now())
       ON CONFLICT (key) DO UPDATE SET payload = EXCLUDED.payload, token = EXCLUDED.token,
         content_type = EXCLUDED.content_type, expires_at = EXCLUDED.expires_at, updated_at = now()`,
      [req.params.key, payload, hashToken(token), contentType ?? null, ttl ?? null]
    );
    res.status(201).json({ key: req.params.key });
  }));

  router.delete('/api/kv/:key', wrap(async (req, res) => {
    const row = await load(req, res);
    if (!row) return;
    await pool.query('DELETE FROM kv WHERE key = $1', [req.params.key]);
    res.status(204).end();
  }));

  // Monta il router sotto il prefisso configurato ('/' se il prefisso è vuoto)
  app.use(normalizeBasePath(basePath) || '/', router);

  // Gestore finale degli errori, per tutte le rotte. Deve avere 4 parametri per essere riconosciuto da Express.
  // - errori "client" già classificati (es. JSON malformato 400, body troppo grande 413): stesso status, in JSON;
  // - qualunque altro errore (es. db non raggiungibile): 500 con messaggio generico, dettagli solo nel log.
  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    // Se la risposta è già partita non si può più cambiare: lascia chiudere la connessione a Express
    if (res.headersSent) return next(err);
    const status = err.status || err.statusCode;
    if (status >= 400 && status < 500) return res.status(status).json({ error: err.expose ? err.message : 'bad request' });
    console.error(`${req.method} ${req.originalUrl} failed:`, err);
    res.status(500).json({ error: 'internal server error' });
  });

  return app;
}

module.exports = { createApp, normalizeBasePath, MAX_TTL };
