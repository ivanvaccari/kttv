// Test di integrazione delle API JSON (POST/GET/DELETE) su un Postgres reale
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const request = require('supertest');
const { pool, makeApp, resetDb, rawRow, TOKEN, OTHER_TOKEN } = require('./helpers');

const app = makeApp();
// Scorciatoia: POST JSON su una chiave
const post = (key, body, headers = {}) => request(app).post(`/api/kv/${key}`).set(headers).send(body);

before(resetDb);
beforeEach(() => pool.query('TRUNCATE kv'));
after(() => pool.end());

describe('formato della chiave', () => {
  // Chiavi non valide, già codificate per l'URL
  const invalid = ['Maiuscola', 'con_underscore', 'con.punto', 'con%20spazio', 'accentata-%C3%A8', 'tilde~'];

  for (const key of invalid) {
    test(`chiave "${decodeURIComponent(key)}" rifiutata con 400 su tutte le rotte`, async () => {
      const msg = 'key must contain only lowercase letters, digits and -';
      for (const r of [
        request(app).post(`/api/kv/${key}`).send({ payload: 'x' }),
        request(app).get(`/api/kv/${key}`),
        request(app).get(`/api/kv/${key}/payload`),
        request(app).get(`/api/kv/${key}/updatedAt`),
        request(app).delete(`/api/kv/${key}`),
      ]) {
        const res = await r;
        assert.equal(res.status, 400);
        assert.equal(res.body.error, msg);
      }
    });
  }

  test('chiave con lettere minuscole, numeri e dash accettata', async () => {
    assert.equal((await post('abc-123-z', { payload: 'x' })).status, 201);
    assert.equal((await request(app).get('/api/kv/abc-123-z')).status, 200);
  });

  test('la validazione avviene prima dell\'accesso al db (chiave non valida inesistente → 400, non 404)', async () => {
    assert.equal((await request(app).get('/api/kv/NON_ESISTE')).status, 400);
  });
});

describe('POST: validazione dei campi', () => {
  test('payload mancante → 400', async () => {
    const res = await post('k', {});
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'payload must be a string');
  });

  test('payload non stringa → 400', async () => {
    for (const payload of [123, null, true, { a: 1 }, ['x']]) {
      assert.equal((await post('k', { payload })).status, 400, `payload=${JSON.stringify(payload)}`);
    }
  });

  test('payload stringa vuota accettato', async () => {
    assert.equal((await post('k', { payload: '' })).status, 201);
    assert.equal((await request(app).get('/api/kv/k')).body.payload, '');
  });

  test('token più corto di 20 caratteri → 400', async () => {
    const res = await post('k', { payload: 'x', token: 'a'.repeat(19) });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'token must be at least 20 alphanumeric characters');
  });

  test('token con caratteri non alfanumerici → 400', async () => {
    for (const token of ['abcdefghij012345678-', 'abcdefghij 123456789', 'abcdefghij0123456789!', 'àbcdefghij0123456789']) {
      assert.equal((await post('k', { payload: 'x', token })).status, 400, token);
    }
  });

  test('token non stringa → 400', async () => {
    for (const token of [12345678901234567890, null, ['abcdefghij0123456789'], { t: 1 }]) {
      assert.equal((await post('k', { payload: 'x', token })).status, 400, JSON.stringify(token));
    }
  });

  test('token di esattamente 20 caratteri o più lungo accettato', async () => {
    assert.equal((await post('k1', { payload: 'x', token: 'A1'.repeat(10) })).status, 201);
    assert.equal((await post('k2', { payload: 'x', token: 'A1'.repeat(50) })).status, 201);
  });

  test('ttl non valido → 400', async () => {
    for (const ttl of [0, -1, 1.5, '60', null, 2592001]) {
      const res = await post('k', { payload: 'x', ttl });
      assert.equal(res.status, 400, `ttl=${JSON.stringify(ttl)}`);
      assert.equal(res.body.error, 'ttl must be an integer between 1 and 2592000');
    }
  });

  test('ttl ai limiti (1 e 30 giorni) accettato', async () => {
    assert.equal((await post('k1', { payload: 'x', ttl: 1 })).status, 201);
    assert.equal((await post('k2', { payload: 'x', ttl: 2592000 })).status, 201);
  });

  test('contentType non stringa → 400', async () => {
    const res = await post('k', { payload: 'x', contentType: 5 });
    assert.equal(res.status, 400);
    assert.equal(res.body.error, 'contentType must be a string');
  });

  test('JSON malformato → 400', async () => {
    const res = await request(app).post('/api/kv/k').set('Content-Type', 'application/json').send('{"payload":');
    assert.equal(res.status, 400);
  });

  test('body JSON oltre il limite → 413', async () => {
    const res = await post('k', { payload: 'x'.repeat(51 * 1024) });
    assert.equal(res.status, 413);
  });

  test('una richiesta rifiutata non salva nulla', async () => {
    await post('k', { payload: 'x', token: 'corto' });
    assert.equal(await rawRow('k'), undefined);
  });
});

describe('POST e GET: salvataggio e lettura', () => {
  test('crea una chiave pubblica e la rilegge con payload e updatedAt', async () => {
    const before = Date.now();
    const res = await post('k', { payload: 'ciao' });
    assert.equal(res.status, 201);
    assert.deepEqual(res.body, { key: 'k' });

    const get = await request(app).get('/api/kv/k');
    assert.equal(get.status, 200);
    assert.deepEqual(Object.keys(get.body).sort(), ['payload', 'updatedAt']);
    assert.equal(get.body.payload, 'ciao');
    // updatedAt in ISO 8601 UTC, vicino all'ora della POST
    assert.match(get.body.updatedAt, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/);
    assert.ok(Math.abs(new Date(get.body.updatedAt) - before) < 10_000);
  });

  test('payload con caratteri unicode e newline restituito invariato', async () => {
    const payload = 'riga 1\nriga 2 — è ✓ 😀';
    await post('k', { payload });
    assert.equal((await request(app).get('/api/kv/k')).body.payload, payload);
  });

  test('chiave inesistente → 404 su tutte le letture e sul delete', async () => {
    for (const path of ['/api/kv/nope', '/api/kv/nope/payload', '/api/kv/nope/updatedAt']) {
      const res = await request(app).get(path);
      assert.equal(res.status, 404, path);
      assert.equal(res.body.error, 'not found');
    }
    assert.equal((await request(app).delete('/api/kv/nope')).status, 404);
  });

  test('una nuova POST sovrascrive il valore e aggiorna updatedAt', async () => {
    await post('k', { payload: 'v1' });
    // Simula una scrittura avvenuta un'ora fa
    await pool.query("UPDATE kv SET updated_at = now() - interval '1 hour' WHERE key = 'k'");
    const old = (await request(app).get('/api/kv/k')).body.updatedAt;

    await post('k', { payload: 'v2' });
    const get = await request(app).get('/api/kv/k');
    assert.equal(get.body.payload, 'v2');
    assert.ok(new Date(get.body.updatedAt) > new Date(old));
  });

  test('ogni POST sovrascrive tutti i campi: quelli omessi vengono azzerati', async () => {
    await post('k', { payload: 'v1', contentType: 'application/json', ttl: 60 });
    await post('k', { payload: 'v2' });
    const row = await rawRow('k');
    assert.equal(row.content_type, null);
    assert.equal(row.expires_at, null);
    assert.equal((await request(app).get('/api/kv/k/payload')).headers['content-type'], 'text/plain; charset=utf-8');
  });

  test('ttl imposta la scadenza nel db', async () => {
    await post('k', { payload: 'x', ttl: 3600 });
    const row = await rawRow('k');
    const diff = (row.expires_at - row.updated_at) / 1000;
    assert.ok(Math.abs(diff - 3600) < 5, `scadenza a ${diff}s`);
  });
});

describe('GET /payload', () => {
  test('restituisce il payload grezzo con il contentType salvato', async () => {
    await post('k', { payload: '{"a":1}', contentType: 'application/json' });
    const res = await request(app).get('/api/kv/k/payload');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(res.text, '{"a":1}');
  });

  test('contentType di default text/plain', async () => {
    await post('k', { payload: 'testo' });
    const res = await request(app).get('/api/kv/k/payload');
    assert.match(res.headers['content-type'], /^text\/plain/);
    assert.equal(res.text, 'testo');
  });

  test('header di sicurezza e Last-Modified', async () => {
    await post('k', { payload: '<script>alert(1)</script>', contentType: 'text/html' });
    const res = await request(app).get('/api/kv/k/payload');
    assert.equal(res.headers['x-content-type-options'], 'nosniff');
    assert.equal(res.headers['content-security-policy'], 'sandbox');
    // Last-Modified corrisponde a updatedAt (al secondo, per il formato HTTP)
    const updatedAt = (await request(app).get('/api/kv/k')).body.updatedAt;
    assert.equal(res.headers['last-modified'], new Date(updatedAt).toUTCString());
  });
});

describe('GET /updatedAt', () => {
  test('restituisce la data in text/plain, uguale a quella della GET JSON', async () => {
    await post('k', { payload: 'x' });
    const res = await request(app).get('/api/kv/k/updatedAt');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^text\/plain/);
    assert.equal(res.text, (await request(app).get('/api/kv/k')).body.updatedAt);
  });
});

describe('chiavi protette da token', () => {
  beforeEach(() => post('k', { payload: 'segreto', token: TOKEN }));

  test('lettura senza token o con token errato → 403 su tutte le rotte', async () => {
    for (const path of ['/api/kv/k', '/api/kv/k/payload', '/api/kv/k/updatedAt']) {
      assert.equal((await request(app).get(path)).status, 403, path);
      const res = await request(app).get(path).set('x-token', OTHER_TOKEN);
      assert.equal(res.status, 403, path);
      assert.equal(res.body.error, 'forbidden');
    }
  });

  test('lettura con token nell\'header x-token', async () => {
    for (const path of ['/api/kv/k', '/api/kv/k/payload', '/api/kv/k/updatedAt']) {
      assert.equal((await request(app).get(path).set('x-token', TOKEN)).status, 200, path);
    }
  });

  test('lettura con token nella query string', async () => {
    const res = await request(app).get(`/api/kv/k?token=${TOKEN}`);
    assert.equal(res.status, 200);
    assert.equal(res.body.payload, 'segreto');
  });

  test('token duplicato nella query string → 403', async () => {
    assert.equal((await request(app).get(`/api/kv/k?token=${TOKEN}&token=${TOKEN}`)).status, 403);
  });

  test('l\'header x-token ha la precedenza sulla query string', async () => {
    const res = await request(app).get(`/api/kv/k?token=${TOKEN}`).set('x-token', OTHER_TOKEN);
    assert.equal(res.status, 403);
  });

  test('sovrascrittura senza token → 403 e valore invariato', async () => {
    assert.equal((await post('k', { payload: 'hack' })).status, 403);
    assert.equal((await post('k', { payload: 'hack' }, { 'x-token': OTHER_TOKEN })).status, 403);
    const get = await request(app).get('/api/kv/k').set('x-token', TOKEN);
    assert.equal(get.body.payload, 'segreto');
  });

  test('sovrascrittura con token: si può cambiare token', async () => {
    assert.equal((await post('k', { payload: 'v2', token: OTHER_TOKEN }, { 'x-token': TOKEN })).status, 201);
    assert.equal((await request(app).get('/api/kv/k').set('x-token', TOKEN)).status, 403);
    assert.equal((await request(app).get('/api/kv/k').set('x-token', OTHER_TOKEN)).body.payload, 'v2');
  });

  test('sovrascrittura con token omettendo il nuovo token: la chiave diventa pubblica', async () => {
    assert.equal((await post('k', { payload: 'pubblico' }, { 'x-token': TOKEN })).status, 201);
    assert.equal((await request(app).get('/api/kv/k')).body.payload, 'pubblico');
  });

  test('delete senza token → 403, con token → 204', async () => {
    assert.equal((await request(app).delete('/api/kv/k')).status, 403);
    assert.equal((await request(app).delete('/api/kv/k').set('x-token', OTHER_TOKEN)).status, 403);
    assert.equal((await request(app).delete('/api/kv/k').set('x-token', TOKEN)).status, 204);
    assert.equal(await rawRow('k'), undefined);
  });
});

describe('salvataggio del token nel db', () => {
  test('il token è salvato come hash con salt, mai in chiaro', async () => {
    await post('k', { payload: 'x', token: TOKEN });
    const { token } = await rawRow('k');
    assert.match(token, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
    assert.ok(!token.includes(TOKEN));
  });

  test('lo stesso token su due chiavi produce hash diversi', async () => {
    await post('a', { payload: 'x', token: TOKEN });
    await post('b', { payload: 'x', token: TOKEN });
    assert.notEqual((await rawRow('a')).token, (await rawRow('b')).token);
  });

  test('chiave pubblica: token null nel db', async () => {
    await post('k', { payload: 'x' });
    assert.equal((await rawRow('k')).token, null);
  });

  test('hash legacy (senza salt) ancora valido e convertito alla POST successiva', async () => {
    const legacy = crypto.createHash('sha256').update(TOKEN).digest('hex');
    await pool.query('INSERT INTO kv (key, payload, token) VALUES ($1, $2, $3)', ['k', 'vecchio', legacy]);

    assert.equal((await request(app).get('/api/kv/k').set('x-token', TOKEN)).status, 200);
    assert.equal((await request(app).get('/api/kv/k').set('x-token', OTHER_TOKEN)).status, 403);

    await post('k', { payload: 'nuovo', token: TOKEN }, { 'x-token': TOKEN });
    assert.match((await rawRow('k')).token, /^[0-9a-f]{32}:[0-9a-f]{64}$/);
    assert.equal((await request(app).get('/api/kv/k').set('x-token', TOKEN)).body.payload, 'nuovo');
  });
});

describe('scadenza (ttl)', () => {
  // Porta la scadenza della chiave nel passato, senza aspettare
  const expire = (key) => pool.query("UPDATE kv SET expires_at = now() - interval '1 second' WHERE key = $1", [key]);

  test('una chiave scaduta non è più leggibile né eliminabile (404)', async () => {
    await post('k', { payload: 'x', ttl: 60 });
    assert.equal((await request(app).get('/api/kv/k')).status, 200);
    await expire('k');
    for (const path of ['/api/kv/k', '/api/kv/k/payload', '/api/kv/k/updatedAt']) {
      assert.equal((await request(app).get(path)).status, 404, path);
    }
    assert.equal((await request(app).delete('/api/kv/k')).status, 404);
  });

  test('una chiave protetta scaduta può essere ricreata senza il vecchio token', async () => {
    await post('k', { payload: 'x', token: TOKEN, ttl: 60 });
    await expire('k');
    assert.equal((await post('k', { payload: 'nuova' })).status, 201);
    assert.equal((await request(app).get('/api/kv/k')).body.payload, 'nuova');
  });
});

describe('DELETE', () => {
  test('elimina una chiave pubblica: 204 e poi 404', async () => {
    await post('k', { payload: 'x' });
    const res = await request(app).delete('/api/kv/k');
    assert.equal(res.status, 204);
    assert.equal(res.text, '');
    assert.equal((await request(app).get('/api/kv/k')).status, 404);
  });
});

describe('limite di chiavi', () => {
  const small = makeApp({ maxKeys: 2 });
  const postSmall = (key, body = { payload: 'x' }) => request(small).post(`/api/kv/${key}`).send(body);

  test('raggiunto il limite, una nuova chiave → 507', async () => {
    await postSmall('a');
    await postSmall('b');
    const res = await postSmall('c');
    assert.equal(res.status, 507);
    assert.equal(res.body.error, 'key limit reached');
    assert.equal(await rawRow('c'), undefined);
  });

  test('raggiunto il limite, le chiavi esistenti si possono aggiornare', async () => {
    await postSmall('a');
    await postSmall('b');
    assert.equal((await postSmall('a', { payload: 'aggiornato' })).status, 201);
  });

  test('le chiavi scadute non contano nel limite', async () => {
    await postSmall('a');
    await postSmall('b');
    await pool.query("UPDATE kv SET expires_at = now() - interval '1 second' WHERE key = 'a'");
    assert.equal((await postSmall('c')).status, 201);
  });

  test('dopo un delete si libera un posto', async () => {
    await postSmall('a');
    await postSmall('b');
    await request(small).delete('/api/kv/a');
    assert.equal((await postSmall('c')).status, 201);
  });
});

describe('rate limit', () => {
  test('oltre il limite di richieste al minuto → 429', async () => {
    const limited = makeApp({ rateLimit: 3 });
    for (let i = 0; i < 3; i++) assert.equal((await request(limited).get('/api/kv/nope')).status, 404);
    assert.equal((await request(limited).get('/api/kv/nope')).status, 429);
  });

  test('la pagina statica non è soggetta al rate limit', async () => {
    const limited = makeApp({ rateLimit: 1 });
    for (let i = 0; i < 3; i++) assert.equal((await request(limited).get('/')).status, 200);
  });
});

describe('pagina di documentazione', () => {
  test('GET / serve la pagina inglese con la card delle statistiche e l\'avviso', async () => {
    const res = await request(app).get('/');
    assert.equal(res.status, 200);
    assert.match(res.headers['content-type'], /^text\/html/);
    assert.match(res.text, /<html lang="en">/);
    assert.match(res.text, /id="stat-keys"/);
    assert.match(res.text, /internal development only/);
  });

  test('GET /index_it.html serve la pagina italiana con la card delle statistiche e l\'avviso', async () => {
    const res = await request(app).get('/index_it.html');
    assert.equal(res.status, 200);
    assert.match(res.text, /<html lang="it">/);
    assert.match(res.text, /id="stat-keys"/);
    assert.match(res.text, /sviluppo interno/);
  });

  test('entrambe le pagine hanno i pulsanti EN/IT, con la lingua corrente attiva', async () => {
    const en = (await request(app).get('/')).text;
    const it = (await request(app).get('/index_it.html')).text;
    for (const page of [en, it]) {
      assert.match(page, /href="index\.html"[^>]*>EN</);
      assert.match(page, /href="index_it\.html"[^>]*>IT</);
    }
    assert.match(en, /href="index\.html"[^>]*class="active"/);
    assert.match(it, /href="index_it\.html"[^>]*class="active"/);
  });
});
