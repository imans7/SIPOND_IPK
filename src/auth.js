// Auth tanpa state server (wajib di Vercel: memori tidak dibagi antar instance).
// - Password: scrypt bawaan Node (format salt:hash, SAMA dengan versi lama,
//   jadi hash lama di users.json tetap valid).
// - Sesi: cookie bertanda tangan HMAC (stateless), berlaku 12 jam.
const crypto = require('crypto');

const COOKIE_NAME = 'sipond_session';
const SESSION_TTL_MS = 12 * 60 * 60 * 1000;

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString('hex');
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return salt + ':' + hash;
}

function verifyPassword(password, stored) {
  if (!stored || typeof stored !== 'string' || stored.indexOf(':') === -1) return false;
  const [salt, hash] = stored.split(':');
  let hashToCompare;
  try {
    hashToCompare = crypto.scryptSync(password, salt, 64).toString('hex');
  } catch (e) {
    return false;
  }
  const a = Buffer.from(hash, 'hex');
  const b = Buffer.from(hashToCompare, 'hex');
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

function getSecret() {
  const s = process.env.SESSION_SECRET;
  if (!s || s.length < 16) {
    throw new Error('SESSION_SECRET belum diisi / terlalu pendek (minimal 16 karakter).');
  }
  return s;
}

function sign(data) {
  return crypto.createHmac('sha256', getSecret()).update(data).digest('base64url');
}

function createToken(username) {
  const body = Buffer.from(JSON.stringify({ u: username, exp: Date.now() + SESSION_TTL_MS })).toString('base64url');
  return body + '.' + sign(body);
}

function readToken(token) {
  if (!token || token.indexOf('.') === -1) return null;
  const [body, sig] = token.split('.');
  const expected = sign(body);
  const a = Buffer.from(sig);
  const b = Buffer.from(expected);
  if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) return null;
  try {
    const payload = JSON.parse(Buffer.from(body, 'base64url').toString('utf8'));
    if (!payload.u || !payload.exp || payload.exp < Date.now()) return null;
    return payload.u;
  } catch (e) {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  (header || '').split(';').forEach(part => {
    const i = part.indexOf('=');
    if (i === -1) return;
    out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  });
  return out;
}

function cookieAttrs() {
  // Secure hanya di Vercel (HTTPS); lokal http://localhost tidak pakai Secure.
  return 'Path=/; HttpOnly; SameSite=Lax' + (process.env.VERCEL ? '; Secure' : '');
}

function setSessionCookie(res, username) {
  res.setHeader('Set-Cookie',
    COOKIE_NAME + '=' + createToken(username) + '; ' + cookieAttrs() + '; Max-Age=' + Math.floor(SESSION_TTL_MS / 1000));
}

function clearSessionCookie(res) {
  res.setHeader('Set-Cookie', COOKIE_NAME + '=; ' + cookieAttrs() + '; Max-Age=0');
}

function getSessionUser(req) {
  return readToken(parseCookies(req.headers.cookie)[COOKIE_NAME]);
}

module.exports = {
  hashPassword, verifyPassword,
  setSessionCookie, clearSessionCookie, getSessionUser
};
