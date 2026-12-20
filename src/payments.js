'use strict';
/**
 * Ödeme gateway simülasyonu + 3D Secure akışı.
 * Gerçek bir gateway yerine test kartları ile deterministik davranış üretir;
 * kart verisi hiçbir yerde saklanmaz, yalnızca son 4 hane tutulur.
 */
const crypto = require('node:crypto');
const R = require('./rules');

const TEST_CARDS = {
  '4111111111111111': 'basarili',
  '5555555555554444': 'basarili',
  '4000000000000002': 'reddedildi',
  '4000000000000069': 'zaman-asimi',
};
const THREE_DS_CODE = '123456';
const CHALLENGE_TTL_MS = 5 * 60 * 1000;

const challenges = new Map(); // id -> { amount, cardLast4, outcome, expiresAt, reservationId }

function cleanup(now = Date.now()) {
  for (const [id, c] of challenges) if (c.expiresAt < now) challenges.delete(id);
}

/** 1. adım: kart doğrulaması ve 3D Secure challenge üretimi. */
function startPayment({ cardNumber, holder, expiry, cvv, amount, reservationId }, now = Date.now()) {
  cleanup(now);
  const digits = String(cardNumber || '').replace(/\D/g, '');
  if (!holder || String(holder).trim().length < 3) {
    return { ok: false, code: 'kart-sahibi', message: 'Kart üzerindeki isim geçersiz.' };
  }
  if (!/^\d{2}\/\d{2}$/.test(String(expiry || ''))) {
    return { ok: false, code: 'son-kullanma', message: 'Son kullanma tarihi AA/YY formatında olmalıdır.' };
  }
  if (!/^\d{3,4}$/.test(String(cvv || ''))) {
    return { ok: false, code: 'cvv', message: 'CVV geçersiz.' };
  }
  if (!R.luhn(digits)) {
    return { ok: false, code: 'kart-no', message: 'Kart numarası geçersiz.' };
  }
  const outcome = TEST_CARDS[digits] || 'basarili';
  const id = crypto.randomBytes(16).toString('hex');
  challenges.set(id, {
    reservationId, amount, outcome,
    cardLast4: digits.slice(-4),
    expiresAt: now + CHALLENGE_TTL_MS,
  });
  return {
    ok: true,
    challengeId: id,
    cardMasked: R.maskCard(digits),           // maskesiz kart numarası asla dönmez
    expiresInSeconds: CHALLENGE_TTL_MS / 1000,
    hint: 'Demo 3D Secure doğrulama kodu: ' + THREE_DS_CODE,
  };
}

/** 2. adım: 3D Secure kodu doğrulaması ve tahsilat sonucu. */
function confirmPayment({ challengeId, code }, now = Date.now()) {
  const c = challenges.get(challengeId);
  if (!c) return { ok: false, status: 'zaman-asimi', code: 'challenge-yok', message: '3D Secure oturumu bulunamadı veya süresi doldu.' };
  if (c.expiresAt < now) {
    challenges.delete(challengeId);
    return { ok: false, status: 'zaman-asimi', code: 'suresi-doldu', message: '3D Secure doğrulaması zaman aşımına uğradı.' };
  }
  if (String(code) !== THREE_DS_CODE) {
    return { ok: false, status: 'reddedildi', code: '3ds-hatali', message: '3D Secure doğrulama kodu hatalı.' };
  }
  challenges.delete(challengeId);

  if (c.outcome === 'reddedildi') {
    return { ok: false, status: 'reddedildi', code: 'banka-reddi', message: 'Bankanız işlemi reddetti. Farklı bir kart deneyin.', cardLast4: c.cardLast4 };
  }
  if (c.outcome === 'zaman-asimi') {
    return { ok: false, status: 'zaman-asimi', code: 'gateway-zaman-asimi', message: 'Ödeme sağlayıcısı yanıt vermedi, tahsilat yapılmadı.', cardLast4: c.cardLast4 };
  }
  return {
    ok: true, status: 'basarili', amount: c.amount, cardLast4: c.cardLast4,
    gatewayRef: 'GW-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
  };
}

function refund(amount) {
  return {
    ok: true, status: 'basarili', amount: R.round2(amount),
    gatewayRef: 'RF-' + crypto.randomBytes(6).toString('hex').toUpperCase(),
  };
}

module.exports = { startPayment, confirmPayment, refund, TEST_CARDS, THREE_DS_CODE, _challenges: challenges };
