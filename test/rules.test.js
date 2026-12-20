'use strict';
/** İş kuralı birim testleri — BR-01..BR-14 ve şifre politikası. */
const test = require('node:test');
const assert = require('node:assert/strict');
const R = require('../src/rules');
const { today, day } = require('./helpers');

test('BR-01 geçmiş tarihli check-in reddedilir', () => {
  const v = R.validateSearch({ destination: 'İzmir', checkin: day(-1), checkout: day(2), adults: 2, children: 0 }, today());
  assert.equal(v.ok, false);
  assert.ok(v.errors.some(e => e.field === 'checkin' && e.code === 'gecmis-tarih'));
});

test('BR-02 check-out, check-in ile aynı veya öncesinde olamaz', () => {
  for (const co of [day(1), day(0)]) {
    const v = R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: co, adults: 2 }, today());
    assert.equal(v.ok, false);
    assert.ok(v.errors.some(e => e.code === 'sira'));
  }
});

test('BR-03 maksimum konaklama 30 gece', () => {
  assert.equal(R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: day(31), adults: 2 }, today()).ok, true);
  const v = R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: day(32), adults: 2 }, today());
  assert.equal(v.ok, false);
  assert.ok(v.errors.some(e => e.code === 'max-gece'));
});

test('BR-04 misafir sayısı sınırları (9 yetişkin, 4 çocuk)', () => {
  assert.equal(R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: day(3), adults: 9, children: 4 }, today()).ok, true);
  assert.equal(R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: day(3), adults: 10, children: 0 }, today()).ok, false);
  assert.equal(R.validateSearch({ destination: 'İzmir', checkin: day(1), checkout: day(3), adults: 2, children: 5 }, today()).ok, false);
});

test('BR-05 min stay kuralı konaklamayı engeller', () => {
  const nights = ['2026-10-10'];
  const rows = [{ date: '2026-10-10', price: 1000, quota: 5, sold: 0, held: 0, min_stay: 2, stop_sale: 0 }];
  const stay = R.evaluateStay(rows, nights);
  assert.equal(stay.available, false);
  assert.equal(stay.reason, 'min-stay');
  assert.equal(stay.minStay, 2);
});

test('BR-16/BR-17 kontenjan ve stop-sale müsaitliği kapatır', () => {
  const base = { date: '2026-10-10', price: 1000, quota: 1, sold: 0, held: 0, min_stay: 1, stop_sale: 0 };
  assert.equal(R.evaluateStay([{ ...base, stop_sale: 1 }], ['2026-10-10']).reason, 'stop-sale');
  assert.equal(R.evaluateStay([{ ...base, sold: 1 }], ['2026-10-10']).reason, 'kontenjan-yok');
  assert.equal(R.evaluateStay([{ ...base, held: 1 }], ['2026-10-10']).reason, 'kontenjan-yok');
  assert.equal(R.evaluateStay([base], ['2026-10-10']).available, true);
});

test('BR-07 konaklama tutarı gece fiyatlarının toplamıdır', () => {
  const rows = [
    { date: '2026-10-10', price: 1000, quota: 5, sold: 0, held: 0, min_stay: 1, stop_sale: 0 },
    { date: '2026-10-11', price: 1250, quota: 5, sold: 0, held: 0, min_stay: 1, stop_sale: 0 },
  ];
  assert.equal(R.evaluateStay(rows, ['2026-10-10', '2026-10-11']).roomTotal, 2250);
});

test('BR-06 vergi toplam fiyatın içindedir', () => {
  const p = R.priceSummary({ roomTotal: 1020 });
  assert.equal(p.total, 1020);
  assert.equal(p.tax, 20);           // 1020 - 1020/1.02
});

test('BR-09/BR-10 kupon yalnızca oda tutarına uygulanır ve kuruşa yuvarlanır', () => {
  const c = { code: 'DEMO10', type: 'yuzde', value: 10, valid_from: '2026-01-01', valid_to: '2030-01-01', usage_limit: 0, used: 0 };
  const r = R.applyCoupon(c, 1234.56, today());
  assert.equal(r.ok, true);
  assert.equal(r.discount, 123.46);
  const p = R.priceSummary({ roomTotal: 1234.56, extrasTotal: 500, discount: r.discount });
  assert.equal(p.total, R.round2(1234.56 - 123.46 + 500));
});

test('kupon süresi ve kullanım limiti kontrolü', () => {
  const expired = { type: 'yuzde', value: 20, valid_from: '2020-01-01', valid_to: '2020-02-01', usage_limit: 0, used: 0 };
  assert.equal(R.applyCoupon(expired, 1000, today()).code, 'suresi-gecmis');
  const full = { type: 'yuzde', value: 20, valid_from: '2020-01-01', valid_to: '2030-01-01', usage_limit: 1, used: 1 };
  assert.equal(R.applyCoupon(full, 1000, today()).code, 'limit-asildi');
});

test('BR-12/BR-13 iptal tarifeleri: esnek, standart ve iade edilemez', () => {
  const checkin = day(10);
  const now = Date.now();
  const res = { checkin, total: 3000, firstNight: 1000 };

  const esnek = R.cancellationQuote({ ...res, rate_type: 'esnek' }, now);
  assert.equal(esnek.refund, 3000);
  assert.equal(esnek.fee, 0);

  const yakin = R.cancellationQuote({ ...res, rate_type: 'esnek', checkin: day(0) }, now);
  assert.equal(yakin.fee, 1000);
  assert.equal(yakin.refund, 2000);

  const iadesiz = R.cancellationQuote({ ...res, rate_type: 'iade-edilemez' }, now);
  assert.equal(iadesiz.refund, 0);
  assert.equal(iadesiz.fee, 3000);

  const standart = R.cancellationQuote({ ...res, rate_type: 'standart', checkin: day(1) }, now);
  assert.equal(standart.fee, 1000);   // 72 saatlik pencere dışında
});

test('şifre politikası: 8 karakter, büyük harf, rakam', () => {
  assert.equal(R.validatePassword('Demo1234').ok, true);
  assert.equal(R.validatePassword('demo1234').ok, false);
  assert.equal(R.validatePassword('Demo123').ok, false);
  assert.equal(R.validatePassword('DemoDemo').ok, false);
});

test('kart numarası maskelenir ve Luhn doğrulaması yapılır', () => {
  assert.equal(R.maskCard('4111111111111111'), '**** **** **** 1111');
  assert.equal(R.luhn('4111111111111111'), true);
  assert.equal(R.luhn('4111111111111112'), false);
});

test('uzun konaklama: 7 gecede oda tutarına %15 indirim, 6 gecede yok', () => {
  assert.equal(R.longStayDiscount(7, 7000), 1050);
  assert.equal(R.longStayDiscount(6, 6000), 0);
  const p = R.priceSummary({ roomTotal: 7000, extrasTotal: 300, longStayDiscount: 1050 });
  assert.equal(p.longStayDiscount, 1050);
  assert.equal(p.total, 7000 - 1050 + 300);   // ekstralar indirime girmez
});

test('uzun konaklama: kupon indirimden sonra kalan oda tutarına uygulanır', () => {
  const c = { code: 'DEMO10', type: 'yuzde', value: 10, valid_from: '2026-01-01', valid_to: '2030-01-01', usage_limit: 0, used: 0 };
  const long = R.longStayDiscount(7, 7000);
  const r = R.applyCoupon(c, 7000 - long, today());
  assert.equal(r.discount, 595);              // (7000 - 1050) * %10
});
