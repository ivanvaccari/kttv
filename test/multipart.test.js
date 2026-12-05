// Test di integrazione della POST multipart/form-data
const { test, before, beforeEach, after } = require('node:test');
const assert = require('node:assert/strict');
const request = require('supertest');
const { pool, makeApp, resetDb, rawRow, TOKEN } = require('./helpers');

const app = makeApp();
// Scorciatoia: POST multipart su una chiave (i campi si aggiungono con .field() / .attach())
const post = (key) => request(app).post(`/api/kv/${key}`);
// File di testo allegato nel campo "file"
const file = (content, name = 'a.txt') => [Buffer.from(content), name];

before(resetDb);
beforeEach(() => pool.query('TRUNCATE kv'));
after(() => pool.end());

test('il contenuto del file diventa il payload', async () => {
  const res = await post('k').attach('file', ...file('dal file\nseconda riga'));
  assert.equal(res.status, 201);
  assert.deepEqual(res.body, { key: 'k' });
  assert.equal((await request(app).get('/api/kv/k')).body.payload, 'dal file\nseconda riga');
});

test('file con tutti i campi: token, ttl e contentType', async () => {
  const res = await post('k')
    .field('token', TOKEN).field('ttl', '3600').field('contentType', 'application/json')
    .attach('file', ...file('{"a":1}', 'a.json'));
  assert.equal(res.status, 201);
  const get = await request(app).get('/api/kv/k/payload').set('x-token', TOKEN);
  assert.equal(get.text, '{"a":1}');
  assert.match(get.headers['content-type'], /^application\/json/);
  const row = await rawRow('k');
  assert.ok(Math.abs((row.expires_at - row.updated_at) / 1000 - 3600) < 5);
});

test('il contentType non viene preso dal file: default text/plain', async () => {
  await post('k').attach('file', Buffer.from('{}'), { filename: 'a.json', contentType: 'application/json' });
  assert.match((await request(app).get('/api/kv/k/payload')).headers['content-type'], /^text\/plain/);
});

test('payload come campo di testo, senza file', async () => {
  assert.equal((await post('k').field('payload', 'testo')).status, 201);
  assert.equal((await request(app).get('/api/kv/k')).body.payload, 'testo');
});

test('file UTF-8 con caratteri multibyte', async () => {
  await post('k').attach('file', ...file('è ✓ 😀'));
  assert.equal((await request(app).get('/api/kv/k')).body.payload, 'è ✓ 😀');
});

test('payload e file insieme → 400', async () => {
  const res = await post('k').field('payload', 'x').attach('file', ...file('y'));
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'provide either payload or file, not both');
});

test('né payload né file → 400', async () => {
  const res = await post('k').field('ttl', '60');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'payload must be a string');
});

test('file binario (UTF-8 non valido) → 400', async () => {
  const res = await post('k').attach('file', Buffer.from([0xff, 0xfe, 0x00]), 'a.bin');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'file must be UTF-8 text');
});

test('file con byte NUL → 400', async () => {
  const res = await post('k').attach('file', Buffer.from('a\0b'), 'a.txt');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'file must be UTF-8 text');
});

test('file in un campo con nome diverso da "file" → 400', async () => {
  const res = await post('k').attach('documento', ...file('x'));
  assert.equal(res.status, 400);
  assert.match(res.body.error, /^invalid multipart body/);
});

test('più di un file → 400', async () => {
  const res = await post('k').attach('file', ...file('a')).attach('file', ...file('b', 'b.txt'));
  assert.equal(res.status, 400);
  assert.match(res.body.error, /^invalid multipart body/);
});

test('file oltre il limite → 413', async () => {
  const res = await post('k').attach('file', ...file('x'.repeat(51 * 1024)));
  assert.equal(res.status, 413);
  assert.equal(await rawRow('k'), undefined);
});

test('campo payload oltre il limite → 413', async () => {
  const res = await post('k').field('payload', 'x'.repeat(51 * 1024));
  assert.equal(res.status, 413);
});

test('file al limite esatto (50 KB) accettato', async () => {
  assert.equal((await post('k').attach('file', ...file('x'.repeat(50 * 1024)))).status, 201);
});

test('ttl non intero o fuori intervallo → 400', async () => {
  for (const ttl of ['abc', '1.5', '-1', '0', '', '2592001']) {
    const res = await post('k').field('payload', 'x').field('ttl', ttl);
    assert.equal(res.status, 400, `ttl="${ttl}"`);
  }
});

test('stesso vincolo sul token della versione JSON', async () => {
  const res = await post('k').field('payload', 'x').field('token', 'corto');
  assert.equal(res.status, 400);
  assert.equal(res.body.error, 'token must be at least 20 alphanumeric characters');
});

test('campo duplicato (token inviato due volte) → 400', async () => {
  const res = await post('k').field('payload', 'x').field('token', TOKEN).field('token', TOKEN);
  assert.equal(res.status, 400);
});

test('stesso vincolo sul formato della chiave', async () => {
  assert.equal((await post('Chiave_Errata').attach('file', ...file('x'))).status, 400);
});

test('sovrascrittura di una chiave protetta: serve il token nell\'header', async () => {
  await request(app).post('/api/kv/k').send({ payload: 'segreto', token: TOKEN });
  assert.equal((await post('k').attach('file', ...file('hack'))).status, 403);
  assert.equal((await post('k').set('x-token', TOKEN).attach('file', ...file('ok'))).status, 201);
  assert.equal((await request(app).get('/api/kv/k')).body.payload, 'ok');
});

test('limite di chiavi applicato anche al multipart', async () => {
  const small = makeApp({ maxKeys: 1 });
  await request(small).post('/api/kv/a').attach('file', ...file('x'));
  assert.equal((await request(small).post('/api/kv/b').attach('file', ...file('x'))).status, 507);
});
