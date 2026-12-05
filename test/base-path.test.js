// Test del prefisso delle rotte (BASE_PATH)
const { test, describe, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { pool, makeApp, resetDb, TOKEN } = require('./helpers');
const { normalizeBasePath } = require('../src/app');

// Svuota il db prima di ogni test e chiude il pool alla fine
beforeEach(resetDb);
after(() => pool.end());

describe('normalizeBasePath', () => {
  test('valori vuoti o solo "/" → nessun prefisso', () => {
    for (const v of [undefined, '', '/', '//', '  ']) assert.equal(normalizeBasePath(v), '');
  });

  test('aggiunge "/" iniziale e toglie "/" finali', () => {
    assert.equal(normalizeBasePath('kv'), '/kv');
    assert.equal(normalizeBasePath('/kv'), '/kv');
    assert.equal(normalizeBasePath('/kv/'), '/kv');
    assert.equal(normalizeBasePath('/a/b/'), '/a/b');
  });
});

describe('BASE_PATH impostato', () => {
  // App con prefisso volutamente "sporco" per verificare anche la normalizzazione
  const app = makeApp({ basePath: 'kv/' });

  test('le API rispondono sotto il prefisso', async () => {
    await request(app).post('/kv/api/kv/k1').send({ payload: 'ciao', token: TOKEN }).expect(201);
    const res = await request(app).get('/kv/api/kv/k1').set('x-token', TOKEN).expect(200);
    assert.equal(res.body.payload, 'ciao');
    await request(app).get('/kv/api/kv/k1/payload').set('x-token', TOKEN).expect(200, 'ciao');
    await request(app).get('/kv/api/kv/k1/updatedAt').set('x-token', TOKEN).expect(200);
    const stats = await request(app).get('/kv/api/stats').expect(200);
    assert.equal(stats.body.keys, 1);
    await request(app).delete('/kv/api/kv/k1').set('x-token', TOKEN).expect(204);
  });

  test('senza prefisso le rotte non esistono', async () => {
    await request(app).post('/api/kv/k1').send({ payload: 'x' }).expect(404);
    await request(app).get('/api/stats').expect(404);
    await request(app).get('/').expect(404);
  });

  test('il validatore della chiave vale anche sotto il prefisso', async () => {
    await request(app).get('/kv/api/kv/NON_VALIDA').expect(400);
  });

  test('la pagina di documentazione è servita sotto il prefisso', async () => {
    const res = await request(app).get('/kv/').expect(200);
    assert.match(res.text, /lang="en"/);
    await request(app).get('/kv/index_it.html').expect(200);
  });

  test('/kv senza "/" finale reindirizza a /kv/ (i link relativi della pagina funzionano)', async () => {
    const res = await request(app).get('/kv').expect(301);
    assert.equal(res.headers.location, '/kv/');
  });

  test('la pagina legge le statistiche con un percorso relativo', async () => {
    const res = await request(app).get('/kv/').expect(200);
    assert.match(res.text, /fetch\('api\/stats'\)/);
  });
});
