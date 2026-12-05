// Test del gestore degli errori: errori del db → 500, errori del body → 4xx in JSON
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { pool, makeApp, resetDb, TOKEN } = require('./helpers');

const app = makeApp();

before(resetDb);
beforeEach(() => pool.query('TRUNCATE kv'));
after(() => pool.end());

describe('errore del db → 500 su tutte le API', () => {
  // Tutte le API che accedono al db
  const calls = {
    'GET /api/kv/:key': () => request(app).get('/api/kv/k'),
    'GET /api/kv/:key/payload': () => request(app).get('/api/kv/k/payload'),
    'GET /api/kv/:key/updatedAt': () => request(app).get('/api/kv/k/updatedAt'),
    'GET /api/stats': () => request(app).get('/api/stats'),
    'POST /api/kv/:key (JSON)': () => request(app).post('/api/kv/k').send({ payload: 'x' }),
    'POST /api/kv/:key (multipart)': () => request(app).post('/api/kv/k').attach('file', Buffer.from('x'), 'a.txt'),
    'DELETE /api/kv/:key': () => request(app).delete('/api/kv/k'),
  };

  for (const [name, call] of Object.entries(calls)) {
    test(name, async (t) => {
      // Ogni query fallisce come se il db fosse irraggiungibile; il log dell'errore viene silenziato
      t.mock.method(pool, 'query', async () => { throw new Error('connection refused'); });
      const log = t.mock.method(console, 'error', () => {});

      const res = await call().timeout(5000);
      assert.equal(res.status, 500);
      assert.deepEqual(res.body, { error: 'internal server error' });
      // Il dettaglio dell'errore va nel log, non nella risposta
      assert.equal(log.mock.callCount(), 1);
      assert.match(String(log.mock.calls[0].arguments[1]), /connection refused/);
    });
  }

  test('errore a metà operazione (dopo la lettura, durante la scrittura) → 500', async (t) => {
    await request(app).post('/api/kv/k').send({ payload: 'x', token: TOKEN });
    // Le letture funzionano, la scrittura fallisce
    const real = pool.query.bind(pool);
    t.mock.method(pool, 'query', async (sql, params) => {
      if (/^\s*(INSERT|DELETE)/.test(sql)) throw new Error('disk full');
      return real(sql, params);
    });
    t.mock.method(console, 'error', () => {});
    assert.equal((await request(app).post('/api/kv/k').set('x-token', TOKEN).send({ payload: 'y' })).status, 500);
    assert.equal((await request(app).delete('/api/kv/k').set('x-token', TOKEN)).status, 500);
  });

  test('il server resta utilizzabile dopo un errore', async (t) => {
    const mock = t.mock.method(pool, 'query', async () => { throw new Error('boom'); });
    t.mock.method(console, 'error', () => {});
    assert.equal((await request(app).get('/api/stats')).status, 500);
    mock.mock.restore();
    assert.equal((await request(app).get('/api/stats')).status, 200);
  });
});

describe('errori del body → 4xx in JSON', () => {
  test('JSON malformato → 400 con messaggio JSON', async () => {
    const res = await request(app).post('/api/kv/k').set('Content-Type', 'application/json').send('{"payload":');
    assert.equal(res.status, 400);
    assert.match(res.headers['content-type'], /^application\/json/);
    assert.equal(typeof res.body.error, 'string');
  });

  test('body JSON troppo grande → 413 con messaggio JSON', async () => {
    const res = await request(app).post('/api/kv/k').send({ payload: 'x'.repeat(51 * 1024) });
    assert.equal(res.status, 413);
    assert.deepEqual(res.body, { error: 'request entity too large' });
  });

  test('gli errori 4xx non vengono loggati come errori del server', async (t) => {
    const log = t.mock.method(console, 'error', () => {});
    await request(app).post('/api/kv/k').set('Content-Type', 'application/json').send('{bad');
    assert.equal(log.mock.callCount(), 0);
  });
});
