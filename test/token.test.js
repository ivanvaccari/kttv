// Test unitari di hash e verifica dei token (nessun db necessario)
const { test } = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const { hashToken, verifyToken } = require('../src/token');

const TOKEN = 'abcdefghij0123456789';

test('hashToken: token assente → null (chiave pubblica)', () => {
  assert.equal(hashToken(undefined), null);
  assert.equal(hashToken(null), null);
});

test('hashToken: formato "<salt 16 byte hex>:<sha256 hex>"', () => {
  assert.match(hashToken(TOKEN), /^[0-9a-f]{32}:[0-9a-f]{64}$/);
});

test('hashToken: lo stesso token produce hash diversi (salt casuale)', () => {
  assert.notEqual(hashToken(TOKEN), hashToken(TOKEN));
});

test('hashToken: l\'hash non contiene il token in chiaro', () => {
  assert.ok(!hashToken(TOKEN).includes(TOKEN));
});

test('verifyToken: accetta il token corretto', () => {
  assert.equal(verifyToken(hashToken(TOKEN), TOKEN), true);
});

test('verifyToken: rifiuta token errati', () => {
  const stored = hashToken(TOKEN);
  assert.equal(verifyToken(stored, TOKEN + 'x'), false);
  assert.equal(verifyToken(stored, TOKEN.toUpperCase()), false);
  assert.equal(verifyToken(stored, ''), false);
});

test('verifyToken: rifiuta valori non stringa (assente, array da query string duplicata)', () => {
  const stored = hashToken(TOKEN);
  assert.equal(verifyToken(stored, undefined), false);
  assert.equal(verifyToken(stored, [TOKEN]), false);
  assert.equal(verifyToken(stored, [TOKEN, TOKEN]), false);
});

test('verifyToken: supporta il formato legacy (SHA-256 senza salt)', () => {
  const legacy = crypto.createHash('sha256').update(TOKEN).digest('hex');
  assert.equal(verifyToken(legacy, TOKEN), true);
  assert.equal(verifyToken(legacy, 'altro'), false);
});

test('verifyToken: hash salvato malformato → false, senza eccezioni', () => {
  assert.equal(verifyToken('xyz', TOKEN), false);
  assert.equal(verifyToken('00:11', TOKEN), false);
});
