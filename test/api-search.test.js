'use strict';
/** — arama, filtre, sıralama, detay ve hold kabul kriterleri. */
const test = require('node:test');
const assert = require('node:assert/strict');
const { startServer, today, day, firstRoom, book } = require('./helpers');

test('arama ve müsaitlik akışı', async (t) => {
  const h = startServer();
  t.after(() => h.close());
  const ci = day(3), co = day(5);

  await t.test('geçerli arama sonuç döndürür', async () => {
    const r = await h.api('GET', `/api/search?destination=İstanbul&checkin=${ci}&checkout=${co}&adults=2`);
    assert.equal(r.status, 200);
    assert.equal(r.body.ok, true);
    assert.ok(r.body.results.length >= 1);
    assert.equal(r.body.nights, 2);
    assert.ok(r.body.results.every(x => x.fromTotal > 0));
  });

  await t.test('geçmiş tarih alan bazlı hata döndürür, arama çalışmaz', async () => {
    const r = await h.api('GET', `/api/search?destination=İstanbul&checkin=${day(-2)}&checkout=${co}&adults=2`);
    assert.equal(r.status, 400);
    assert.equal(r.body.ok, false);
    assert.ok(r.body.errors.some(e => e.field === 'checkin'));
  });

  await t.test('çıkış <= giriş olduğunda uyarı verir', async () => {
    const r = await h.api('GET', `/api/search?destination=İstanbul&checkin=${day(5)}&checkout=${day(5)}&adults=2`);
    assert.equal(r.status, 400);
    assert.ok(r.body.errors.some(e => e.message.includes('Çıkış tarihi')));
  });

  await t.test('sonuç yoksa alternatif tarih önerilir', async () => {
    const r = await h.api('GET', `/api/search?destination=YokBöyleŞehir&checkin=${ci}&checkout=${co}&adults=2`);
    assert.equal(r.body.results.length, 0);
    assert.ok(Array.isArray(r.body.suggestions));
  });

  await t.test('filtreler AND mantığı ile kesişim döndürür', async () => {
    const all = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2`);
    const filtered = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2&stars=5&amenities=spa,havuz`);
    assert.ok(filtered.body.results.length <= all.body.results.length);
    assert.ok(filtered.body.results.every(x => x.stars === 5 && x.amenities.includes('spa') && x.amenities.includes('havuz')));
  });

  await t.test('fiyat filtresi sonucu daraltır', async () => {
    const r = await h.api('GET', `/api/search?destination=İzmir&checkin=${ci}&checkout=${co}&adults=2&maxPrice=6000`);
    assert.ok(r.body.results.every(x => x.fromTotal <= 6000));
  });

  await t.test('fiyat artan sıralaması doğru çalışır', async () => {
    const r = await h.api('GET', `/api/search?destination=an&checkin=${ci}&checkout=${co}&adults=2&sort=fiyat-artan`);
    const totals = r.body.results.map(x => x.fromTotal);
    assert.deepEqual(totals, [...totals].sort((x, y) => x - y));
  });

  await t.test('puana göre sıralama ve sıralamanın filtreyi bozmaması', async () => {
    const r = await h.api('GET', `/api/search?destination=an&checkin=${ci}&checkout=${co}&adults=2&sort=puan&stars=5`);
    const ratings = r.body.results.map(x => x.rating);
    assert.deepEqual(ratings, [...ratings].sort((x, y) => y - x));
    assert.ok(r.body.results.every(x => x.stars === 5));
  });

  await t.test('detay sayfası oda tiplerini ve politikaları döndürür', async () => {
    const { detail } = await firstRoom(h, { checkin: ci, checkout: co });
    assert.ok(detail.hotel.images.length >= 5);
    assert.ok(detail.hotel.lat && detail.hotel.lng);
    assert.ok(detail.rooms.length >= 1);
    assert.ok(detail.rooms.every(r => r.ratePolicy && r.board));
  });

  await t.test('kapasite üstü misafir sayısında oda pasif gösterilir', async () => {
    const s = await h.api('GET', `/api/search?destination=İstanbul&checkin=${ci}&checkout=${co}&adults=2`);
    const id = s.body.results[0].id;
    const d = await h.api('GET', `/api/hotels/${id}?checkin=${ci}&checkout=${co}&adults=4`);
    const standart = d.body.rooms.find(r => r.name === 'Standart Oda');
    assert.equal(standart.available, false);
    assert.equal(standart.reason, 'kapasite');
  });

  await t.test('stop-sale tanımlı tarihte oda satışta görünmez', async () => {
    const d = await h.api('GET', `/api/hotels/1?checkin=${day(20)}&checkout=${day(21)}&adults=2`);
    assert.ok(d.body.rooms.every(r => !r.available && r.reason === 'stop-sale'));
  });

  await t.test('min stay tanımlı tarihte kısa konaklama engellenir', async () => {
    const short = await h.api('GET', `/api/hotels/1?checkin=${day(25)}&checkout=${day(26)}&adults=2`);
    assert.ok(short.body.rooms.every(r => !r.available && r.reason === 'min-stay'));
    const ok = await h.api('GET', `/api/hotels/1?checkin=${day(25)}&checkout=${day(27)}&adults=2`);
    assert.ok(ok.body.rooms.some(r => r.available));
  });

  await t.test('oda tipi filtresi: tek tip seçilince yalnız o tip fiyatlanır', async () => {
    const hepsi = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2`);
    const suit = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2&roomTypes=Suit`);
    assert.equal(suit.status, 200);
    assert.ok(suit.body.results.length >= 1);
    assert.ok(suit.body.results.every(r => r.cheapestRoomType === 'Suit'));
    assert.ok(suit.body.results.every(r => r.roomTypes.every(t => t === 'Suit')));
    // Suit en pahalı tip olduğundan filtresiz "en düşük fiyat"tan yüksek olmalı
    const filtresizIlk = hepsi.body.results.find(r => r.id === suit.body.results[0].id);
    assert.ok(suit.body.results[0].fromTotal > filtresizIlk.fromTotal);
  });

  await t.test('birden fazla tip seçilince OR mantığı uygulanır', async () => {
    const r = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2&roomTypes=Standart Oda,Suit`);
    assert.ok(r.body.results.every(x => x.roomTypes.every(t => ['Standart Oda', 'Suit'].includes(t))));
    assert.ok(r.body.results.every(x => x.roomTypes.length >= 1));
  });

  await t.test('oda tipi filtresi diğer filtrelerle AND çalışır', async () => {
    const r = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2&roomTypes=Suit&stars=5`);
    assert.ok(r.body.results.every(x => x.stars === 5 && x.cheapestRoomType === 'Suit'));
  });

  await t.test('olmayan oda tipinde sonuç dönmez', async () => {
    const r = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=2&roomTypes=Bungalov`);
    assert.equal(r.body.results.length, 0);
  });

  await t.test('kapasitesi yetmeyen oda tipi filtreye rağmen listelenmez', async () => {
    const r = await h.api('GET', `/api/search?destination=Antalya&checkin=${ci}&checkout=${co}&adults=4&roomTypes=Standart Oda`);
    assert.equal(r.body.results.length, 0);   // Standart Oda 2 yetişkin kapasiteli
  });
});


test('envanter hold mekanizması', async (t) => {
  const h = startServer();
  t.after(() => h.close());
  const ci = day(40), co = day(41);

  await t.test('hold alındığında envanter düşer ve süre bilgisi döner', async () => {
    const { room } = await firstRoom(h, { checkin: ci, checkout: co });
    const r = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: ci, checkout: co });
    assert.equal(r.status, 201);
    assert.equal(r.body.expiresInSeconds, 900);            // 15 dakika
    const inv = h.db.prepare('SELECT held FROM inventory WHERE room_type_id = ? AND date = ?').get(room.id, ci);
    assert.equal(inv.held, 1);
  });

  await t.test('kontenjan tükenince sonraki hold reddedilir (overbooking yok)', async () => {
    const suit = h.db.prepare("SELECT id FROM room_types WHERE hotel_id = 2 AND name = 'Suit'").get().id;
    const a = await h.api('POST', '/api/holds', { roomTypeId: suit, checkin: ci, checkout: co });
    const b = await h.api('POST', '/api/holds', { roomTypeId: suit, checkin: ci, checkout: co });
    const c = await h.api('POST', '/api/holds', { roomTypeId: suit, checkin: ci, checkout: co });
    assert.equal(a.status, 201);
    assert.equal(b.status, 201);                           // Suit kontenjanı 2
    assert.equal(c.status, 409);
    assert.equal(c.body.code, 'kontenjan-yok');
  });

  await t.test('eş zamanlı isteklerde kontenjan aşılmaz', async () => {
    const suit = h.db.prepare("SELECT id FROM room_types WHERE hotel_id = 3 AND name = 'Suit'").get().id;
    const ci2 = day(42), co2 = day(43);
    const results = await Promise.all(Array.from({ length: 6 }, () =>
      h.api('POST', '/api/holds', { roomTypeId: suit, checkin: ci2, checkout: co2 })));
    const ok = results.filter(r => r.status === 201).length;
    assert.equal(ok, 2);
    const inv = h.db.prepare('SELECT quota, sold, held FROM inventory WHERE room_type_id = ? AND date = ?').get(suit, ci2);
    assert.ok(inv.held <= inv.quota);
  });

  await t.test('süresi dolan hold envanteri geri verir', async () => {
    const { room } = await firstRoom(h, { checkin: day(50), checkout: day(51) });
    const hold = await h.api('POST', '/api/holds', { roomTypeId: room.id, checkin: day(50), checkout: day(51) });
    h.db.prepare('UPDATE holds SET expires_at = ? WHERE id = ?').run(Date.now() - 1000, hold.body.holdId);
    const released = require('../src/store').releaseExpiredHolds(h.db);
    assert.equal(released, 1);
    const inv = h.db.prepare('SELECT held FROM inventory WHERE room_type_id = ? AND date = ?').get(room.id, day(50));
    assert.equal(inv.held, 0);
    const check = await h.api('GET', `/api/holds/${hold.body.holdId}`);
    assert.equal(check.status, 410);
  });
});
