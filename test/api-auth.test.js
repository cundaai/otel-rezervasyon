'use strict';
/** — kayıt, giriş, kilit, şifre sıfırlama, profil ve KVKK kriterleri. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, day, book, firstRoom } = require('./helpers');

const USER = { email: 'uye@example.com', password: 'Demo1234', name: 'Demo Üye', phone: '+90 555 222 33 44' };

test('üyelik ve profil', async (t) => {
  const h = startServer();
  t.after(() => h.close());
  let token, verifyToken;

  await t.test('şifre politikası ihlali reddedilir', async () => {
    const r = await h.api('POST', '/api/auth/register', { ...USER, password: 'demo' });
    assert.equal(r.status, 400);
    assert.ok(r.body.errors.some(e => e.field === 'password'));
  });

  await t.test('geçerli kayıt doğrulama bağlantısı üretir', async () => {
    const r = await h.api('POST', '/api/auth/register', USER);
    assert.equal(r.status, 201);
    assert.equal(r.body.user.verified, false);
    token = r.body.token;
    verifyToken = r.body.verifyToken;
    const n = await h.api('GET', `/api/notifications?recipient=${USER.email}`);
    assert.ok(n.body.notifications.some(x => (x.subject || '').includes('doğrulayın')));
  });

  await t.test('aynı e-posta ile tekrar kayıt engellenir', async () => {
    const r = await h.api('POST', '/api/auth/register', USER);
    assert.equal(r.status, 409);
    assert.equal(r.body.code, 'e-posta-kullanimda');
  });

  await t.test('doğrulama bağlantısı hesabı aktive eder', async () => {
    const r = await h.api('POST', '/api/auth/verify', { token: verifyToken });
    assert.equal(r.status, 200);
    const me = await h.api('GET', '/api/me', undefined, { authorization: 'Bearer ' + token });
    assert.equal(me.body.user.verified, true);
  });

  await t.test('süresi geçmiş doğrulama bağlantısı yeniden gönderim sunar', async () => {
    const r2 = await h.api('POST', '/api/auth/register', { ...USER, email: 'suresi@example.com' });
    h.db.prepare('UPDATE users SET verify_expires = ? WHERE email = ?').run(Date.now() - 1000, 'suresi@example.com');
    const v = await h.api('POST', '/api/auth/verify', { token: r2.body.verifyToken });
    assert.equal(v.status, 410);
    assert.equal(v.body.canResend, true);
  });

  await t.test('doğru bilgilerle giriş yapılır', async () => {
    const r = await h.api('POST', '/api/auth/login', { email: USER.email, password: USER.password });
    assert.equal(r.status, 200);
    assert.ok(r.body.token);
    token = r.body.token;
  });

  await t.test('beni hatırla oturum süresini uzatır', async () => {
    const kisa = await h.api('POST', '/api/auth/login', { email: USER.email, password: USER.password });
    const uzun = await h.api('POST', '/api/auth/login', { email: USER.email, password: USER.password, remember: true });
    const fark = uzun.body.expiresAt - kisa.body.expiresAt;
    assert.ok(fark > 20 * 24 * 3600000, '30 günlük oturum beklenir');
  });

  await t.test('5 hatalı denemeden sonra hesap 15 dakika kilitlenir', async () => {
    const email = 'kilit@example.com';
    await h.api('POST', '/api/auth/register', { ...USER, email });
    for (let i = 1; i <= 4; i++) {
      const r = await h.api('POST', '/api/auth/login', { email, password: 'Yanlis123' });
      assert.equal(r.status, 401);
      assert.equal(r.body.remainingAttempts, 5 - i);
    }
    const fifth = await h.api('POST', '/api/auth/login', { email, password: 'Yanlis123' });
    assert.equal(fifth.status, 423);
    assert.equal(fifth.body.code, 'hesap-kilitli');

    // Kilit süresince doğru şifre de kabul edilmez
    const locked = await h.api('POST', '/api/auth/login', { email, password: USER.password });
    assert.equal(locked.status, 423);
    assert.ok(locked.body.retryInSeconds > 0 && locked.body.retryInSeconds <= 900);
  });

  await t.test('başarılı girişte hatalı deneme sayacı sıfırlanır', async () => {
    const email = 'sayac@example.com';
    await h.api('POST', '/api/auth/register', { ...USER, email });
    await h.api('POST', '/api/auth/login', { email, password: 'Yanlis123' });
    await h.api('POST', '/api/auth/login', { email, password: USER.password });
    const r = await h.api('POST', '/api/auth/login', { email, password: 'Yanlis123' });
    assert.equal(r.body.remainingAttempts, 4);
  });

  await t.test('çıkış sonrası token geçersiz olur', async () => {
    const login = await h.api('POST', '/api/auth/login', { email: USER.email, password: USER.password });
    await h.api('POST', '/api/auth/logout', {}, { authorization: 'Bearer ' + login.body.token });
    const me = await h.api('GET', '/api/me', undefined, { authorization: 'Bearer ' + login.body.token });
    assert.equal(me.status, 401);
  });

  await t.test('şifre sıfırlama linki tek kullanımlıktır ve oturumları kapatır', async () => {
    const email = 'sifirla@example.com';
    const reg = await h.api('POST', '/api/auth/register', { ...USER, email });
    const forgot = await h.api('POST', '/api/auth/forgot', { email });
    const resetToken = forgot.body.resetToken;

    const weak = await h.api('POST', '/api/auth/reset', { token: resetToken, password: 'zayif' });
    assert.equal(weak.status, 400);

    const ok = await h.api('POST', '/api/auth/reset', { token: resetToken, password: 'YeniSifre1' });
    assert.equal(ok.status, 200);

    const reuse = await h.api('POST', '/api/auth/reset', { token: resetToken, password: 'BaskaSifre1' });
    assert.equal(reuse.status, 400);

    const oldSession = await h.api('GET', '/api/me', undefined, { authorization: 'Bearer ' + reg.body.token });
    assert.equal(oldSession.status, 401, 'şifre değişiminde tüm oturumlar kapanmalı');

    const login = await h.api('POST', '/api/auth/login', { email, password: 'YeniSifre1' });
    assert.equal(login.status, 200);
  });

  await t.test('bilinmeyen e-posta için de aynı yanıt döner', async () => {
    const r = await h.api('POST', '/api/auth/forgot', { email: 'yok@example.com' });
    assert.equal(r.status, 200);
    assert.equal(r.body.sent, true);
    assert.equal(r.body.resetToken, undefined);
  });

  await t.test('profil güncellenir ve pazarlama izni yönetilir', async () => {
    const login = await h.api('POST', '/api/auth/login', { email: USER.email, password: USER.password });
    const t2 = login.body.token;
    const r = await h.api('PATCH', '/api/me', { name: 'Güncel Ad', phone: '+90 555 999 88 77', lang: 'en', currency: 'EUR', marketingOptIn: true },
      { authorization: 'Bearer ' + t2 });
    assert.equal(r.status, 200);
    assert.equal(r.body.user.name, 'Güncel Ad');
    assert.equal(r.body.user.marketingOptIn, true);

    const bad = await h.api('PATCH', '/api/me', { phone: '123' }, { authorization: 'Bearer ' + t2 });
    assert.equal(bad.status, 400);
  });

  await t.test('yetkisiz istek 401 döner', async () => {
    assert.equal((await h.api('GET', '/api/me')).status, 401);
    assert.equal((await h.api('GET', '/api/me/reservations')).status, 401);
  });
});

test('rezervasyon geçmişi ve hesap silme', async (t) => {
  const h = startServer();
  t.after(() => h.close());

  const email = 'gecmis@example.com';
  const reg = await h.api('POST', '/api/auth/register', { ...USER, email });
  const token = reg.body.token;

  const ci = day(45), co = day(47);
  const { room } = await firstRoom(h, { checkin: ci, checkout: co });
  const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co, token });

  await t.test('rezervasyonlar gelecek/geçmiş olarak ayrılır', async () => {
    const list = await h.api('GET', '/api/me/reservations', undefined, { authorization: 'Bearer ' + token });
    assert.equal(list.status, 200);
    assert.equal(list.body.upcoming.length, 1);
    assert.equal(list.body.upcoming[0].code, r.body.reservation.code);
    assert.equal(list.body.past.length, 0);
  });

  await t.test('aktif rezervasyonu olan hesap silinemez', async () => {
    const del = await h.api('POST', '/api/me/delete', {}, { authorization: 'Bearer ' + token });
    assert.equal(del.status, 409);
    assert.equal(del.body.code, 'aktif-rezervasyon');
  });

  await t.test('iptal edilen rezervasyon geçmişe düşer', async () => {
    await h.api('POST', `/api/reservations/${r.body.reservation.code}/cancel`, { email: 'demo@example.com' });
    const list = await h.api('GET', '/api/me/reservations', undefined, { authorization: 'Bearer ' + token });
    assert.equal(list.body.upcoming.length, 0);
    assert.equal(list.body.past[0].status, 'iptal');
  });

  await t.test('aktif rezervasyon kalmayınca silme talebi 30 gün geri alınabilir şekilde alınır', async () => {
    const del = await h.api('POST', '/api/me/delete', {}, { authorization: 'Bearer ' + token });
    assert.equal(del.status, 202);
    assert.ok(del.body.revocableUntil > Date.now() + 29 * 86400000);
  });
});
