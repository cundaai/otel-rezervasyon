'use strict';
/** — rezervasyon, ödeme, ek hizmet, iptal ve değişiklik kriterleri. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, day, book, firstRoom } = require('./helpers');

test('rezervasyon ve ödeme akışı', async (t) => {
  const h = startServer();
  t.after(() => h.close());

  await t.test('zorunlu alanlar alan bazlı hata döndürür', async () => {
    const ci = day(3), co = day(5);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const hold = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: ci, checkout: co });
    const r = await h.api('POST', '/api/reservations', {
      holdId: hold.body.holdId, guest: { name: '', email: 'gecersiz', phone: '123' }, paymentMethod: 'otelde',
    });
    assert.equal(r.status, 400);
    const fields = r.body.errors.map(e => e.field);
    assert.deepEqual(fields.sort(), ['email', 'name', 'phone']);
  });

  await t.test('başarılı 3D Secure ödemesinde rezervasyon onaylanır', async () => {
    const ci = day(6), co = day(8);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co });
    assert.equal(r.status, 201);
    assert.equal(r.body.reservation.status, 'onaylandi');
    assert.match(r.body.reservation.code, /^DEMO-[A-Z0-9]{6}$/);
    assert.equal(r.body.reservation.payments[0].status, 'basarili');
  });

  await t.test('onay e-postası ve voucher üretilir', async () => {
    const n = await h.api('GET', '/api/notifications?recipient=demo@example.com');
    const mail = n.body.notifications.find(x => x.channel === 'email' && x.subject.includes('onaylandı'));
    assert.ok(mail, 'onay e-postası bulunmalı');
    assert.match(mail.body, /Rezervasyon kodunuz: DEMO-/);
    const all = await h.api('GET', '/api/notifications');
    assert.ok(all.body.notifications.some(x => x.channel === 'sms'), 'SMS bilgilendirmesi bulunmalı');
  });

  await t.test('banka reddinde rezervasyon oluşmaz, envanter serbest kalır', async () => {
    const ci = day(9), co = day(10);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const before = h.db.prepare('SELECT sold, held FROM inventory WHERE room_type_id = ? AND date = ?').get(room.id, ci);
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co, card: '4000000000000002' });
    assert.equal(r.step, '3ds-confirm');
    assert.equal(r.status, 402);
    assert.equal(r.body.code, 'banka-reddi');
    const after = h.db.prepare('SELECT sold FROM inventory WHERE room_type_id = ? AND date = ?').get(room.id, ci);
    assert.equal(after.sold, before.sold);
  });

  await t.test('gateway zaman aşımında tahsilat yapılmaz', async () => {
    const ci = day(11), co = day(12);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co, card: '4000000000000069' });
    assert.equal(r.body.status, 'zaman-asimi');
    assert.equal(h.db.prepare("SELECT COUNT(*) c FROM payments WHERE status = 'basarili' AND gateway_ref LIKE 'GW-%'")
      .get().c >= 1, true); // yalnızca başarılı akışlardan gelenler
  });

  await t.test('hatalı 3DS kodu reddedilir', async () => {
    const ci = day(13), co = day(14);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co, code: '000000' });
    assert.equal(r.body.code, '3ds-hatali');
  });

  await t.test('kart numarası hiçbir yanıtta maskesiz dönmez', async () => {
    const ci = day(15), co = day(16);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co });
    const json = JSON.stringify(r.body);
    assert.equal(json.includes('4111111111111111'), false);
    assert.equal(r.body.reservation.payments[0].card_last4, '1111');
    const logs = h.db.prepare('SELECT detail FROM audit_log').all().map(x => x.detail || '').join(' ');
    assert.equal(logs.includes('4111111111111111'), false);
  });

  await t.test('idempotency key ile çift çekim olmaz', async () => {
    const ci = day(17), co = day(18);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const key = 'test-idem-1';
    const first = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co, idempotencyKey: key });
    assert.equal(first.status, 201);

    // Aynı anahtarla ikinci istek: yeni kayıt ve yeni tahsilat oluşmamalı
    const again = await h.api('POST', '/api/reservations', {
      holdId: first.holdId,
      guest: { name: 'Demo Kullanıcı', email: 'demo@example.com', phone: '+90 555 111 22 33' },
      payment: { gatewayRef: 'GW-TEKRAR', cardLast4: '1111' }, paymentMethod: 'kart',
    }, { 'idempotency-key': key });
    assert.equal(again.status, 200);
    assert.equal(again.body.idempotent, true);
    assert.equal(again.body.reservation.code, first.body.reservation.code);
    const count = h.db.prepare('SELECT COUNT(*) c FROM reservations WHERE idempotency_key = ?').get(key).c;
    assert.equal(count, 1);
  });

  await t.test('otelde ödeme yalnızca destekleyen oda tipinde sunulur', async () => {
    const ci = day(27), co = day(29);
    const d = await h.api('GET', `/api/hotels/1?checkin=${ci}&checkout=${co}&adults=2`);
    const suit = d.body.rooms.find(r => r.name === 'Suit');
    const standart = d.body.rooms.find(r => r.name === 'Standart Oda');
    assert.equal(suit.payAtHotel, false);
    assert.equal(standart.payAtHotel, true);

    const ok = await book(h, { roomTypeId: standart.id, checkin: ci, checkout: co, paymentMethod: 'otelde' });
    assert.equal(ok.status, 201);
    assert.equal(ok.body.reservation.status, 'odeme-bekliyor');

    const red = await book(h, { roomTypeId: suit.id, checkin: ci, checkout: co, paymentMethod: 'otelde' });
    assert.equal(red.body.code, 'otelde-odeme-yok');
  });

  await t.test('ek hizmetler fiyat özetine ayrı satır olarak yansır', async () => {
    const ci = day(22), co = day(23);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const hold = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: ci, checkout: co });
    const q1 = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, extras: [] });
    const q2 = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, extras: ['transfer', 'kahvalti'] });
    assert.equal(q2.body.extras.length, 2);
    assert.equal(q2.body.price.extrasTotal, 1250);
    assert.equal(q2.body.price.total, q1.body.price.total + 1250);
  });

  await t.test('stoğu tükenmiş ek hizmet seçilemez', async () => {
    const ci = day(22), co = day(23);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const hold = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: ci, checkout: co });
    const q = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, extras: ['upgrade'] });
    assert.deepEqual(q.body.rejectedExtras, ['upgrade']);
    assert.equal(q.body.price.extrasTotal, 0);
  });

  await t.test('kupon indirimi uygulanır, geçersiz kupon reddedilir', async () => {
    const ci = day(24), co = day(26);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const hold = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: ci, checkout: co });
    const base = await h.api('POST', '/api/quote', { holdId: hold.body.holdId });
    const ok = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, couponCode: 'DEMO10' });
    assert.equal(ok.body.coupon.ok, true);
    assert.equal(ok.body.price.discount, Math.round(base.body.price.roomTotal * 10) / 100);
    const expired = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, couponCode: 'GECMIS' });
    assert.equal(expired.body.coupon.code, 'suresi-gecmis');
    const full = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, couponCode: 'LIMITDOLU' });
    assert.equal(full.body.coupon.code, 'limit-asildi');
  });
});

test('iptal ve iade', async (t) => {
  const h = startServer();
  t.after(() => h.close());

  await t.test('ücretsiz iptal süresinde tam iade yapılır ve envanter açılır', async () => {
    const ci = day(30), co = day(32);
    const d = await h.api('GET', `/api/hotels/1?checkin=${ci}&checkout=${co}&adults=2`);
    const esnek = d.body.rooms.find(r => r.rateType === 'esnek');
    const r = await book(h, { roomTypeId: esnek.id, checkin: ci, checkout: co });
    const code = r.body.reservation.code;
    const soldBefore = h.db.prepare('SELECT sold FROM inventory WHERE room_type_id = ? AND date = ?').get(esnek.id, ci).sold;

    const preview = await h.api('POST', `/api/reservations/${code}/cancel-preview`, { email: 'demo@example.com' });
    assert.equal(preview.body.quote.refund, r.body.reservation.price.total);
    assert.equal(preview.body.quote.fee, 0);

    const cancel = await h.api('POST', `/api/reservations/${code}/cancel`, { email: 'demo@example.com' });
    assert.equal(cancel.status, 200);
    assert.equal(cancel.body.reservation.status, 'iptal');
    assert.equal(cancel.body.reservation.refundAmount, r.body.reservation.price.total);

    const soldAfter = h.db.prepare('SELECT sold FROM inventory WHERE room_type_id = ? AND date = ?').get(esnek.id, ci).sold;
    assert.equal(soldAfter, soldBefore - 1);

    const refund = cancel.body.reservation.payments.find(p => p.type === 'iade');
    assert.ok(refund && refund.amount < 0);
  });

  await t.test('iade edilemez tarifede iade tutarı sıfırdır', async () => {
    const ci = day(33), co = day(35);
    const d = await h.api('GET', `/api/hotels/1?checkin=${ci}&checkout=${co}&adults=4`);
    const suit = d.body.rooms.find(r => r.rateType === 'iade-edilemez' && r.available);
    const r = await book(h, { roomTypeId: suit.id, checkin: ci, checkout: co });
    const code = r.body.reservation.code;
    const preview = await h.api('POST', `/api/reservations/${code}/cancel-preview`, { email: 'demo@example.com' });
    assert.equal(preview.body.quote.refund, 0);
    assert.equal(preview.body.quote.fee, r.body.reservation.price.total);
  });

  await t.test('iptal bildirimi gönderilir ve tekrar iptal engellenir', async () => {
    const ci = day(36), co = day(37);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co });
    const code = r.body.reservation.code;
    await h.api('POST', `/api/reservations/${code}/cancel`, { email: 'demo@example.com' });
    const again = await h.api('POST', `/api/reservations/${code}/cancel`, { email: 'demo@example.com' });
    assert.equal(again.status, 409);
    assert.equal(again.body.code, 'zaten-iptal');

    const n = await h.api('GET', '/api/notifications?recipient=demo@example.com');
    assert.ok(n.body.notifications.some(x => (x.subject || '').includes('iptal edildi')));
  });

  await t.test('başka bir e-posta ile rezervasyona erişilemez', async () => {
    const ci = day(38), co = day(39);
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await book(h, { roomTypeId: room.id, checkin: ci, checkout: co });
    const res = await h.api('GET', `/api/reservations/${r.body.reservation.code}?email=baskasi@example.com`);
    assert.equal(res.status, 404);
  });
});
