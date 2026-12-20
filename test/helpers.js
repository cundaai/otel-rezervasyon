'use strict';
const { createServer } = require('../src/server');
const { open } = require('../src/db');
const R = require('../src/rules');

function startServer() {
  const db = open(':memory:');
  const server = createServer(db);
  const ready = new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = () => `http://127.0.0.1:${server.address().port}`;
  return {
    db, server, base, ready,
    close: () => new Promise(r => server.close(r)),
    async api(method, p, body, headers = {}) {
      await ready;
      const res = await fetch(base() + p, {
        method,
        headers: { 'content-type': 'application/json', ...headers },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      let json = null;
      try { json = await res.json(); } catch { /* gövdesiz */ }
      return { status: res.status, body: json };
    },
  };
}

const today = () => new Date().toISOString().slice(0, 10);
const day = n => R.addDays(today(), n);

/** Tam bir rezervasyon akışı: hold → 3DS → rezervasyon */
async function book(h, { roomTypeId, checkin, checkout, card = '4111111111111111', code = '123456',
  extras = [], couponCode = null, paymentMethod = 'kart', idempotencyKey = null, token = null } = {}) {
  const hold = await h.api('POST', '/api/holds', { roomTypeId, checkin, checkout });
  if (!hold.body.ok) return { step: 'hold', ...hold };

  let payment = null;
  const q = await h.api('POST', '/api/quote', { holdId: hold.body.holdId, extras, couponCode });
  if (paymentMethod === 'kart') {
    const start = await h.api('POST', '/api/payments/3ds/start', {
      cardNumber: card, holder: 'DEMO KULLANICI', expiry: '12/30', cvv: '123', amount: q.body.price.total,
    });
    if (!start.body.ok) return { step: '3ds-start', ...start };
    const conf = await h.api('POST', '/api/payments/3ds/confirm', { challengeId: start.body.challengeId, code });
    if (!conf.body.ok) return { step: '3ds-confirm', ...conf };
    payment = conf.body;
  }
  const headers = {};
  if (idempotencyKey) headers['idempotency-key'] = idempotencyKey;
  if (token) headers['authorization'] = 'Bearer ' + token;

  const r = await h.api('POST', '/api/reservations', {
    holdId: hold.body.holdId,
    guest: { name: 'Demo Kullanıcı', email: 'demo@example.com', phone: '+90 555 111 22 33' },
    extras, couponCode, paymentMethod, payment, adults: 2, children: 0,
  }, headers);
  return { step: 'reservation', holdId: hold.body.holdId, quote: q.body, ...r };
}

async function firstRoom(h, { checkin, checkout, adults = 2 }) {
  const s = await h.api('GET', `/api/search?destination=İstanbul&checkin=${checkin}&checkout=${checkout}&adults=${adults}`);
  const hotel = s.body.results[0];
  const d = await h.api('GET', `/api/hotels/${hotel.id}?checkin=${checkin}&checkout=${checkout}&adults=${adults}`);
  return { hotel, room: d.body.rooms.find(r => r.available), detail: d.body };
}

module.exports = { startServer, today, day, book, firstRoom };
