'use strict';
const crypto = require('node:crypto');
const R = require('./rules');

function hashPassword(password, salt = crypto.randomBytes(16).toString('hex')) {
  const hash = crypto.scryptSync(password, salt, 64).toString('hex');
  return `scrypt$${salt}$${hash}`;
}

function verifyPassword(password, stored) {
  if (typeof stored !== 'string') return false;
  const [alg, salt, hash] = stored.split('$');
  if (alg !== 'scrypt' || !salt || !hash) return false;
  const candidate = crypto.scryptSync(password, salt, 64).toString('hex');
  const a = Buffer.from(candidate, 'hex');
  const b = Buffer.from(hash, 'hex');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

const token = (bytes = 24) => crypto.randomBytes(bytes).toString('hex');

/** Rezervasyon kodu: DEMO-XXXXXX (global tekil) */
function reservationCode() {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let s = '';
  for (let i = 0; i < 6; i++) s += alphabet[crypto.randomInt(alphabet.length)];
  return 'DEMO-' + s;
}

/** Hatalı giriş denemesi kilidi — 5 deneme / 15 dakika. */
function loginGuard(db) {
  const get = db.prepare('SELECT * FROM login_attempts WHERE email = ?');
  const upsert = db.prepare(
    `INSERT INTO login_attempts (email, fails, locked_until) VALUES (?,?,?)
     ON CONFLICT(email) DO UPDATE SET fails = excluded.fails, locked_until = excluded.locked_until`);

  return {
    status(email, now = Date.now()) {
      const row = get.get(email);
      if (!row) return { locked: false, fails: 0 };
      if (row.locked_until > now) {
        return { locked: true, fails: row.fails, retryInSeconds: Math.ceil((row.locked_until - now) / 1000) };
      }
      return { locked: false, fails: row.locked_until ? 0 : row.fails };
    },
    fail(email, now = Date.now()) {
      const row = get.get(email);
      const fails = (row && row.locked_until <= now ? (row.locked_until ? 0 : row.fails) : row ? row.fails : 0) + 1;
      const locked = fails >= R.MAX_LOGIN_FAILS;
      upsert.run(email, fails, locked ? now + R.LOCK_MINUTES * 60000 : 0);
      return { fails, locked, retryInSeconds: locked ? R.LOCK_MINUTES * 60 : 0 };
    },
    reset(email) { upsert.run(email, 0, 0); },
  };
}

function createSession(db, userId, remember, now = Date.now()) {
  const t = token(32);
  const hours = remember ? R.SESSION_HOURS_REMEMBER : R.SESSION_HOURS;
  db.prepare('INSERT INTO sessions (token, user_id, expires_at) VALUES (?,?,?)')
    .run(t, userId, now + hours * 3600000);
  return { token: t, expiresAt: now + hours * 3600000 };
}

function userFromToken(db, t, now = Date.now()) {
  if (!t) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token = ?').get(t);
  if (!s || s.expires_at < now) return null;
  return db.prepare('SELECT * FROM users WHERE id = ?').get(s.user_id) || null;
}

function dropSessions(db, userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

module.exports = {
  hashPassword, verifyPassword, token, reservationCode,
  loginGuard, createSession, userFromToken, dropSessions,
};
