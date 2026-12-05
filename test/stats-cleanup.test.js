// Test di integrazione di /api/stats e della pulizia automatica
const { describe, test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { pool, makeApp, resetDb, rawRow } = require('./helpers');
const { cleanup } = require('../src/cleanup');

const app = makeApp();
// Inserisce direttamente una chiave con updated_at / expires_at relativi a now() (intervalli SQL)
const insert = (key, { updatedAgo = '0 seconds', expiresIn = null } = {}) =>
  pool.query(
    `INSERT INTO kv (key, payload, updated_at, expires_at)
     VALUES ($1, 'x', now() - $2::interval, now() + $3::interval)`,
    [key, updatedAgo, expiresIn]
  );

before(resetDb);
beforeEach(() => pool.query('TRUNCATE kv'));
after(() => pool.end());

describe('GET /api/stats', () => {
  test('db vuoto → tutti zero', async () => {
    const res = await request(app).get('/api/stats');
    assert.equal(res.status, 200);
    assert.deepEqual(res.body, { keys: 0, keysUpdatedLastMinute: 0, keysUpdatedLastHour: 0 });
  });

  test('conta le chiavi per finestra temporale di aggiornamento', async () => {
    await insert('recente', { updatedAgo: '10 seconds' });
    await insert('mezzora', { updatedAgo: '30 minutes' });
    await insert('ieri', { updatedAgo: '1 day' });
    const res = await request(app).get('/api/stats');
    assert.deepEqual(res.body, { keys: 3, keysUpdatedLastMinute: 1, keysUpdatedLastHour: 2 });
  });

  test('le chiavi scadute sono escluse da tutti i conteggi', async () => {
    await insert('viva', { expiresIn: '1 hour' });
    await insert('scaduta', { expiresIn: '-1 second' });
    const res = await request(app).get('/api/stats');
    assert.deepEqual(res.body, { keys: 1, keysUpdatedLastMinute: 1, keysUpdatedLastHour: 1 });
  });

  test('più POST sulla stessa chiave contano come una sola chiave aggiornata', async () => {
    for (let i = 0; i < 3; i++) await request(app).post('/api/kv/k').send({ payload: String(i) });
    await request(app).post('/api/kv/altra').send({ payload: 'x' });
    const res = await request(app).get('/api/stats');
    assert.deepEqual(res.body, { keys: 2, keysUpdatedLastMinute: 2, keysUpdatedLastHour: 2 });
  });

  test('le chiavi protette sono contate senza richiedere token', async () => {
    await request(app).post('/api/kv/k').send({ payload: 'x', token: 'abcdefghij0123456789' });
    assert.equal((await request(app).get('/api/stats')).body.keys, 1);
  });
});

describe('pulizia automatica', () => {
  test('elimina chiavi scadute e non scritte da più di un mese, mantiene le altre', async () => {
    await insert('recente');
    await insert('vecchia-ma-recente', { updatedAgo: '29 days' });
    await insert('con-ttl-valido', { expiresIn: '1 hour' });
    await insert('troppo-vecchia', { updatedAgo: '32 days' });
    await insert('scaduta', { expiresIn: '-1 second' });

    assert.equal(await cleanup(), 2);
    assert.ok(await rawRow('recente'));
    assert.ok(await rawRow('vecchia-ma-recente'));
    assert.ok(await rawRow('con-ttl-valido'));
    assert.equal(await rawRow('troppo-vecchia'), undefined);
    assert.equal(await rawRow('scaduta'), undefined);
  });

  test('db vuoto → nessuna eliminazione', async () => {
    assert.equal(await cleanup(), 0);
  });
});
