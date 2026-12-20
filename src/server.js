'use strict';
/**
 * HTTP katmanı — Node yerleşik http modülü, harici bağımlılık yok.
 */
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const { URL } = require('node:url');

const dbModule = require('./db');
const R = require('./rules');
const auth = require('./auth');
const store = require('./store');
const payments = require('./payments');

const PUBLIC_DIR = path.join(__dirname, '..', 'public');
const MIME = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json; charset=utf-8',
  '.ico': 'image/x-icon', '.png': 'image/png',
};

function todayISO() { return new Date().toISOString().slice(0, 10); }

function send(res, status, body, headers = {}) {
  const payload = typeof body === 'string' || Buffer.isBuffer(body) ? body : JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
    ...headers,
  });
  res.end(payload);
}

function readBody(req, limit = 256 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > limit) { reject(new Error('govde-cok-buyuk')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => {
      if (!chunks.length) return resolve({});
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch { reject(new Error('gecersiz-json')); }
    });
    req.on('error', reject);
  });
}

function bearer(req) {
  const h = req.headers.authorization || '';
  return h.startsWith('Bearer ') ? h.slice(7) : null;
}

function publicUser(u) {
  if (!u) return null;
  return {
    id: u.id, email: u.email, name: u.name, phone: u.phone, lang: u.lang,
    currency: u.currency, marketingOptIn: !!u.marketing_opt_in, verified: !!u.verified,
    deleteRequestedAt: u.delete_requested_at,
  };
}

function serveStatic(req, res, pathname) {
  const rel = pathname === '/' ? 'index.html' : pathname.replace(/^\/+/, '');
  const file = path.join(PUBLIC_DIR, rel);
  if (!file.startsWith(PUBLIC_DIR)) return send(res, 403, { error: 'yasak' });
  fs.readFile(file, (err, data) => {
    if (err) {
      // SPA geri dönüşü
      fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
        if (e2) return send(res, 404, { error: 'bulunamadi' });
        res.writeHead(200, { 'content-type': MIME['.html'] });
        res.end(html);
      });
      return;
    }
    res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
    res.end(data);
  });
}

function createApp(db) {
  const guard = auth.loginGuard(db);

  const routes = [];
  const route = (method, pattern, handler) => {
    const keys = [];
    const rx = new RegExp('^' + pattern.replace(/:[a-zA-Z]+/g, m => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    routes.push({ method, rx, keys, handler });
  };

  /* ---------------------------------- sağlık ---------------------------------- */
  route('GET', '/api/health', async () => ({
    status: 200, body: { status: 'ok', time: new Date().toISOString(), version: require('../package.json').version },
  }));

  /* ---------------------------------- arama ----------------------------------- */
  route('GET', '/api/search', async (ctx) => {
    const q = ctx.url.searchParams;
    const arr = k => (q.get(k) ? q.get(k).split(',').filter(Boolean) : []);
    const params = {
      destination: q.get('destination'),
      checkin: q.get('checkin'),
      checkout: q.get('checkout'),
      adults: q.get('adults') ? Number(q.get('adults')) : 2,
      children: q.get('children') ? Number(q.get('children')) : 0,
      sort: q.get('sort') || 'onerilen',
      filters: {
        minPrice: q.get('minPrice') ? Number(q.get('minPrice')) : null,
        maxPrice: q.get('maxPrice') ? Number(q.get('maxPrice')) : null,
        minRating: q.get('minRating') ? Number(q.get('minRating')) : null,
        stars: arr('stars'),
        boards: arr('boards'),
        roomTypes: arr('roomTypes'),
        amenities: arr('amenities'),
      },
    };
    const out = store.search(db, params, todayISO());
    return out.ok ? { status: 200, body: out } : { status: 400, body: out };
  });

  route('GET', '/api/hotels/:id', async (ctx) => {
    const q = ctx.url.searchParams;
    const out = store.hotelDetail(db, Number(ctx.params.id), {
      checkin: q.get('checkin'), checkout: q.get('checkout'),
      adults: q.get('adults') ? Number(q.get('adults')) : 2,
      children: q.get('children') ? Number(q.get('children')) : 0,
    }, todayISO());
    if (!out.ok) return { status: out.code === 'bulunamadi' ? 404 : 400, body: out };
    return { status: 200, body: out };
  });

  /* ---------------------------------- hold ------------------------------------ */
  route('POST', '/api/holds', async (ctx) => {
    const { roomTypeId, checkin, checkout } = ctx.body;
    if (!roomTypeId || !R.isDate(checkin) || !R.isDate(checkout)) {
      return { status: 400, body: { ok: false, code: 'dogrulama', message: 'Oda ve tarih bilgisi zorunludur.' } };
    }
    const out = store.createHold(db, { roomTypeId: Number(roomTypeId), checkin, checkout }, todayISO());
    return { status: out.ok ? 201 : 409, body: out };
  });

  route('GET', '/api/holds/:id', async (ctx) => {
    const out = store.getHold(db, ctx.params.id);
    return { status: out.ok ? 200 : 410, body: out.ok ? { ok: true, hold: { id: out.hold.id, expiresAt: out.hold.expires_at } } : out };
  });

  route('POST', '/api/quote', async (ctx) => {
    const out = store.quote(db, {
      holdId: ctx.body.holdId, extras: ctx.body.extras || [], couponCode: ctx.body.couponCode || null,
    }, todayISO());
    return { status: out.ok ? 200 : 410, body: out };
  });

  /* --------------------------------- ödeme ------------------------------------ */
  route('POST', '/api/payments/3ds/start', async (ctx) => {
    const out = payments.startPayment({
      cardNumber: ctx.body.cardNumber, holder: ctx.body.holder, expiry: ctx.body.expiry,
      cvv: ctx.body.cvv, amount: Number(ctx.body.amount || 0), reservationId: null,
    });
    return { status: out.ok ? 200 : 400, body: out };
  });

  route('POST', '/api/payments/3ds/confirm', async (ctx) => {
    const out = payments.confirmPayment({ challengeId: ctx.body.challengeId, code: ctx.body.code });
    return { status: out.ok ? 200 : 402, body: out };
  });

  /* ------------------------------ rezervasyon --------------------------------- */
  route('POST', '/api/reservations', async (ctx) => {
    const user = auth.userFromToken(db, bearer(ctx.req));
    const out = store.createReservation(db, {
      holdId: ctx.body.holdId,
      guest: ctx.body.guest,
      extras: ctx.body.extras || [],
      couponCode: ctx.body.couponCode || null,
      paymentMethod: ctx.body.paymentMethod || 'kart',
      payment: ctx.body.payment || null,
      adults: Number(ctx.body.adults || 1),
      children: Number(ctx.body.children || 0),
      userId: user ? user.id : null,
      idempotencyKey: ctx.req.headers['idempotency-key'] || ctx.body.idempotencyKey || null,
    }, todayISO());
    if (!out.ok) {
      const status = out.code === 'dogrulama' ? 400 : out.code && out.code.startsWith('hold') ? 410 : 409;
      return { status, body: out };
    }
    return { status: out.idempotent ? 200 : 201, body: out };
  });

  route('GET', '/api/reservations/:code', async (ctx) => {
    const email = ctx.url.searchParams.get('email');
    const row = store.findReservation(db, ctx.params.code, email);
    if (!row) return { status: 404, body: { ok: false, code: 'bulunamadi', message: 'Rezervasyon bulunamadı.' } };
    return { status: 200, body: { ok: true, reservation: store.publicReservation(db, row) } };
  });

  route('POST', '/api/reservations/:code/cancel-preview', async (ctx) => {
    const row = store.findReservation(db, ctx.params.code, ctx.body.email);
    if (!row) return { status: 404, body: { ok: false, code: 'bulunamadi' } };
    return { status: 200, body: { ok: true, quote: store.cancellationPreview(db, row) } };
  });

  route('POST', '/api/reservations/:code/cancel', async (ctx) => {
    const row = store.findReservation(db, ctx.params.code, ctx.body.email);
    if (!row) return { status: 404, body: { ok: false, code: 'bulunamadi' } };
    const out = store.cancelReservation(db, row);
    return { status: out.ok ? 200 : 409, body: out };
  });

  /* ---------------------------------- auth ------------------------------------ */
  route('POST', '/api/auth/register', async (ctx) => {
    const { email, password, name, phone } = ctx.body;
    const errors = [];
    if (!R.validateEmail(email)) errors.push({ field: 'email', message: 'Geçerli bir e-posta giriniz.' });
    const pw = R.validatePassword(password);
    if (!pw.ok) errors.push({ field: 'password', message: pw.errors.join(' ') });
    if (errors.length) return { status: 400, body: { ok: false, code: 'dogrulama', errors } };

    const exists = db.prepare('SELECT id FROM users WHERE email = ?').get(String(email).toLowerCase());
    if (exists) {
      return { status: 409, body: { ok: false, code: 'e-posta-kullanimda', message: 'Bu e-posta kullanımda.' } };
    }
    const now = Date.now();
    const verifyToken = auth.token(16);
    const info = db.prepare(
      `INSERT INTO users (email, password_hash, name, phone, verified, verify_token, verify_expires, created_at)
       VALUES (?,?,?,?,0,?,?,?)`
    ).run(String(email).toLowerCase(), auth.hashPassword(password), name || null, phone || null,
      verifyToken, now + 24 * 3600000, now);
    store.notify(db, 'email', email, 'Hesabınızı doğrulayın',
      `Doğrulama bağlantınız: /dogrula?token=${verifyToken} (24 saat geçerli)`);
    const user = db.prepare('SELECT * FROM users WHERE id = ?').get(Number(info.lastInsertRowid));
    const session = auth.createSession(db, user.id, false);
    return { status: 201, body: { ok: true, user: publicUser(user), token: session.token, verifyToken } };
  });

  route('POST', '/api/auth/verify', async (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE verify_token = ?').get(ctx.body.token || '');
    if (!u) return { status: 400, body: { ok: false, code: 'gecersiz-token', message: 'Doğrulama bağlantısı geçersiz.' } };
    if (u.verify_expires < Date.now()) {
      return { status: 410, body: { ok: false, code: 'suresi-doldu', message: 'Doğrulama bağlantısının süresi doldu.', canResend: true } };
    }
    db.prepare('UPDATE users SET verified = 1, verify_token = NULL WHERE id = ?').run(u.id);
    return { status: 200, body: { ok: true } };
  });

  route('POST', '/api/auth/login', async (ctx) => {
    const email = String(ctx.body.email || '').toLowerCase();
    const status = guard.status(email);
    if (status.locked) {
      return { status: 423, body: {
        ok: false, code: 'hesap-kilitli',
        message: `Çok fazla hatalı deneme. Hesabınız ${Math.ceil(status.retryInSeconds / 60)} dakika kilitlendi.`,
        retryInSeconds: status.retryInSeconds } };
    }
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    if (!u || !auth.verifyPassword(String(ctx.body.password || ''), u.password_hash)) {
      const f = guard.fail(email);
      return { status: f.locked ? 423 : 401, body: {
        ok: false, code: f.locked ? 'hesap-kilitli' : 'kimlik-hatasi',
        message: f.locked
          ? `Çok fazla hatalı deneme. Hesabınız ${R.LOCK_MINUTES} dakika kilitlendi.`
          : 'E-posta veya şifre hatalı.',
        remainingAttempts: Math.max(R.MAX_LOGIN_FAILS - f.fails, 0) } };
    }
    guard.reset(email);
    const session = auth.createSession(db, u.id, !!ctx.body.remember);
    return { status: 200, body: { ok: true, user: publicUser(u), token: session.token, expiresAt: session.expiresAt } };
  });

  route('POST', '/api/auth/logout', async (ctx) => {
    const t = bearer(ctx.req);
    if (t) db.prepare('DELETE FROM sessions WHERE token = ?').run(t);
    return { status: 200, body: { ok: true } };
  });

  route('POST', '/api/auth/forgot', async (ctx) => {
    const email = String(ctx.body.email || '').toLowerCase();
    const u = db.prepare('SELECT * FROM users WHERE email = ?').get(email);
    // Kullanıcı numaralandırmasını engellemek için yanıt her durumda aynıdır.
    if (u) {
      const t = auth.token(16);
      db.prepare('UPDATE users SET reset_token = ?, reset_expires = ? WHERE id = ?').run(t, Date.now() + 3600000, u.id);
      store.notify(db, 'email', email, 'Şifre sıfırlama', `Sıfırlama bağlantınız: /sifre?token=${t} (1 saat geçerli)`);
      return { status: 200, body: { ok: true, sent: true, resetToken: t } };
    }
    return { status: 200, body: { ok: true, sent: true } };
  });

  route('POST', '/api/auth/reset', async (ctx) => {
    const u = db.prepare('SELECT * FROM users WHERE reset_token = ?').get(ctx.body.token || '');
    if (!u) return { status: 400, body: { ok: false, code: 'gecersiz-token', message: 'Sıfırlama bağlantısı geçersiz veya kullanılmış.' } };
    if (u.reset_expires < Date.now()) {
      return { status: 410, body: { ok: false, code: 'suresi-doldu', message: 'Sıfırlama bağlantısının süresi doldu.' } };
    }
    const pw = R.validatePassword(ctx.body.password);
    if (!pw.ok) return { status: 400, body: { ok: false, code: 'dogrulama', errors: pw.errors } };
    db.prepare('UPDATE users SET password_hash = ?, reset_token = NULL, reset_expires = NULL WHERE id = ?')
      .run(auth.hashPassword(ctx.body.password), u.id);
    auth.dropSessions(db, u.id);   // tüm aktif oturumlar sonlandırılır
    return { status: 200, body: { ok: true } };
  });

  /* ---------------------------------- profil ---------------------------------- */
  const requireUser = (ctx) => auth.userFromToken(db, bearer(ctx.req));

  route('GET', '/api/me', async (ctx) => {
    const u = requireUser(ctx);
    if (!u) return { status: 401, body: { ok: false, code: 'yetkisiz' } };
    return { status: 200, body: { ok: true, user: publicUser(u) } };
  });

  route('PATCH', '/api/me', async (ctx) => {
    const u = requireUser(ctx);
    if (!u) return { status: 401, body: { ok: false, code: 'yetkisiz' } };
    const { name, phone, lang, currency, marketingOptIn } = ctx.body;
    if (phone != null && !R.validatePhone(phone)) {
      return { status: 400, body: { ok: false, code: 'dogrulama', errors: [{ field: 'phone', message: 'Geçerli bir telefon giriniz.' }] } };
    }
    db.prepare('UPDATE users SET name = ?, phone = ?, lang = ?, currency = ?, marketing_opt_in = ? WHERE id = ?')
      .run(name ?? u.name, phone ?? u.phone, lang ?? u.lang, currency ?? u.currency,
        marketingOptIn == null ? u.marketing_opt_in : (marketingOptIn ? 1 : 0), u.id);
    const fresh = db.prepare('SELECT * FROM users WHERE id = ?').get(u.id);
    return { status: 200, body: { ok: true, user: publicUser(fresh) } };
  });

  route('GET', '/api/me/reservations', async (ctx) => {
    const u = requireUser(ctx);
    if (!u) return { status: 401, body: { ok: false, code: 'yetkisiz' } };
    const all = store.listUserReservations(db, u.id);
    const today = todayISO();
    return { status: 200, body: {
      ok: true,
      upcoming: all.filter(r => r.checkin >= today && r.status !== 'iptal'),
      past: all.filter(r => r.checkin < today || r.status === 'iptal'),
    } };
  });

  route('POST', '/api/me/delete', async (ctx) => {
    const u = requireUser(ctx);
    if (!u) return { status: 401, body: { ok: false, code: 'yetkisiz' } };
    const today = todayISO();
    const active = db.prepare(
      "SELECT COUNT(*) c FROM reservations WHERE user_id = ? AND status IN ('onaylandi','odeme-bekliyor') AND checkout >= ?"
    ).get(u.id, today).c;
    if (active > 0) {
      return { status: 409, body: { ok: false, code: 'aktif-rezervasyon',
        message: 'Aktif rezervasyonunuz olduğu için hesabınız silinemiyor.', activeReservations: active } };
    }
    db.prepare('UPDATE users SET delete_requested_at = ? WHERE id = ?').run(Date.now(), u.id);
    store.audit(db, u.email, 'hesap-silme-talebi', String(u.id));
    return { status: 202, body: { ok: true, message: 'Hesap silme talebiniz alındı. 30 gün içinde geri alabilirsiniz.',
      revocableUntil: Date.now() + 30 * 86400000 } };
  });

  /* ------------------------- demo: bildirim gelen kutusu ---------------------- */
  route('GET', '/api/notifications', async (ctx) => {
    const to = ctx.url.searchParams.get('recipient');
    const rows = to
      ? db.prepare('SELECT * FROM notifications WHERE recipient = ? ORDER BY id DESC LIMIT 50').all(to)
      : db.prepare('SELECT * FROM notifications ORDER BY id DESC LIMIT 50').all();
    return { status: 200, body: { ok: true, notifications: rows } };
  });

  async function handle(req, res) {
    const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
    if (!url.pathname.startsWith('/api/')) return serveStatic(req, res, url.pathname);

    for (const r of routes) {
      if (r.method !== req.method) continue;
      const m = url.pathname.match(r.rx);
      if (!m) continue;
      const params = Object.fromEntries(r.keys.map((k, i) => [k, decodeURIComponent(m[i + 1])]));
      let body = {};
      if (req.method !== 'GET' && req.method !== 'DELETE') {
        try { body = await readBody(req); }
        catch (e) { return send(res, 400, { ok: false, code: e.message }); }
      }
      try {
        const out = await r.handler({ req, res, url, params, body });
        return send(res, out.status, out.body);
      } catch (e) {
        console.error('[hata]', url.pathname, e.message);
        return send(res, 500, { ok: false, code: 'sunucu-hatasi', message: 'Beklenmeyen bir hata oluştu.' });
      }
    }
    return send(res, 404, { ok: false, code: 'bulunamadi' });
  }

  return handle;
}

function createServer(db = dbModule.open()) {
  const handle = createApp(db);
  const server = http.createServer((req, res) => { handle(req, res); });
  // Süresi dolan hold'ları periyodik temizle
  const timer = setInterval(() => { try { store.releaseExpiredHolds(db); } catch { /* yoksay */ } }, 30000);
  timer.unref();
  server.on('close', () => clearInterval(timer));
  return server;
}

if (require.main === module) {
  const port = Number(process.env.PORT || 3000);
  createServer().listen(port, '0.0.0.0', () => {
    console.log(`Otel rezervasyon demo API: http://0.0.0.0:${port}`);
  });
}

module.exports = { createServer, createApp };
