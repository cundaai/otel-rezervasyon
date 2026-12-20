'use strict';
/**
 * Uçtan uca arayüz testi (Playwright).
 * Çalıştırma:  node test/e2e.spec.js  [baseUrl]
 * Varsayılan baseUrl: http://127.0.0.1:3100
 */
const { chromium } = require('playwright');
const assert = require('node:assert/strict');

const BASE = process.argv[2] || process.env.BASE_URL || 'http://127.0.0.1:3100';
const day = n => { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); };

const steps = [];
async function step(name, fn) {
  const t0 = Date.now();
  try { await fn(); steps.push({ name, ok: true, ms: Date.now() - t0 }); console.log(`  ✓ ${name}`); }
  catch (e) { steps.push({ name, ok: false, ms: Date.now() - t0, error: e.message }); console.log(`  ✗ ${name}\n    ${e.message}`); }
}

(async () => {
  const browser = await chromium.launch({ executablePath: process.env.CHROMIUM_PATH || undefined });
  const page = await browser.newPage({ viewport: { width: 1280, height: 900 } });
  const email = `e2e${Date.now()}@example.com`;
  console.log(`E2E — ${BASE}`);

  await step('TS-01 arama sonuç listeler', async () => {
    await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });
    await page.fill('[data-testid=input-destination]', 'Antalya');
    await page.fill('[data-testid=input-checkin]', day(3));
    await page.fill('[data-testid=input-checkout]', day(5));
    await page.click('[data-testid=btn-search]');
    await page.waitForSelector('[data-testid=hotel-card]');
    assert.ok((await page.locator('[data-testid=hotel-card]').count()) > 0);
  });

  await step('TS-02 geçmiş tarih alan bazlı hata gösterir', async () => {
    await page.fill('[data-testid=input-checkin]', day(-3));
    await page.click('[data-testid=btn-search]');
    await page.waitForSelector('[data-testid=error-checkin]');
    await page.fill('[data-testid=input-checkin]', day(3));
    await page.click('[data-testid=btn-search]');
    await page.waitForSelector('[data-testid=hotel-card]');
  });

  await step('TS-03 filtre ve sıralama birlikte çalışır', async () => {
    await page.selectOption('[data-testid=select-sort]', 'fiyat-artan');
    await page.waitForSelector('[data-testid=hotel-card]');
    const prices = await page.locator('[data-testid=hotel-price]').allTextContents();
    const nums = prices.map(t => Number(t.replace(/[^\d]/g, '')));
    assert.deepEqual(nums, [...nums].sort((a, b) => a - b));
    await page.check('[data-testid=filter-star-5]');
    await page.click('[data-testid=btn-apply-filters]');
    await page.waitForSelector('[data-testid=result-count]');
  });

  await step('TS-03b oda tipi filtresi sonuçları daraltır ve detayda vurgulanır', async () => {
    await page.click('[data-testid=btn-clear-filters]');
    await page.waitForSelector('[data-testid=hotel-card]');
    const oncekiFiyat = Number((await page.locator('[data-testid=hotel-price]').first().textContent()).replace(/[^\d]/g, ''));
    await page.check('[data-testid=filter-roomtype-suit]');
    await page.click('[data-testid=btn-apply-filters]');
    await page.waitForSelector('[data-testid=matched-roomtypes]');
    const etiketler = await page.locator('[data-testid=matched-roomtypes]').first().textContent();
    assert.match(etiketler, /Suit/);
    const sonrakiFiyat = Number((await page.locator('[data-testid=hotel-price]').first().textContent()).replace(/[^\d]/g, ''));
    assert.ok(sonrakiFiyat > oncekiFiyat, 'Suit fiyatı en düşük fiyattan yüksek olmalı');
    assert.match(page.url(), /roomTypes=Suit/);

    await page.locator('[data-testid=hotel-card] button').first().click();
    await page.waitForSelector('[data-testid=room-selected-type]');
    await page.click('[data-testid=back-to-results]');
    await page.waitForSelector('[data-testid=hotel-card]');
    await page.click('[data-testid=btn-clear-filters]');
    await page.waitForSelector('[data-testid=hotel-card]');
  });

  await step('TS-04 oda seçimi hold alır ve sayaç başlar', async () => {
    await page.click('[data-testid=btn-clear-filters]');
    await page.waitForSelector('[data-testid=hotel-card]');
    await page.locator('[data-testid=hotel-card] button').first().click();
    await page.waitForSelector('[data-testid=room-list]');
    await page.locator('[data-testid=room-list] button:not([disabled])').first().click();
    await page.waitForSelector('[data-testid=hold-timer]');
    const timer = await page.textContent('[data-testid=hold-timer]');
    assert.match(timer, /^1[45]:\d\d$/);
  });

  await step('TS-05 ek hizmet ve kupon fiyat özetini günceller', async () => {
    const before = Number((await page.textContent('[data-testid=sum-total]')).replace(/[^\d]/g, ''));
    await page.check('[data-testid=extra-kahvalti]');
    await page.waitForFunction(b => {
      const el = document.querySelector('[data-testid=sum-total]');
      return el && Number(el.textContent.replace(/[^\d]/g, '')) === b + 400;
    }, before);
    await page.fill('[data-testid=input-coupon]', 'DEMO10');
    await page.click('[data-testid=btn-apply-coupon]');
    await page.waitForSelector('[data-testid=sum-discount]');
  });

  await step('TS-05b stoğu tükenmiş ek hizmet seçilemez', async () => {
    assert.equal(await page.isDisabled('[data-testid=extra-upgrade]'), true);
  });

  await step('TS-06 reddedilen kartta hata gösterilir, rezervasyon oluşmaz', async () => {
    await page.fill('[data-testid=input-name]', 'E2E Kullanıcı');
    await page.fill('[data-testid=input-email]', email);
    await page.fill('[data-testid=input-phone]', '+90 555 000 11 22');
    await page.fill('[data-testid=input-card]', '4000000000000002');
    await page.click('[data-testid=btn-confirm]');
    await page.fill('[data-testid=input-3ds-code]', '123456');
    await page.click('[data-testid=btn-3ds-confirm]');
    await page.waitForSelector('[data-testid=payment-error]');
    const msg = await page.textContent('[data-testid=payment-error]');
    assert.match(msg, /reddetti/);
  });

  await step('TS-07 başarılı 3DS ödemesi rezervasyonu onaylar', async () => {
    await page.fill('[data-testid=input-card]', '4111111111111111');
    await page.click('[data-testid=btn-confirm]');
    await page.fill('[data-testid=input-3ds-code]', '123456');
    await page.click('[data-testid=btn-3ds-confirm]');
    await page.waitForSelector('[data-testid=booking-success]', { timeout: 15000 });
    const code = await page.textContent('[data-testid^=code-]');
    assert.match(code.trim(), /^DEMO-[A-Z0-9]{6}$/);
  });

  await step('TS-08 üyelik kaydı yapılabilir', async () => {
    await page.goto(BASE + '/#/giris', { waitUntil: 'networkidle' });
    await page.fill('[data-testid=input-register-name]', 'E2E Üye');
    await page.fill('[data-testid=input-register-email]', 'uye-' + email);
    await page.fill('[data-testid=input-register-phone]', '+90 555 000 11 22');
    await page.fill('[data-testid=input-register-password]', 'zayif');
    await page.click('[data-testid=btn-register]');
    await page.waitForSelector('[data-testid=form-errors]');
    await page.fill('[data-testid=input-register-password]', 'Demo1234');
    await page.click('[data-testid=btn-register]');
    await page.waitForSelector('[data-testid=nav-logout]');
  });

  await step('TS-09 rezervasyon koduyla sorgulama ve iptal', async () => {
    await page.click('[data-testid=nav-logout]');
    await page.waitForSelector('[data-testid=nav-login]');           // çıkış tamamlanana kadar bekle
    await page.goto(BASE + '/#/rezervasyonlarim', { waitUntil: 'networkidle' });
    await page.waitForSelector('[data-testid=lookup-form]');
    const api = await page.evaluate(async (mail) => {
      const r = await fetch('/api/notifications?recipient=' + encodeURIComponent(mail));
      const j = await r.json();
      return (j.notifications.find(n => n.reservation_code) || {}).reservation_code;
    }, email);
    assert.ok(api, 'rezervasyon kodu bulunmalı');
    await page.fill('[data-testid=input-lookup-code]', api);
    await page.fill('[data-testid=input-lookup-email]', email);
    await page.click('[data-testid=btn-lookup]');
    await page.waitForSelector(`[data-testid=btn-cancel-${api}]`);
    await page.click(`[data-testid=btn-cancel-${api}]`);
    await page.waitForSelector('[data-testid=cancel-refund]');
    await page.click('[data-testid=btn-confirm-yes]');
    await page.waitForFunction(c => {
      const el = document.querySelector(`[data-testid=status-${c}]`);
      return el && el.textContent.includes('İptal');
    }, api, { timeout: 10000 });
  });

  await step('ekran görüntüleri alınır', async () => {
    await page.goto(BASE + '/#/', { waitUntil: 'networkidle' });
    await page.screenshot({ path: 'screenshots/01-arama.png', fullPage: true });
    await page.fill('[data-testid=input-destination]', 'Antalya');
    await page.fill('[data-testid=input-checkin]', day(3));
    await page.fill('[data-testid=input-checkout]', day(5));
    await page.click('[data-testid=btn-search]');
    await page.waitForSelector('[data-testid=hotel-card]');
    await page.screenshot({ path: 'screenshots/02-sonuclar.png', fullPage: true });
    await page.locator('[data-testid=hotel-card] button').first().click();
    await page.waitForSelector('[data-testid=room-list]');
    await page.screenshot({ path: 'screenshots/03-otel-detay.png', fullPage: true });
    await page.locator('[data-testid=room-list] button:not([disabled])').first().click();
    await page.waitForSelector('[data-testid=hold-timer]');
    await page.screenshot({ path: 'screenshots/04-rezervasyon.png', fullPage: true });
  });

  await browser.close();
  const failed = steps.filter(s => !s.ok);
  console.log(`\n${steps.length - failed.length}/${steps.length} adım başarılı`);
  process.exit(failed.length ? 1 : 0);
})().catch(e => { console.error(e); process.exit(1); });
