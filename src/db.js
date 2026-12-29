'use strict';
/**
 * SQLite şeması ve demo veri seti.
 * Node 22'nin yerleşik node:sqlite modülü kullanılır — harici bağımlılık yoktur.
 */
const { DatabaseSync } = require('node:sqlite');
const path = require('node:path');
const fs = require('node:fs');

const SCHEMA = `
PRAGMA journal_mode = WAL;
PRAGMA foreign_keys = ON;

CREATE TABLE IF NOT EXISTS hotels (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  city TEXT NOT NULL,
  stars INTEGER NOT NULL,
  rating REAL NOT NULL DEFAULT 0,
  review_count INTEGER NOT NULL DEFAULT 0,
  distance_km REAL NOT NULL DEFAULT 0,
  popularity INTEGER NOT NULL DEFAULT 0,
  lat REAL, lng REAL,
  description TEXT,
  amenities TEXT NOT NULL DEFAULT '[]',
  policies TEXT,
  images TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS room_types (
  id INTEGER PRIMARY KEY,
  hotel_id INTEGER NOT NULL REFERENCES hotels(id),
  name TEXT NOT NULL,
  capacity_adults INTEGER NOT NULL,
  capacity_children INTEGER NOT NULL DEFAULT 0,
  board TEXT NOT NULL,                  -- oda kahvaltı / yarım pansiyon / her şey dahil
  rate_type TEXT NOT NULL,              -- esnek | standart | iade-edilemez
  pay_at_hotel INTEGER NOT NULL DEFAULT 0,
  description TEXT
);

-- Envanter + fiyat takvimi (oda tipi x gün bazında tekil)
CREATE TABLE IF NOT EXISTS inventory (
  room_type_id INTEGER NOT NULL REFERENCES room_types(id),
  date TEXT NOT NULL,
  quota INTEGER NOT NULL DEFAULT 0,
  sold INTEGER NOT NULL DEFAULT 0,
  held INTEGER NOT NULL DEFAULT 0,
  price REAL NOT NULL,
  min_stay INTEGER NOT NULL DEFAULT 1,
  stop_sale INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (room_type_id, date)
);

CREATE TABLE IF NOT EXISTS holds (
  id TEXT PRIMARY KEY,
  room_type_id INTEGER NOT NULL REFERENCES room_types(id),
  checkin TEXT NOT NULL,
  checkout TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',   -- active | consumed | expired
  expires_at INTEGER NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  name TEXT,
  phone TEXT,
  lang TEXT NOT NULL DEFAULT 'tr',
  currency TEXT NOT NULL DEFAULT 'TRY',
  marketing_opt_in INTEGER NOT NULL DEFAULT 0,
  verified INTEGER NOT NULL DEFAULT 0,
  verify_token TEXT,
  verify_expires INTEGER,
  reset_token TEXT,
  reset_expires INTEGER,
  delete_requested_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  email TEXT PRIMARY KEY,
  fails INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS sessions (
  token TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  expires_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS reservations (
  id INTEGER PRIMARY KEY,
  code TEXT NOT NULL UNIQUE,
  user_id INTEGER REFERENCES users(id),
  hotel_id INTEGER NOT NULL REFERENCES hotels(id),
  room_type_id INTEGER NOT NULL REFERENCES room_types(id),
  hold_id TEXT,
  checkin TEXT NOT NULL,
  checkout TEXT NOT NULL,
  adults INTEGER NOT NULL,
  children INTEGER NOT NULL DEFAULT 0,
  guest_name TEXT NOT NULL,
  guest_email TEXT NOT NULL,
  guest_phone TEXT,
  note TEXT,
  room_total REAL NOT NULL,
  extras_total REAL NOT NULL DEFAULT 0,
  discount REAL NOT NULL DEFAULT 0,
  tax REAL NOT NULL DEFAULT 0,
  total REAL NOT NULL,
  currency TEXT NOT NULL DEFAULT 'TRY',
  status TEXT NOT NULL,                  -- taslak | onaylandi | odeme-bekliyor | iptal | no-show | tamamlandi | basarisiz
  payment_method TEXT NOT NULL,          -- kart | otelde
  coupon_code TEXT,
  idempotency_key TEXT UNIQUE,
  created_at INTEGER NOT NULL,
  cancelled_at INTEGER,
  refund_amount REAL
);

CREATE TABLE IF NOT EXISTS reservation_extras (
  id INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id),
  code TEXT NOT NULL,
  name TEXT NOT NULL,
  price REAL NOT NULL
);

CREATE TABLE IF NOT EXISTS payments (
  id INTEGER PRIMARY KEY,
  reservation_id INTEGER NOT NULL REFERENCES reservations(id),
  type TEXT NOT NULL,                    -- tahsilat | iade
  amount REAL NOT NULL,
  status TEXT NOT NULL,                  -- basarili | reddedildi | zaman-asimi
  gateway_ref TEXT,
  card_last4 TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS coupons (
  code TEXT PRIMARY KEY,
  type TEXT NOT NULL,                    -- yuzde | tutar
  value REAL NOT NULL,
  valid_from TEXT,
  valid_to TEXT,
  usage_limit INTEGER NOT NULL DEFAULT 0,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY,
  channel TEXT NOT NULL,                 -- email | sms | push
  recipient TEXT NOT NULL,
  subject TEXT,
  body TEXT,
  reservation_code TEXT,
  created_at INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY,
  actor TEXT,
  action TEXT NOT NULL,
  object TEXT,
  detail TEXT,
  created_at INTEGER NOT NULL
);
`;

// Ekstralar: rezervasyona eklenen ücretli hizmetler (fiyat TL, stok adet).
const EXTRAS = [
  { code: 'transfer', name: 'Havalimanı transferi', price: 850, stock: 10 },
  { code: 'kahvalti', name: 'Kahvaltı paketi', price: 400, stock: 50 },
  { code: 'erken-giris', name: 'Erken giriş', price: 300, stock: 5 },
  { code: 'gec-cikis', name: 'Geç çıkış (late check-out)', price: 300, stock: 5 },
  { code: 'upgrade', name: 'Oda yükseltme', price: 1200, stock: 0 }, // stoğu tükenmiş örnek
];

const HOTELS = [
  { name: 'Demo Bosphorus Hotel', city: 'İstanbul', stars: 5, rating: 9.1, review_count: 842, distance_km: 1.2, popularity: 98,
    lat: 41.0391, lng: 29.0000, amenities: ['wifi', 'havuz', 'spa', 'otopark'], base: 4200 },
  { name: 'Demo Galata Suites', city: 'İstanbul', stars: 4, rating: 8.6, review_count: 410, distance_km: 0.6, popularity: 88,
    lat: 41.0256, lng: 28.9744, amenities: ['wifi', 'otopark', 'evcil-hayvan'], base: 2600 },
  { name: 'Demo Konak Residence', city: 'İzmir', stars: 4, rating: 8.9, review_count: 265, distance_km: 0.4, popularity: 80,
    lat: 38.4189, lng: 27.1287, amenities: ['wifi', 'havuz'], base: 2300 },
  { name: 'Demo Alsancak Inn', city: 'İzmir', stars: 3, rating: 8.0, review_count: 158, distance_km: 1.8, popularity: 61,
    lat: 38.4370, lng: 27.1428, amenities: ['wifi'], base: 1500 },
  { name: 'Demo Kaleiçi Resort', city: 'Antalya', stars: 5, rating: 9.4, review_count: 1203, distance_km: 2.5, popularity: 99,
    lat: 36.8841, lng: 30.7056, amenities: ['wifi', 'havuz', 'spa', 'otopark', 'evcil-hayvan'], base: 5200 },
  { name: 'Demo Lara Beach Hotel', city: 'Antalya', stars: 4, rating: 8.3, review_count: 690, distance_km: 7.4, popularity: 72,
    lat: 36.8522, lng: 30.7960, amenities: ['wifi', 'havuz', 'otopark'], base: 3100 },
  { name: 'Demo Kızılay Business', city: 'Ankara', stars: 4, rating: 8.1, review_count: 233, distance_km: 0.9, popularity: 65,
    lat: 39.9208, lng: 32.8541, amenities: ['wifi', 'otopark'], base: 1900 },
  { name: 'Demo Cappadocia Cave', city: 'Nevşehir', stars: 5, rating: 9.6, review_count: 512, distance_km: 3.1, popularity: 94,
    lat: 38.6431, lng: 34.8289, amenities: ['wifi', 'spa', 'otopark'], base: 4800 },
];

const ROOM_TEMPLATES = [
  { name: 'Standart Oda', mult: 1.0, adults: 2, children: 1, board: 'oda-kahvalti', rate_type: 'standart', pay_at_hotel: 1 },
  { name: 'Deluxe Oda', mult: 1.45, adults: 3, children: 2, board: 'yarim-pansiyon', rate_type: 'esnek', pay_at_hotel: 1 },
  { name: 'Suit', mult: 2.1, adults: 4, children: 2, board: 'her-sey-dahil', rate_type: 'iade-edilemez', pay_at_hotel: 0 },
];

// Gecelik kontenjan. Suit 2'de kalır (kontenjan kuralının örneği); öteki odalar, aynı tarihleri koşan
// paralel testlerin 15 dakikalık hold'ları birbirini "müsait oda kalmadı"ya düşürmesin diye 20.
const SUIT_QUOTA = 2;
const ROOM_QUOTA = 20;

function iso(d) { return d.toISOString().slice(0, 10); }
function addDays(dateStr, n) {
  const d = new Date(dateStr + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return iso(d);
}

function seed(db, { today = iso(new Date()), days = 365 } = {}) {
  const hotelCount = db.prepare('SELECT COUNT(*) c FROM hotels').get().c;
  if (hotelCount > 0) return;

  const insHotel = db.prepare(
    `INSERT INTO hotels (name, city, stars, rating, review_count, distance_km, popularity, lat, lng, description, amenities, policies, images)
     VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`);
  const insRoom = db.prepare(
    `INSERT INTO room_types (hotel_id, name, capacity_adults, capacity_children, board, rate_type, pay_at_hotel, description)
     VALUES (?,?,?,?,?,?,?,?)`);
  const insInv = db.prepare(
    `INSERT INTO inventory (room_type_id, date, quota, sold, held, price, min_stay, stop_sale) VALUES (?,?,?,0,0,?,?,?)`);

  for (const h of HOTELS) {
    const images = Array.from({ length: 6 }, (_, i) => `/img/hotel-${(h.name.length + i) % 6}.svg`);
    const info = insHotel.run(
      h.name, h.city, h.stars, h.rating, h.review_count, h.distance_km, h.popularity, h.lat, h.lng,
      `${h.city} merkezine ${h.distance_km} km mesafede, ${h.stars} yıldızlı demo tesis.`,
      JSON.stringify(h.amenities),
      'Giriş 14:00, çıkış 12:00. Evcil hayvan politikası tesise göre değişir.',
      JSON.stringify(images));
    const hotelId = Number(info.lastInsertRowid);

    for (const t of ROOM_TEMPLATES) {
      const r = insRoom.run(hotelId, t.name, t.adults, t.children, t.board, t.rate_type, t.pay_at_hotel,
        `${t.name} — ${t.adults} yetişkin + ${t.children} çocuk kapasiteli.`);
      const roomId = Number(r.lastInsertRowid);
      for (let i = -3; i < days; i++) {
        const date = addDays(today, i);
        const dow = new Date(date + 'T00:00:00Z').getUTCDay(); // 0 Paz, 5 Cuma, 6 Cmt
        const weekend = dow === 5 || dow === 6 ? 1.25 : 1;
        const price = Math.round(h.base * t.mult * weekend);
        // Demo kuralları: 20. günde stop-sale, 25. günde min stay 2
        const stopSale = i === 20 ? 1 : 0;
        const minStay = i === 25 ? 2 : 1;
        insInv.run(roomId, date, t.name === 'Suit' ? SUIT_QUOTA : ROOM_QUOTA, price, minStay, stopSale);
      }
    }
  }

  const insCoupon = db.prepare(
    'INSERT INTO coupons (code, type, value, valid_from, valid_to, usage_limit, used) VALUES (?,?,?,?,?,?,?)');
  insCoupon.run('DEMO10', 'yuzde', 10, addDays(today, -30), addDays(today, 180), 100, 0);
  insCoupon.run('DEMO500', 'tutar', 500, addDays(today, -30), addDays(today, 180), 100, 0);
  insCoupon.run('GECMIS', 'yuzde', 20, addDays(today, -60), addDays(today, -1), 100, 0);   // süresi geçmiş
  insCoupon.run('LIMITDOLU', 'yuzde', 15, addDays(today, -30), addDays(today, 180), 1, 1); // limiti dolmuş
}

function open(file = process.env.DB_PATH || path.join(process.cwd(), 'data', 'hotel.db')) {
  if (file !== ':memory:') fs.mkdirSync(path.dirname(file), { recursive: true });
  const db = new DatabaseSync(file);
  db.exec(SCHEMA);
  seed(db);
  // Eski kontenjanla (5) kurulmuş veritabanını yükselt; tekrar çalışınca bir şey değiştirmez.
  db.prepare('UPDATE inventory SET quota = ? WHERE quota = 5').run(ROOM_QUOTA);
  return db;
}

module.exports = { open, seed, SCHEMA, EXTRAS, addDays, iso };
