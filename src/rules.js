'use strict';
/**
 * İş kuralları — saf fonksiyonlar (analiz dokümanındaki BR-01..BR-18 karşılıkları).
 * Testler doğrudan bu modülü hedefler.
 */

const MAX_NIGHTS = 30;          // BR-03
const MAX_ADULTS = 9;           // BR-04
const MAX_CHILDREN = 4;         // BR-04
const HOLD_MINUTES = 15;        // BR-15
const MAX_LOGIN_FAILS = 5;
const LOCK_MINUTES = 15;
const TAX_RATE = 0.02;          // konaklama vergisi, fiyata dahil (BR-06)
const LONG_STAY_NIGHTS = 7;      // uzun konaklama: en az 7 gece
const LONG_STAY_RATE = 0.15;     // uzun konaklama indirimi: oda tutarının %15'i
const SESSION_HOURS = 2;
const SESSION_HOURS_REMEMBER = 24 * 30;

const RATE_POLICY = {
  'esnek':          { freeCancelHours: 24, label: 'Esnek — girişten 24 saat öncesine kadar ücretsiz iptal' },
  'standart':       { freeCancelHours: 72, label: 'Standart — girişten 72 saat öncesine kadar ücretsiz iptal' },
  'iade-edilemez':  { freeCancelHours: null, label: 'İade edilemez — iptalde geri ödeme yapılmaz' },
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

function diffDays(a, b) {
  return Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000);
}

/** check-in dahil, check-out hariç gece listesi */
function nightsOf(checkin, checkout) {
  const out = [];
  for (let d = checkin; d < checkout; d = addDays(d, 1)) out.push(d);
  return out;
}

/**
 * Arama parametreleri doğrulaması — BR-01..BR-04.
 * @returns {{ok: boolean, errors: Array<{field:string, code:string, message:string}>}}
 */
function validateSearch({ destination, checkin, checkout, adults, children }, today) {
  const errors = [];
  const push = (field, code, message) => errors.push({ field, code, message });

  if (!destination || String(destination).trim().length < 2) {
    push('destination', 'zorunlu', 'Destinasyon en az 2 karakter olmalıdır.');
  }
  if (!isDate(checkin)) push('checkin', 'format', 'Giriş tarihi GG formatında geçerli olmalıdır (YYYY-AA-GG).');
  if (!isDate(checkout)) push('checkout', 'format', 'Çıkış tarihi GG formatında geçerli olmalıdır (YYYY-AA-GG).');

  if (isDate(checkin) && isDate(checkout)) {
    if (diffDays(today, checkin) < 0) {
      push('checkin', 'gecmis-tarih', 'Giriş tarihi bugünden önce olamaz.');                         // BR-01
    }
    const nights = diffDays(checkin, checkout);
    if (nights < 1) {
      push('checkout', 'sira', 'Çıkış tarihi giriş tarihinden sonra olmalıdır.');                     // BR-02
    } else if (nights > MAX_NIGHTS) {
      push('checkout', 'max-gece', `Maksimum konaklama süresi ${MAX_NIGHTS} gecedir.`);               // BR-03
    }
  }

  const a = Number(adults), c = Number(children ?? 0);
  if (!Number.isInteger(a) || a < 1 || a > MAX_ADULTS) {
    push('adults', 'kapasite', `Yetişkin sayısı 1 ile ${MAX_ADULTS} arasında olmalıdır.`);            // BR-04
  }
  if (!Number.isInteger(c) || c < 0 || c > MAX_CHILDREN) {
    push('children', 'kapasite', `Çocuk sayısı en fazla ${MAX_CHILDREN} olabilir.`);                  // BR-04
  }

  return { ok: errors.length === 0, errors };
}

/**
 * Bir oda tipi için gece bazlı envanterden konaklama fiyatı ve müsaitlik durumu.
 * BR-05 (min stay), BR-07 (gece fiyatlarının toplamı), BR-16/17 (kontenjan, stop-sale).
 */
function evaluateStay(rows, nights) {
  if (rows.length !== nights.length) {
    return { available: false, reason: 'envanter-eksik', roomTotal: 0, breakdown: [] };
  }
  const breakdown = rows.map(r => ({ date: r.date, price: r.price }));
  const roomTotal = rows.reduce((s, r) => s + r.price, 0);

  for (const r of rows) {
    if (r.stop_sale) return { available: false, reason: 'stop-sale', roomTotal, breakdown };          // BR-17
    if (r.quota - r.sold - r.held <= 0) return { available: false, reason: 'kontenjan-yok', roomTotal, breakdown }; // BR-16
  }
  const requiredMinStay = Math.max(...rows.map(r => r.min_stay));
  if (nights.length < requiredMinStay) {
    return { available: false, reason: 'min-stay', minStay: requiredMinStay, roomTotal, breakdown };  // BR-05
  }
  return { available: true, roomTotal, breakdown };
}

/** Kupon uygulaması — BR-09, BR-10 (yalnız oda tutarı üzerinden, kuruşa yuvarlanır). */
function applyCoupon(coupon, roomTotal, today) {
  if (!coupon) return { ok: false, code: 'bulunamadi', message: 'Kupon bulunamadı.', discount: 0 };
  if (coupon.valid_from && today < coupon.valid_from) {
    return { ok: false, code: 'gecerli-degil', message: 'Kupon henüz geçerli değil.', discount: 0 };
  }
  if (coupon.valid_to && today > coupon.valid_to) {
    return { ok: false, code: 'suresi-gecmis', message: 'Kuponun geçerlilik süresi dolmuş.', discount: 0 };
  }
  if (coupon.usage_limit > 0 && coupon.used >= coupon.usage_limit) {
    return { ok: false, code: 'limit-asildi', message: 'Kupon kullanım limiti aşıldı.', discount: 0 };
  }
  const raw = coupon.type === 'yuzde' ? roomTotal * (coupon.value / 100) : coupon.value;
  const discount = round2(Math.min(raw, roomTotal));
  return { ok: true, discount, code: 'uygulandi', message: 'Kupon uygulandı.' };
}

function round2(n) { return Math.round((n + Number.EPSILON) * 100) / 100; }

/** Uzun konaklama indirimi — 7 gece ya da daha uzun konaklamada oda tutarının %15'i (ekstralar hariç). */
function longStayDiscount(nights, roomTotal) {
  if (nights < LONG_STAY_NIGHTS) return 0;
  return round2(roomTotal * LONG_STAY_RATE);
}

/** Fiyat özeti — vergi fiyata dahildir (BR-06). Kupon, uzun konaklama indiriminden sonra kalan oda tutarına uygulanır. */
function priceSummary({ roomTotal, extrasTotal = 0, discount = 0, longStayDiscount = 0 }) {
  const gross = round2(roomTotal - longStayDiscount - discount + extrasTotal);
  const tax = round2(gross - gross / (1 + TAX_RATE));
  return {
    roomTotal: round2(roomTotal),
    extrasTotal: round2(extrasTotal),
    longStayDiscount: round2(longStayDiscount),
    discount: round2(discount),
    tax,                       // toplamın içindeki vergi payı
    total: gross,
    currency: 'TRY',
  };
}

/**
 * İptal ücreti ve iade tutarı — BR-12, BR-13 ve 5.3'teki tarife tablosu.
 * @param {{rate_type:string, checkin:string, total:number, firstNight:number}} res
 */
function cancellationQuote(res, nowMs) {
  const policy = RATE_POLICY[res.rate_type] || RATE_POLICY['standart'];
  if (policy.freeCancelHours === null) {
    return { fee: round2(res.total), refund: 0, policy: policy.label, freeWindow: false };
  }
  const checkinMs = Date.parse(res.checkin + 'T14:00:00Z');
  const hoursLeft = (checkinMs - nowMs) / 3600000;
  if (hoursLeft >= policy.freeCancelHours) {
    return { fee: 0, refund: round2(res.total), policy: policy.label, freeWindow: true };
  }
  const fee = round2(Math.min(res.firstNight, res.total));
  return { fee, refund: round2(res.total - fee), policy: policy.label, freeWindow: false };
}

/** Şifre politikası — min 8 karakter, 1 büyük harf, 1 rakam. */
function validatePassword(pw) {
  const errors = [];
  if (typeof pw !== 'string' || pw.length < 8) errors.push('En az 8 karakter olmalıdır.');
  if (!/[A-ZÇĞİÖŞÜ]/.test(pw || '')) errors.push('En az bir büyük harf içermelidir.');
  if (!/\d/.test(pw || '')) errors.push('En az bir rakam içermelidir.');
  return { ok: errors.length === 0, errors };
}

function validateEmail(v) { return typeof v === 'string' && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(v); }
function validatePhone(v) { return typeof v === 'string' && /^\+?[0-9 ()-]{10,20}$/.test(v); }

/** Kart numarası maskeleme — log ve API yanıtlarında maskesiz kart yasak. */
function maskCard(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (digits.length < 4) return '****';
  return '**** **** **** ' + digits.slice(-4);
}

function luhn(number) {
  const digits = String(number || '').replace(/\D/g, '');
  if (digits.length < 12) return false;
  let sum = 0, alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n; alt = !alt;
  }
  return sum % 10 === 0;
}

module.exports = {
  MAX_NIGHTS, MAX_ADULTS, MAX_CHILDREN, HOLD_MINUTES, MAX_LOGIN_FAILS, LOCK_MINUTES,
  TAX_RATE, SESSION_HOURS, SESSION_HOURS_REMEMBER, RATE_POLICY,
  isDate, addDays, diffDays, nightsOf, validateSearch, evaluateStay, applyCoupon,
  priceSummary, longStayDiscount, LONG_STAY_NIGHTS, LONG_STAY_RATE, cancellationQuote, validatePassword, validateEmail, validatePhone,
  maskCard, luhn, round2,
};
