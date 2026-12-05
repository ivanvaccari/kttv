const crypto = require('crypto');

// Calcola SHA-256(salt || token) e restituisce il digest come Buffer
const sha256 = (salt, token) => crypto.createHash('sha256').update(salt).update(String(token)).digest();

// Genera l'hash da salvare nel db nel formato "<saltHex>:<hashHex>".
// Il salt casuale (16 byte) per ogni POST fa sì che due token uguali abbiano hash diversi.
// Token assente → null (chiave pubblica).
function hashToken(token) {
  if (token === undefined || token === null) return null;
  const salt = crypto.randomBytes(16);
  return `${salt.toString('hex')}:${sha256(salt, token).toString('hex')}`;
}

// Verifica un token rispetto all'hash salvato, con confronto a tempo costante.
// Supporta anche il formato legacy (SHA-256 senza salt, 64 caratteri hex senza ":"),
// che viene sostituito dal nuovo formato alla prima POST successiva sulla chiave.
function verifyToken(stored, token) {
  // Header o query string devono fornire una singola stringa (es. ?token=a&token=b è un array)
  if (typeof token !== 'string') return false;
  const sep = stored.indexOf(':');
  const salt = sep === -1 ? Buffer.alloc(0) : Buffer.from(stored.slice(0, sep), 'hex');
  const expected = Buffer.from(sep === -1 ? stored : stored.slice(sep + 1), 'hex');
  const actual = sha256(salt, token);
  // timingSafeEqual richiede buffer della stessa lunghezza
  return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
}

module.exports = { hashToken, verifyToken };
