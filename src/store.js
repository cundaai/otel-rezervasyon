'use strict';
/**
 * Veri erişim katmanı: arama, müsaitlik/hold, rezervasyon yaşam döngüsü.
 * Envanter işlemleri tek bir SQLite transaction'ı içinde yapılır; eş zamanlı
 * taleplerde overbooking oluşmaz.
 */
const R = require('./rules');
const { EXTRAS } = require('./db');
const auth = require('./auth');

function tx(db, fn) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const out = fn();
    db.exec('COMMIT');
    return out;
  } catch (e) {
    try { db.exec('ROLLBACK'); } catch { /* yoksay */ }
    throw e;
  }
}

function audit(db, actor, action, object, detail) {
  db.prepare('INSERT INTO audit_log (actor, action, object, detail, created_at) VALUES (?,?,?,?,?)')
    .run(actor || 'anonim', action, object || null, detail ? JSON.stringify(detail) : null, Date.now());
}

function notify(db, channel, recipient, subject, body, code) {
  db.prepare('INSERT INTO notifications (channel, recipient, subject, body, reservation_code, created_at) VALUES (?,?,?,?,?,?)')
    .run(channel, recipient, subject, body, code || null, Date.now());
}

/** Süresi dolan hold kayıtlarını serbest bırakır (BR-15). */
function releaseExpiredHolds(db, now = Date.now()) {
  const expired = db.prepare("SELECT * FROM holds WHERE status = 'active' AND expires_at <= ?").all(now);
  if (!expired.length) return 0;
  tx(db, () => {
    const release = db.prepare('UPDATE inventory SET held = MAX(held - 1, 0) WHERE room_type_id = ? AND date = ?');
    const close = db.prepare("UPDATE holds SET status = 'expired' WHERE id = ?");
    for (const h of expired) {
      for (const d of R.nightsOf(h.checkin, h.checkout)) release.run(h.room_type_id, d);
      close.run(h.id);
      audit(db, 'sistem', 'hold-suresi-doldu', h.id, { room_type_id: h.room_type_id });
    }
  });
  return expired.length;
}

function inventoryRows(db, roomTypeId, nights) {
  const q = db.prepare('SELECT * FROM inventory WHERE room_type_id = ? AND date = ?');
  const rows = [];
  for (const d of nights) {
    const r = q.get(roomTypeId, d);
    if (r) rows.push(r);
  }
  return rows;
}

function roomOffer(db, room, nights) {
  const rows = inventoryRows(db, room.id, nights);
  const stay = R.evaluateStay(rows, nights);
  const price = R.priceSummary({ roomTotal: stay.roomTotal });
  return {
    id: room.id,
    name: room.name,
    board: room.board,
    rateType: room.rate_type,
    ratePolicy: (R.RATE_POLICY[room.rate_type] || {}).label,
    payAtHotel: !!room.pay_at_hotel,
    capacityAdults: room.capacity_adults,
    capacityChildren: room.capacity_children,
    description: room.description,
    available: stay.available,
    reason: stay.reason || null,
    minStay: stay.minStay || null,
    nightly: stay.breakdown,
    nights: nights.length,
    nightlyAverage: nights.length ? R.round2(stay.roomTotal / nights.length) : 0,
    total: price.total,
    currency: price.currency,
  };
}

function hotelRow(db, id) {
  const h = db.prepare('SELECT * FROM hotels WHERE id = ?').get(id);
  if (!h) return null;
  return { ...h, amenities: JSON.parse(h.amenities), images: JSON.parse(h.images) };
}

/**
 * Otel araması — filtre (AND grupları arası, OR grup içi) ve sıralama.
 */
function search(db, params, today) {
  const v = R.validateSearch(params, today);
  if (!v.ok) return { ok: false, errors: v.errors };

  releaseExpiredHolds(db);
  const nights = R.nightsOf(params.checkin, params.checkout);
  const adults = Number(params.adults);
  const children = Number(params.children ?? 0);
  const f = params.filters || {};

  const dest = String(params.destination).trim().toLowerCase();
  const hotels = db.prepare('SELECT * FROM hotels').all()
    .filter(h => h.city.toLowerCase().includes(dest) || h.name.toLowerCase().includes(dest));

  const rooms = db.prepare('SELECT * FROM room_types').all();
  const results = [];

  for (const h of hotels) {
    const offers = rooms
      .filter(r => r.hotel_id === h.id)
      .filter(r => r.capacity_adults >= adults && r.capacity_children >= children)   // kapasite üstü listelenmez
      .map(r => roomOffer(db, r, nights));

    const bookable = offers.filter(o => o.available);
    if (!bookable.length) continue;

    // Oda tipi filtresi — grup içi OR
    const secilenTipler = Array.isArray(f.roomTypes) ? f.roomTypes.filter(Boolean) : [];
    const eslesen = secilenTipler.length ? bookable.filter(o => secilenTipler.includes(o.name)) : bookable;
    if (!eslesen.length) continue;

    const amenities = JSON.parse(h.amenities);
    // "en düşük fiyat" yalnızca filtreye uyan oda tiplerinden hesaplanır
    const cheapest = eslesen.reduce((a, b) => (a.total <= b.total ? a : b));

    // Filtreler: gruplar arası AND, grup içi OR
    if (f.minPrice != null && cheapest.total < Number(f.minPrice)) continue;
    if (f.maxPrice != null && cheapest.total > Number(f.maxPrice)) continue;
    if (Array.isArray(f.stars) && f.stars.length && !f.stars.map(Number).includes(h.stars)) continue;
    if (f.minRating != null && h.rating < Number(f.minRating)) continue;
    if (Array.isArray(f.boards) && f.boards.length && !eslesen.some(o => f.boards.includes(o.board))) continue;
    if (Array.isArray(f.amenities) && f.amenities.length && !f.amenities.every(a => amenities.includes(a))) continue;

    results.push({
      id: h.id, name: h.name, city: h.city, stars: h.stars, rating: h.rating,
      reviewCount: h.review_count, distanceKm: h.distance_km, popularity: h.popularity,
      amenities, image: JSON.parse(h.images)[0],
      fromTotal: cheapest.total, fromNightly: cheapest.nightlyAverage,
      currency: 'TRY', nights: nights.length,
      roomCount: eslesen.length,
      roomTypes: eslesen.map(o => o.name),        // bu otelde filtreye uyan oda tipleri
      cheapestRoomType: cheapest.name,
    });
  }

  const sort = params.sort || 'onerilen';
  const sorters = {
    'onerilen': (a, b) => b.popularity - a.popularity || a.id - b.id,
    'fiyat-artan': (a, b) => a.fromTotal - b.fromTotal || a.id - b.id,
    'fiyat-azalan': (a, b) => b.fromTotal - a.fromTotal || a.id - b.id,
    'puan': (a, b) => b.rating - a.rating || a.id - b.id,
    'mesafe': (a, b) => a.distanceKm - b.distanceKm || a.id - b.id,
    'populerlik': (a, b) => b.popularity - a.popularity || a.id - b.id,
  };
  results.sort(sorters[sort] || sorters['onerilen']);

  // Sonuç yoksa alternatif tarih önerisi (/ FR-07)
  let suggestions = [];
  if (!results.length && !params.noSuggestions) {
    for (const shift of [1, 2, 7]) {
      const ci = R.addDays(params.checkin, shift), co = R.addDays(params.checkout, shift);
      const alt = search(db, { ...params, checkin: ci, checkout: co, filters: {}, sort, noSuggestions: true }, today);
      if (alt.ok && alt.results.length) suggestions.push({ checkin: ci, checkout: co, count: alt.results.length });
    }
  }

  return { ok: true, results, total: results.length, nights: nights.length, sort, suggestions };
}

/** Otel detayı + seçilen tarihler için oda tipleri (müsait olmayanlar da işaretli döner). */
function hotelDetail(db, id, params, today) {
  const h = hotelRow(db, id);
  if (!h) return { ok: false, code: 'bulunamadi' };
  const v = R.validateSearch({ ...params, destination: h.city }, today);
  if (!v.ok) return { ok: false, errors: v.errors };

  releaseExpiredHolds(db);
  const nights = R.nightsOf(params.checkin, params.checkout);
  const rooms = db.prepare('SELECT * FROM room_types WHERE hotel_id = ?').all(id)
    .map(r => {
      const offer = roomOffer(db, r, nights);
      const fits = r.capacity_adults >= Number(params.adults) && r.capacity_children >= Number(params.children ?? 0);
      return fits ? offer : { ...offer, available: false, reason: 'kapasite' };
    });

  return {
    ok: true,
    hotel: {
      id: h.id, name: h.name, city: h.city, stars: h.stars, rating: h.rating, reviewCount: h.review_count,
      distanceKm: h.distance_km, lat: h.lat, lng: h.lng, description: h.description,
      amenities: h.amenities, policies: h.policies, images: h.images,
    },
    rooms, nights: nights.length, extras: EXTRAS,
  };
}

/** Envanter hold — 15 dakika (, BR-15). */
function createHold(db, { roomTypeId, checkin, checkout }, today, now = Date.now()) {
  releaseExpiredHolds(db, now);
  const nights = R.nightsOf(checkin, checkout);
  const room = db.prepare('SELECT * FROM room_types WHERE id = ?').get(roomTypeId);
  if (!room) return { ok: false, code: 'oda-bulunamadi', message: 'Oda tipi bulunamadı.' };

  return tx(db, () => {
    const rows = inventoryRows(db, roomTypeId, nights);
    const stay = R.evaluateStay(rows, nights);
    if (!stay.available) {
      return { ok: false, code: stay.reason, minStay: stay.minStay, message: availabilityMessage(stay.reason, stay.minStay) };
    }
    const id = auth.token(12);
    const expiresAt = now + R.HOLD_MINUTES * 60000;
    db.prepare('INSERT INTO holds (id, room_type_id, checkin, checkout, status, expires_at, created_at) VALUES (?,?,?,?,?,?,?)')
      .run(id, roomTypeId, checkin, checkout, 'active', expiresAt, now);
    const bump = db.prepare('UPDATE inventory SET held = held + 1 WHERE room_type_id = ? AND date = ?');
    for (const d of nights) bump.run(roomTypeId, d);
    audit(db, 'sistem', 'hold-olustu', id, { roomTypeId, checkin, checkout });

    const price = R.priceSummary({ roomTotal: stay.roomTotal });
    return { ok: true, holdId: id, expiresAt, expiresInSeconds: R.HOLD_MINUTES * 60, price, room: roomOffer(db, room, nights) };
  });
}

function availabilityMessage(reason, minStay) {
  switch (reason) {
    case 'stop-sale': return 'Seçilen tarihlerde bu oda satışa kapalıdır.';
    case 'kontenjan-yok': return 'Seçilen tarihlerde müsait oda kalmadı.';
    case 'min-stay': return `Bu tarihlerde minimum ${minStay} gece konaklama gerekmektedir.`;
    case 'kapasite': return 'Seçilen misafir sayısı bu oda tipinin kapasitesini aşıyor.';
    default: return 'Seçilen tarihler için müsaitlik bulunamadı.';
  }
}

function getHold(db, id, now = Date.now()) {
  const h = db.prepare('SELECT * FROM holds WHERE id = ?').get(id);
  if (!h) return { ok: false, code: 'hold-yok', message: 'Rezervasyon oturumu bulunamadı.' };
  if (h.status !== 'active') return { ok: false, code: 'hold-kullanildi', message: 'Rezervasyon oturumu artık geçerli değil.' };
  if (h.expires_at <= now) return { ok: false, code: 'hold-suresi-doldu', message: 'Rezervasyon süresi doldu, lütfen tekrar deneyin.' };
  return { ok: true, hold: h };
}

function quote(db, { holdId, extras = [], couponCode = null }, today, now = Date.now()) {
  const h = getHold(db, holdId, now);
  if (!h.ok) return h;
  const hold = h.hold;
  const nights = R.nightsOf(hold.checkin, hold.checkout);
  const rows = inventoryRows(db, hold.room_type_id, nights);
  const roomTotal = rows.reduce((s, r) => s + r.price, 0);

  const chosen = EXTRAS.filter(e => extras.includes(e.code));
  const unavailable = chosen.filter(e => e.stock <= 0);
  const usable = chosen.filter(e => e.stock > 0);
  const extrasTotal = usable.reduce((s, e) => s + e.price, 0);

  const longStay = R.longStayDiscount(nights.length, roomTotal);
  let discount = 0, coupon = null;
  if (couponCode) {
    const row = db.prepare('SELECT * FROM coupons WHERE code = ?').get(String(couponCode).toUpperCase());
    coupon = R.applyCoupon(row, R.round2(roomTotal - longStay), today);
    discount = coupon.discount;
  }
  const price = R.priceSummary({ roomTotal, extrasTotal, discount, longStayDiscount: longStay });
  return {
    ok: true, price, extras: usable, rejectedExtras: unavailable.map(e => e.code),
    coupon, nights: nights.length, expiresAt: hold.expires_at,
  };
}

/**
 * Rezervasyon oluşturma. Idempotency key ile aynı istek iki kez gelse bile
 * tek kayıt ve tek tahsilat oluşur (/ FR-16).
 */
function createReservation(db, input, today, now = Date.now()) {
  const {
    holdId, guest, extras = [], couponCode = null, paymentMethod = 'kart',
    payment = null, userId = null, idempotencyKey = null, adults = 1, children = 0,
  } = input;

  if (idempotencyKey) {
    const existing = db.prepare('SELECT * FROM reservations WHERE idempotency_key = ?').get(idempotencyKey);
    if (existing) return { ok: true, idempotent: true, reservation: publicReservation(db, existing) };
  }

  const errors = [];
  if (!guest || !guest.name || String(guest.name).trim().length < 3) {
    errors.push({ field: 'name', message: 'Ad soyad zorunludur.' });
  }
  if (!R.validateEmail(guest && guest.email)) errors.push({ field: 'email', message: 'Geçerli bir e-posta giriniz.' });
  if (!R.validatePhone(guest && guest.phone)) errors.push({ field: 'phone', message: 'Geçerli bir telefon giriniz.' });
  if (errors.length) return { ok: false, code: 'dogrulama', errors };

  const h = getHold(db, holdId, now);
  if (!h.ok) return h;
  const hold = h.hold;
  const room = db.prepare('SELECT * FROM room_types WHERE id = ?').get(hold.room_type_id);
  if (paymentMethod === 'otelde' && !room.pay_at_hotel) {
    return { ok: false, code: 'otelde-odeme-yok', message: 'Bu oda tipinde otelde ödeme seçeneği sunulmuyor.' };
  }

  const q = quote(db, { holdId, extras, couponCode }, today, now);
  if (!q.ok) return q;

  const nights = R.nightsOf(hold.checkin, hold.checkout);
  const code = auth.reservationCode();

  // Kart ile ödemede tahsilat rezervasyon kesinleşmeden önce doğrulanır.
  let paymentResult = null;
  if (paymentMethod === 'kart') {
    if (!payment || !payment.gatewayRef) {
      return { ok: false, code: 'odeme-gerekli', message: 'Ödeme doğrulaması tamamlanmadı.' };
    }
    paymentResult = payment;
  }

  return tx(db, () => {
    const info = db.prepare(
      `INSERT INTO reservations
        (code, user_id, hotel_id, room_type_id, hold_id, checkin, checkout, adults, children,
         guest_name, guest_email, guest_phone, note, room_total, extras_total, discount, tax, total,
         currency, status, payment_method, coupon_code, idempotency_key, created_at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)`
    ).run(
      code, userId, room.hotel_id, room.id, holdId, hold.checkin, hold.checkout, adults, children,
      guest.name, guest.email, guest.phone, guest.note || null,
      q.price.roomTotal, q.price.extrasTotal, q.price.discount, q.price.tax, q.price.total,
      q.price.currency, paymentMethod === 'kart' ? 'onaylandi' : 'odeme-bekliyor', paymentMethod,
      q.coupon && q.coupon.ok ? String(couponCode).toUpperCase() : null, idempotencyKey, now
    );
    const reservationId = Number(info.lastInsertRowid);

    for (const e of q.extras) {
      db.prepare('INSERT INTO reservation_extras (reservation_id, code, name, price) VALUES (?,?,?,?)')
        .run(reservationId, e.code, e.name, e.price);
    }
    if (paymentResult) {
      db.prepare('INSERT INTO payments (reservation_id, type, amount, status, gateway_ref, card_last4, created_at) VALUES (?,?,?,?,?,?,?)')
        .run(reservationId, 'tahsilat', q.price.total, 'basarili', paymentResult.gatewayRef, paymentResult.cardLast4 || null, now);
    }
    if (q.coupon && q.coupon.ok) {
      db.prepare('UPDATE coupons SET used = used + 1 WHERE code = ?').run(String(couponCode).toUpperCase());
    }

    // hold -> kesin satış
    const consume = db.prepare('UPDATE inventory SET held = MAX(held - 1, 0), sold = sold + 1 WHERE room_type_id = ? AND date = ?');
    for (const d of nights) consume.run(room.id, d);
    db.prepare("UPDATE holds SET status = 'consumed' WHERE id = ?").run(holdId);

    audit(db, guest.email, 'rezervasyon-olustu', code, { total: q.price.total, paymentMethod });
    notify(db, 'email', guest.email, `Rezervasyonunuz onaylandı — ${code}`,
      voucherText(db, code, guest, room, hold, q.price), code);
    if (guest.phone) {
      notify(db, 'sms', guest.phone, null, `Rezervasyonunuz onaylandi. Kod: ${code}`, code);
    }

    const row = db.prepare('SELECT * FROM reservations WHERE id = ?').get(reservationId);
    return { ok: true, reservation: publicReservation(db, row) };
  });
}

function voucherText(db, code, guest, room, hold, price) {
  const hotel = db.prepare('SELECT name, city FROM hotels WHERE id = ?').get(room.hotel_id);
  return [
    `Sayın ${guest.name},`,
    `Rezervasyon kodunuz: ${code}`,
    `Tesis: ${hotel.name} (${hotel.city})`,
    `Oda: ${room.name}`,
    `Giriş: ${hold.checkin} — Çıkış: ${hold.checkout}`,
    `Toplam: ${price.total} ${price.currency} (vergi dahil)`,
  ].join('\n');
}

function publicReservation(db, row) {
  if (!row) return null;
  const hotel = db.prepare('SELECT name, city FROM hotels WHERE id = ?').get(row.hotel_id);
  const room = db.prepare('SELECT name, rate_type, board FROM room_types WHERE id = ?').get(row.room_type_id);
  const extras = db.prepare('SELECT code, name, price FROM reservation_extras WHERE reservation_id = ?').all(row.id);
  const pays = db.prepare('SELECT type, amount, status, gateway_ref, card_last4, created_at FROM payments WHERE reservation_id = ? ORDER BY id').all(row.id);
  return {
    code: row.code,
    status: row.status,
    hotel: hotel ? { name: hotel.name, city: hotel.city } : null,
    room: room ? { name: room.name, board: room.board, rateType: room.rate_type,
                   ratePolicy: (R.RATE_POLICY[room.rate_type] || {}).label } : null,
    checkin: row.checkin, checkout: row.checkout,
    nights: R.diffDays(row.checkin, row.checkout),
    adults: row.adults, children: row.children,
    guest: { name: row.guest_name, email: row.guest_email, phone: row.guest_phone },
    price: {
      roomTotal: row.room_total, extrasTotal: row.extras_total, discount: row.discount,
      tax: row.tax, total: row.total, currency: row.currency,
    },
    extras,
    paymentMethod: row.payment_method,
    payments: pays,                       // kart numarası yok, yalnızca son 4 hane
    couponCode: row.coupon_code,
    refundAmount: row.refund_amount,
    createdAt: row.created_at,
    cancelledAt: row.cancelled_at,
  };
}

function findReservation(db, code, email) {
  const row = db.prepare('SELECT * FROM reservations WHERE code = ?').get(String(code || '').toUpperCase());
  if (!row) return null;
  if (email && row.guest_email.toLowerCase() !== String(email).toLowerCase()) return null;
  return row;
}

/** İptal öncesi kesinti/iade hesabı (BR-12, BR-13). */
function cancellationPreview(db, row, now = Date.now()) {
  const room = db.prepare('SELECT * FROM room_types WHERE id = ?').get(row.room_type_id);
  const firstNight = db.prepare('SELECT price FROM inventory WHERE room_type_id = ? AND date = ?')
    .get(row.room_type_id, row.checkin);
  return R.cancellationQuote({
    rate_type: room.rate_type,
    checkin: row.checkin,
    total: row.total,
    firstNight: firstNight ? firstNight.price : 0,
  }, now);
}

function cancelReservation(db, row, now = Date.now()) {
  if (row.status === 'iptal') return { ok: false, code: 'zaten-iptal', message: 'Rezervasyon zaten iptal edilmiş.' };
  if (row.status === 'tamamlandi' || row.status === 'no-show') {
    return { ok: false, code: 'iptal-edilemez', message: 'Check-in yapılmış rezervasyon iptal edilemez.' };
  }
  const q = cancellationPreview(db, row, now);

  return tx(db, () => {
    db.prepare("UPDATE reservations SET status = 'iptal', cancelled_at = ?, refund_amount = ? WHERE id = ?")
      .run(now, q.refund, row.id);
    if (q.refund > 0 && row.payment_method === 'kart') {
      db.prepare('INSERT INTO payments (reservation_id, type, amount, status, gateway_ref, created_at) VALUES (?,?,?,?,?,?)')
        .run(row.id, 'iade', -q.refund, 'basarili', 'RF-' + auth.token(4).toUpperCase(), now);
    }
    // Envanter aynı işlem içinde satışa açılır (BR-12)
    const give = db.prepare('UPDATE inventory SET sold = MAX(sold - 1, 0) WHERE room_type_id = ? AND date = ?');
    for (const d of R.nightsOf(row.checkin, row.checkout)) give.run(row.room_type_id, d);

    audit(db, row.guest_email, 'rezervasyon-iptal', row.code, q);
    notify(db, 'email', row.guest_email, `Rezervasyonunuz iptal edildi — ${row.code}`,
      `İptal işleminiz tamamlandı. İade tutarı: ${q.refund} ${row.currency}.`, row.code);

    const fresh = db.prepare('SELECT * FROM reservations WHERE id = ?').get(row.id);
    return { ok: true, quote: q, reservation: publicReservation(db, fresh) };
  });
}

function listUserReservations(db, userId) {
  return db.prepare('SELECT * FROM reservations WHERE user_id = ? ORDER BY checkin DESC').all(userId)
    .map(r => publicReservation(db, r));
}

module.exports = {
  tx, audit, notify, releaseExpiredHolds, search, hotelDetail, createHold, getHold, quote,
  createReservation, cancelReservation, cancellationPreview, findReservation,
  publicReservation, listUserReservations, availabilityMessage, roomOffer,
};
