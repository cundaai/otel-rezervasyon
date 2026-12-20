'use strict';
/* Demo Otel Rezervasyon — hash tabanlı tek sayfa arayüz, bağımlılık yok.
   Test otomasyonu için tüm etkileşimli alanlarda kararlı data-testid değerleri vardır. */

const S = {
  token: localStorage.getItem('token') || null,
  user: null,
  search: { destination: 'İstanbul', checkin: dayISO(3), checkout: dayISO(5), adults: 2, children: 0,
            sort: 'onerilen', filters: {} },
  hold: null, quote: null, holdTimer: null,
};

function dayISO(n) { const d = new Date(); d.setDate(d.getDate() + n); return d.toISOString().slice(0, 10); }
function money(v, c = 'TRY') { return new Intl.NumberFormat('tr-TR', { style: 'currency', currency: c, maximumFractionDigits: 0 }).format(v); }
function el(html) { const t = document.createElement('template'); t.innerHTML = html.trim(); return t.content.firstElementChild; }
function $(sel, root = document) { return root.querySelector(sel); }
function $$(sel, root = document) { return [...root.querySelectorAll(sel)]; }
function esc(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

function toast(msg, ms = 3200) {
  const t = $('#toast'); t.textContent = msg; t.hidden = false;
  clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, ms);
}

async function api(method, path, body, extraHeaders = {}) {
  const headers = { 'content-type': 'application/json', ...extraHeaders };
  if (S.token) headers.authorization = 'Bearer ' + S.token;
  const res = await fetch(path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body) });
  let json = null;
  try { json = await res.json(); } catch { /* gövdesiz */ }
  return { status: res.status, body: json || {} };
}

function errorsHtml(errors) {
  if (!errors || !errors.length) return '';
  return `<div class="alert err" data-testid="form-errors"><ul style="margin:0;padding-left:18px">
    ${errors.map(e => `<li>${esc(e.message)}</li>`).join('')}</ul></div>`;
}

function stars(n) { return '★'.repeat(n) + '☆'.repeat(5 - n); }
const BOARDS = { 'oda-kahvalti': 'Oda + kahvaltı', 'yarim-pansiyon': 'Yarım pansiyon', 'her-sey-dahil': 'Her şey dahil' };
const STATUS = {
  'onaylandi': ['Onaylandı', 'ok'], 'odeme-bekliyor': ['Ödeme bekliyor', 'warn'], 'iptal': ['İptal edildi', 'err'],
  'tamamlandi': ['Tamamlandı', 'ok'], 'no-show': ['No-show', 'err'], 'basarisiz': ['Başarısız', 'err'],
};

/* --------------------------------- arama formu --------------------------------- */
function searchFormHtml() {
  const s = S.search;
  return `<form class="card" id="search-form" data-testid="search-form">
    <div class="row">
      <div><label for="f-destination">Nereye?</label>
        <input id="f-destination" data-testid="input-destination" value="${esc(s.destination)}" placeholder="Şehir veya otel adı"></div>
      <div><label for="f-checkin">Giriş tarihi</label>
        <input id="f-checkin" type="date" data-testid="input-checkin" value="${s.checkin}"></div>
      <div><label for="f-checkout">Çıkış tarihi</label>
        <input id="f-checkout" type="date" data-testid="input-checkout" value="${s.checkout}"></div>
      <div><label for="f-adults">Yetişkin</label>
        <input id="f-adults" type="number" min="1" max="9" data-testid="input-adults" value="${s.adults}"></div>
      <div><label for="f-children">Çocuk</label>
        <input id="f-children" type="number" min="0" max="4" data-testid="input-children" value="${s.children}"></div>
      <div style="display:flex;align-items:flex-end"><button type="submit" data-testid="btn-search">Ara</button></div>
    </div>
    <div id="search-errors"></div>
  </form>`;
}

function bindSearchForm(root, onSubmit) {
  const form = $('#search-form', root);
  form.addEventListener('submit', (e) => {
    e.preventDefault();
    S.search.destination = $('#f-destination').value.trim();
    S.search.checkin = $('#f-checkin').value;
    S.search.checkout = $('#f-checkout').value;
    S.search.adults = Number($('#f-adults').value);
    S.search.children = Number($('#f-children').value);
    onSubmit();
  });
}

function searchQuery(extra = {}) {
  const s = S.search, f = s.filters;
  const p = new URLSearchParams({
    destination: s.destination, checkin: s.checkin, checkout: s.checkout,
    adults: s.adults, children: s.children, sort: s.sort,
  });
  if (f.maxPrice) p.set('maxPrice', f.maxPrice);
  if (f.minRating) p.set('minRating', f.minRating);
  if (f.stars && f.stars.length) p.set('stars', f.stars.join(','));
  if (f.boards && f.boards.length) p.set('boards', f.boards.join(','));
  if (f.amenities && f.amenities.length) p.set('amenities', f.amenities.join(','));
  if (f.roomTypes && f.roomTypes.length) p.set('roomTypes', f.roomTypes.join(','));
  for (const [k, v] of Object.entries(extra)) p.set(k, v);
  return p.toString();
}

/* ----------------------------------- görünümler ---------------------------------- */
async function viewHome(app) {
  app.innerHTML = `<h1>Otelinizi bulun</h1>
    <p class="muted">Demo veri seti: İstanbul, İzmir, Antalya, Ankara, Nevşehir.</p>
    ${searchFormHtml()}`;
  bindSearchForm(app, () => { location.hash = '#/sonuclar?' + searchQuery(); });
}

async function viewResults(app, query) {
  const p = new URLSearchParams(query);
  Object.assign(S.search, {
    destination: p.get('destination') || S.search.destination,
    checkin: p.get('checkin') || S.search.checkin,
    checkout: p.get('checkout') || S.search.checkout,
    adults: Number(p.get('adults') || S.search.adults),
    children: Number(p.get('children') || S.search.children),
    sort: p.get('sort') || 'onerilen',
  });

  app.innerHTML = searchFormHtml() + `<div class="spinner" data-testid="loading">Aranıyor…</div>`;
  bindSearchForm(app, () => { location.hash = '#/sonuclar?' + searchQuery(); });

  const r = await api('GET', '/api/search?' + searchQuery());
  if (r.status === 400) {
    $('.spinner', app).remove();
    $('#search-errors').innerHTML = errorsHtml(r.body.errors);
    for (const e of r.body.errors || []) {
      const input = $(`#f-${e.field}`);
      if (input) { input.setAttribute('aria-invalid', 'true'); input.insertAdjacentElement('afterend', el(`<div class="field-error" data-testid="error-${e.field}">${esc(e.message)}</div>`)); }
    }
    return;
  }

  const data = r.body;
  const filtersHtml = `<aside class="card filters" data-testid="filters">
    <h3>Filtreler</h3>
    <label for="f-max">Maksimum toplam fiyat</label>
    <input id="f-max" type="number" data-testid="filter-maxprice" placeholder="örn. 8000" value="${S.search.filters.maxPrice || ''}">
    <h3 style="margin-top:12px">Yıldız</h3>
    ${[5, 4, 3].map(n => `<label><input type="checkbox" class="f-star" value="${n}" data-testid="filter-star-${n}"
        ${(S.search.filters.stars || []).includes(String(n)) ? 'checked' : ''}> ${stars(n)}</label>`).join('')}
    <h3 style="margin-top:12px">Oda tipi</h3>
    ${['Standart Oda', 'Deluxe Oda', 'Suit'].map(t => `<label><input type="checkbox" class="f-roomtype" value="${esc(t)}"
        data-testid="filter-roomtype-${t.split(' ')[0].toLowerCase()}" ${(S.search.filters.roomTypes || []).includes(t) ? 'checked' : ''}> ${esc(t)}</label>`).join('')}
    <h3 style="margin-top:12px">Tesis özellikleri</h3>
    ${['wifi', 'havuz', 'spa', 'otopark', 'evcil-hayvan'].map(a => `<label><input type="checkbox" class="f-amenity" value="${a}"
        data-testid="filter-amenity-${a}" ${(S.search.filters.amenities || []).includes(a) ? 'checked' : ''}> ${a}</label>`).join('')}
    <div style="margin-top:12px;display:flex;gap:8px">
      <button type="button" data-testid="btn-apply-filters">Uygula</button>
      <button type="button" class="ghost" data-testid="btn-clear-filters">Temizle</button>
    </div>
  </aside>`;

  const list = data.results.length ? data.results.map(h => `
    <article class="card hotel" data-testid="hotel-card" data-hotel-id="${h.id}">
      <div class="thumb">🏨</div>
      <div>
        <h3><a href="#/otel/${h.id}?${searchQuery()}" data-testid="hotel-link-${h.id}">${esc(h.name)}</a></h3>
        <div class="small muted">${esc(h.city)} · merkeze ${h.distanceKm} km · <span class="stars">${stars(h.stars)}</span></div>
        <div class="small" style="margin-top:6px">
          <span class="badge">${h.rating} / 10 · ${h.reviewCount} yorum</span>
          ${h.amenities.map(a => `<span class="badge">${esc(a)}</span>`).join(' ')}
        </div>
        ${(S.search.filters.roomTypes || []).length ? `<div class="small" style="margin-top:6px" data-testid="matched-roomtypes">
          Müsait oda tipi: ${(h.roomTypes || []).map(t => `<span class="badge ok">${esc(t)}</span>`).join(' ')}</div>` : ''}
      </div>
      <div>
        <div class="price" data-testid="hotel-price">${money(h.fromTotal)}</div>
        <div class="small muted" style="text-align:right">${data.nights} gece · vergi dahil</div>
        <div style="text-align:right;margin-top:8px"><a href="#/otel/${h.id}?${searchQuery()}"><button type="button">Odaları gör</button></a></div>
      </div>
    </article>`).join('') : `
    <div class="card" data-testid="empty-state">
      <h3>Sonuç bulunamadı</h3>
      <p class="muted">Seçtiğiniz kriterlere uygun müsait otel yok.</p>
      ${data.suggestions && data.suggestions.length ? `<p>Alternatif tarihler:</p><ul data-testid="date-suggestions">
        ${data.suggestions.map(s => `<li><a href="#/sonuclar?${searchQuery({ checkin: s.checkin, checkout: s.checkout })}">${s.checkin} – ${s.checkout}</a> (${s.count} otel)</li>`).join('')}
      </ul>` : ''}
    </div>`;

  $('.spinner', app).remove();
  app.insertAdjacentHTML('beforeend', `
    <div class="grid">
      ${filtersHtml}
      <div>
        <div class="card" style="display:flex;justify-content:space-between;align-items:center;gap:12px">
          <strong data-testid="result-count">${data.total} otel bulundu</strong>
          <div style="max-width:220px">
            <label for="f-sort">Sıralama</label>
            <select id="f-sort" data-testid="select-sort">
              ${[['onerilen', 'Önerilen'], ['fiyat-artan', 'Fiyat (artan)'], ['fiyat-azalan', 'Fiyat (azalan)'],
                 ['puan', 'Misafir puanı'], ['mesafe', 'Merkeze mesafe'], ['populerlik', 'Popülerlik']]
                .map(([v, t]) => `<option value="${v}" ${S.search.sort === v ? 'selected' : ''}>${t}</option>`).join('')}
            </select>
          </div>
        </div>
        ${list}
      </div>
    </div>`);

  $('#f-sort').addEventListener('change', (e) => {
    S.search.sort = e.target.value;
    location.hash = '#/sonuclar?' + searchQuery();
  });
  $('[data-testid=btn-apply-filters]').addEventListener('click', () => {
    S.search.filters = {
      maxPrice: $('#f-max').value || null,
      stars: $$('.f-star:checked').map(i => i.value),
      amenities: $$('.f-amenity:checked').map(i => i.value),
      roomTypes: $$('.f-roomtype:checked').map(i => i.value),
    };
    location.hash = '#/sonuclar?' + searchQuery();
  });
  $('[data-testid=btn-clear-filters]').addEventListener('click', () => {
    S.search.filters = {};
    location.hash = '#/sonuclar?' + searchQuery();
  });
}

async function viewHotel(app, id, query) {
  const p = new URLSearchParams(query);
  const ci = p.get('checkin') || S.search.checkin, co = p.get('checkout') || S.search.checkout;
  const adults = Number(p.get('adults') || S.search.adults), children = Number(p.get('children') || S.search.children);
  const secilenTipler = (p.get('roomTypes') || '').split(',').filter(Boolean);
  Object.assign(S.search, { checkin: ci, checkout: co, adults, children });
  if (secilenTipler.length) S.search.filters = { ...S.search.filters, roomTypes: secilenTipler };

  app.innerHTML = `<div class="spinner">Yükleniyor…</div>`;
  const r = await api('GET', `/api/hotels/${id}?checkin=${ci}&checkout=${co}&adults=${adults}&children=${children}`);
  if (!r.body.ok) { app.innerHTML = `<div class="card alert err">Otel bulunamadı.</div>`; return; }
  const { hotel, rooms, nights } = r.body;

  app.innerHTML = `
    <a href="#/sonuclar?${searchQuery()}" data-testid="back-to-results">← Sonuçlara dön</a>
    <div class="card" data-testid="hotel-detail">
      <h1>${esc(hotel.name)}</h1>
      <div class="muted small">${esc(hotel.city)} · <span class="stars">${stars(hotel.stars)}</span> ·
        merkeze ${hotel.distanceKm} km · <span class="badge">${hotel.rating} / 10</span></div>
      <div class="row" style="margin:12px 0" data-testid="gallery">
        ${hotel.images.map((_, i) => `<div class="thumb" data-testid="gallery-image-${i}">📷</div>`).join('')}
      </div>
      <p>${esc(hotel.description)}</p>
      <p class="small muted" data-testid="hotel-policies">${esc(hotel.policies)}</p>
      <div class="small" data-testid="hotel-map">📍 Konum: ${hotel.lat.toFixed(4)}, ${hotel.lng.toFixed(4)}</div>
      <div class="small" style="margin-top:8px">${hotel.amenities.map(a => `<span class="badge">${esc(a)}</span>`).join(' ')}</div>
    </div>

    <h2>${ci} – ${co} · ${nights} gece · ${adults} yetişkin${children ? ' + ' + children + ' çocuk' : ''}</h2>
    <div data-testid="room-list">
      ${[...rooms].sort((a, b) => (secilenTipler.includes(b.name) ? 1 : 0) - (secilenTipler.includes(a.name) ? 1 : 0)).map(room => `
        <div class="card room ${room.available ? '' : 'unavailable'}${secilenTipler.includes(room.name) ? ' secili-tip' : ''}" data-testid="room-${room.id}">
          <div>
            <h3>${esc(room.name)}
              ${secilenTipler.includes(room.name) ? '<span class="badge ok" data-testid="room-selected-type">Aradığınız oda tipi</span>' : ''}
              ${room.available ? '' : `<span class="badge err" data-testid="room-unavailable">${room.reason === 'kapasite' ? 'Kapasite yetersiz' : 'Müsait değil'}</span>`}</h3>
            <div class="small muted">${BOARDS[room.board] || room.board} · ${room.capacityAdults} yetişkin + ${room.capacityChildren} çocuk</div>
            <div class="small" style="margin-top:4px">${esc(room.ratePolicy || '')}</div>
            ${room.payAtHotel ? '<div class="small"><span class="badge ok">Otelde ödeme mümkün</span></div>' : ''}
            ${!room.available && room.reason === 'min-stay' ? `<div class="small" data-testid="room-minstay">Minimum ${room.minStay} gece konaklama gerekir.</div>` : ''}
          </div>
          <div style="text-align:right">
            <div class="price">${money(room.total)}</div>
            <div class="small muted">${nights} gece · gecelik ort. ${money(room.nightlyAverage)}</div>
            <button ${room.available ? '' : 'disabled'} data-room="${room.id}" data-testid="btn-select-room-${room.id}"
              style="margin-top:8px">Seç ve devam et</button>
            <div class="small field-error" role="alert" data-testid="room-hold-error-${room.id}" hidden></div>
          </div>
        </div>`).join('')}
    </div>`;

  $$('[data-room]').forEach(b => b.addEventListener('click', async () => {
    b.disabled = true;
    const hold = await api('POST', '/api/holds', { roomTypeId: Number(b.dataset.room), checkin: ci, checkout: co });
    const errBox = $(`[data-testid=room-hold-error-${b.dataset.room}]`);
    if (!hold.body.ok) {
      const msg = hold.body.message || 'Oda müsait değil.';
      toast(msg);
      // Toast kaybolur; hata kartın altında kalsın ki kullanıcı (ve test) neden ilerlenmediğini görsün.
      if (errBox) { errBox.textContent = msg; errBox.hidden = false; }
      b.disabled = false; return;
    }
    if (errBox) errBox.hidden = true;
    S.hold = { ...hold.body, roomId: Number(b.dataset.room), hotelId: Number(id), checkin: ci, checkout: co };
    location.hash = '#/rezervasyon';
  }));
}

function holdCountdown(node, expiresAt) {
  clearInterval(S.holdTimer);
  const tick = () => {
    const left = Math.max(0, Math.floor((expiresAt - Date.now()) / 1000));
    const m = String(Math.floor(left / 60)).padStart(2, '0'), s = String(left % 60).padStart(2, '0');
    node.textContent = `${m}:${s}`;
    if (left <= 0) { clearInterval(S.holdTimer); toast('Rezervasyon süresi doldu, lütfen tekrar seçin.'); location.hash = '#/sonuclar?' + searchQuery(); }
  };
  tick();
  S.holdTimer = setInterval(tick, 1000);
}

async function refreshQuote() {
  const extras = $$('.extra:checked').map(i => i.value);
  const couponCode = $('#f-coupon') ? $('#f-coupon').value.trim() : '';
  const q = await api('POST', '/api/quote', { holdId: S.hold.holdId, extras, couponCode: couponCode || null });
  if (!q.body.ok) { toast(q.body.message || 'Fiyat güncellenemedi.'); return; }
  S.quote = q.body;
  const p = q.body.price;
  $('[data-testid=price-summary]').innerHTML = `
    <dl>
      <dt>Oda tutarı (${q.body.nights} gece)</dt><dd data-testid="sum-room">${money(p.roomTotal)}</dd>
      ${q.body.extras.map(e => `<dt>${esc(e.name)}</dt><dd data-testid="sum-extra-${e.code}">${money(e.price)}</dd>`).join('')}
      ${p.longStayDiscount ? `<dt>Uzun konaklama indirimi (%15)</dt><dd data-testid="sum-long-stay-discount">-${money(p.longStayDiscount)}</dd>` : ''}
      ${p.discount ? `<dt>İndirim</dt><dd data-testid="sum-discount">-${money(p.discount)}</dd>` : ''}
      <dt class="small">İçindeki vergi</dt><dd class="small" data-testid="sum-tax">${money(p.tax)}</dd>
      <dt class="total">Toplam</dt><dd class="total" data-testid="sum-total">${money(p.total)}</dd>
    </dl>`;
  const cMsg = $('[data-testid=coupon-message]');
  if (cMsg) {
    cMsg.textContent = q.body.coupon ? q.body.coupon.message : '';
    cMsg.className = q.body.coupon && q.body.coupon.ok ? 'small' : 'small field-error';
  }
  if (q.body.rejectedExtras && q.body.rejectedExtras.length) {
    toast('Stoğu tükenen hizmet seçilemedi: ' + q.body.rejectedExtras.join(', '));
    $$('.extra').forEach(i => { if (q.body.rejectedExtras.includes(i.value)) { i.checked = false; i.disabled = true; } });
  }
}

/** Banka 3D Secure adımı — sayfa içi panel (otomasyon için prompt kullanılmaz). */
function threeDsChallenge(start) {
  return new Promise(resolve => {
    const panel = el(`<div class="card" data-testid="threeds-panel" style="border-color:var(--brand)">
      <h2>3D Secure doğrulaması</h2>
      <p class="small muted">Kart: ${esc(start.cardMasked)} · ${esc(start.hint || '')}</p>
      <div class="row">
        <div><label for="tds-code">Doğrulama kodu</label><input id="tds-code" data-testid="input-3ds-code" inputmode="numeric" autocomplete="one-time-code"></div>
        <div style="display:flex;align-items:flex-end;gap:8px">
          <button type="button" data-testid="btn-3ds-confirm">Doğrula</button>
          <button type="button" class="ghost" data-testid="btn-3ds-cancel">Vazgeç</button>
        </div>
      </div>
    </div>`);
    $('#payment-errors').after(panel);
    const input = $('#tds-code', panel);
    input.focus();
    const done = (v) => { panel.remove(); resolve(v); };
    $('[data-testid=btn-3ds-confirm]', panel).addEventListener('click', () => done(input.value.trim()));
    $('[data-testid=btn-3ds-cancel]', panel).addEventListener('click', () => done(null));
    input.addEventListener('keydown', e => { if (e.key === 'Enter') { e.preventDefault(); done(input.value.trim()); } });
  });
}

async function viewCheckout(app) {
  if (!S.hold) { location.hash = '#/'; return; }
  const detail = await api('GET', `/api/hotels/${S.hold.hotelId}?checkin=${S.hold.checkin}&checkout=${S.hold.checkout}&adults=${S.search.adults}&children=${S.search.children}`);
  const room = detail.body.rooms.find(r => r.id === S.hold.roomId);
  const extras = detail.body.extras || [];

  app.innerHTML = `
    <h1>Rezervasyonu tamamla</h1>
    <div class="alert info">Seçiminiz <strong class="timer" data-testid="hold-timer">15:00</strong> süreyle sizin için ayrıldı.</div>
    <div class="grid" style="grid-template-columns:1fr 320px">
      <div>
        <form class="card" id="guest-form" data-testid="guest-form">
          <h2>Misafir bilgileri</h2>
          <div class="row">
            <div><label for="g-name">Ad soyad *</label><input id="g-name" data-testid="input-name" value="${esc(S.user?.name || '')}"></div>
            <div><label for="g-email">E-posta *</label><input id="g-email" type="email" data-testid="input-email" value="${esc(S.user?.email || '')}"></div>
          </div>
          <div class="row" style="margin-top:8px">
            <div><label for="g-phone">Telefon *</label><input id="g-phone" data-testid="input-phone" value="${esc(S.user?.phone || '')}" placeholder="+90 5xx xxx xx xx"></div>
            <div><label for="g-note">Özel talep</label><input id="g-note" data-testid="input-note" placeholder="örn. üst kat"></div>
          </div>
          <div id="guest-errors"></div>
        </form>

        <div class="card extras">
          <h2>Ek hizmetler</h2>
          ${extras.map(e => `<label><input type="checkbox" class="extra" value="${e.code}" data-testid="extra-${e.code}"
            ${e.stock <= 0 ? 'disabled' : ''}> ${esc(e.name)} — ${money(e.price)}
            ${e.stock <= 0 ? '<span class="badge err">stok yok</span>' : ''}</label>`).join('')}
        </div>

        <div class="card">
          <h2>Ödeme</h2>
          <div class="row">
            <label style="flex:0 0 auto"><input type="radio" name="pm" value="kart" checked data-testid="pay-card" style="width:auto"> Kredi kartı (3D Secure)</label>
            ${room && room.payAtHotel ? `<label style="flex:0 0 auto"><input type="radio" name="pm" value="otelde" data-testid="pay-hotel" style="width:auto"> Otelde ödeme</label>` : ''}
          </div>
          <div id="card-fields" style="margin-top:10px">
            <div class="row">
              <div><label for="c-number">Kart numarası</label><input id="c-number" data-testid="input-card" value="4111 1111 1111 1111"></div>
              <div><label for="c-holder">Kart üzerindeki isim</label><input id="c-holder" data-testid="input-holder" value="DEMO KULLANICI"></div>
            </div>
            <div class="row" style="margin-top:8px">
              <div><label for="c-exp">Son kullanma</label><input id="c-exp" data-testid="input-expiry" value="12/30" placeholder="AA/YY"></div>
              <div><label for="c-cvv">CVV</label><input id="c-cvv" data-testid="input-cvv" value="123"></div>
            </div>
            <p class="small muted">Test kartları: 4111 1111 1111 1111 (başarılı) · 4000 0000 0000 0002 (red) · 4000 0000 0000 0069 (zaman aşımı). 3DS kodu: 123456</p>
          </div>
          <div id="payment-errors"></div>
        </div>
      </div>

      <aside>
        <div class="card summary">
          <h2>${esc(detail.body.hotel.name)}</h2>
          <div class="small muted">${esc(room ? room.name : '')} · ${S.hold.checkin} – ${S.hold.checkout}</div>
          <div style="margin:10px 0">
            <label for="f-coupon">Kupon kodu</label>
            <div style="display:flex;gap:6px">
              <input id="f-coupon" data-testid="input-coupon" placeholder="DEMO10">
              <button type="button" class="ghost" data-testid="btn-apply-coupon">Uygula</button>
            </div>
            <div class="small" data-testid="coupon-message"></div>
          </div>
          <div data-testid="price-summary"></div>
          <button style="width:100%;margin-top:12px" data-testid="btn-confirm">Rezervasyonu tamamla</button>
        </div>
      </aside>
    </div>`;

  holdCountdown($('[data-testid=hold-timer]'), S.hold.expiresAt);
  await refreshQuote();

  $$('.extra').forEach(i => i.addEventListener('change', refreshQuote));
  $('[data-testid=btn-apply-coupon]').addEventListener('click', refreshQuote);
  $$('input[name=pm]').forEach(r => r.addEventListener('change', () => {
    $('#card-fields').style.display = $('input[name=pm]:checked').value === 'kart' ? '' : 'none';
  }));

  $('[data-testid=btn-confirm]').addEventListener('click', async (ev) => {
    const btn = ev.currentTarget;
    $('#guest-errors').innerHTML = ''; $('#payment-errors').innerHTML = '';
    $$('[data-testid^=error-]').forEach(n => n.remove());
    $$('input[aria-invalid]').forEach(n => n.removeAttribute('aria-invalid'));

    const guest = {
      name: $('#g-name').value.trim(), email: $('#g-email').value.trim(),
      phone: $('#g-phone').value.trim(), note: $('#g-note').value.trim(),
    };
    const paymentMethod = $('input[name=pm]:checked').value;
    const extras = $$('.extra:checked').map(i => i.value);
    const couponCode = $('#f-coupon').value.trim() || null;

    btn.disabled = true; btn.textContent = 'İşleniyor…';
    try {
      let payment = null;
      if (paymentMethod === 'kart') {
        const start = await api('POST', '/api/payments/3ds/start', {
          cardNumber: $('#c-number').value, holder: $('#c-holder').value,
          expiry: $('#c-exp').value, cvv: $('#c-cvv').value, amount: S.quote.price.total,
        });
        if (!start.body.ok) { $('#payment-errors').innerHTML = `<div class="alert err" data-testid="payment-error">${esc(start.body.message)}</div>`; return; }
        const code = await threeDsChallenge(start.body);
        if (code === null) return;
        const conf = await api('POST', '/api/payments/3ds/confirm', { challengeId: start.body.challengeId, code });
        if (!conf.body.ok) { $('#payment-errors').innerHTML = `<div class="alert err" data-testid="payment-error">${esc(conf.body.message)}</div>`; return; }
        payment = conf.body;
      }
      const idem = 'web-' + S.hold.holdId;
      const r = await api('POST', '/api/reservations', {
        holdId: S.hold.holdId, guest, extras, couponCode, paymentMethod, payment,
        adults: S.search.adults, children: S.search.children,
      }, { 'idempotency-key': idem });

      if (!r.body.ok) {
        if (r.body.errors) {
          $('#guest-errors').innerHTML = errorsHtml(r.body.errors);
          for (const e of r.body.errors) {
            const input = $('#g-' + e.field);
            if (input) { input.setAttribute('aria-invalid', 'true'); input.insertAdjacentElement('afterend', el(`<div class="field-error" data-testid="error-${e.field}">${esc(e.message)}</div>`)); }
          }
        } else {
          $('#payment-errors').innerHTML = `<div class="alert err" data-testid="booking-error">${esc(r.body.message || 'Rezervasyon oluşturulamadı.')}</div>`;
        }
        return;
      }
      clearInterval(S.holdTimer);
      S.hold = null;
      location.hash = '#/onay/' + r.body.reservation.code + '?email=' + encodeURIComponent(guest.email);
    } finally {
      btn.disabled = false; btn.textContent = 'Rezervasyonu tamamla';
    }
  });
}

function reservationCard(res) {
  const [label, cls] = STATUS[res.status] || [res.status, ''];
  return `<div class="card" data-testid="reservation-${res.code}">
    <div style="display:flex;justify-content:space-between;gap:12px;flex-wrap:wrap">
      <div>
        <h3>${esc(res.hotel.name)} <span class="badge ${cls}" data-testid="status-${res.code}">${label}</span></h3>
        <div class="small muted">${esc(res.room.name)} · ${res.checkin} – ${res.checkout} · ${res.nights} gece</div>
        <div class="small">Rezervasyon kodu: <strong data-testid="code-${res.code}">${res.code}</strong></div>
        <div class="small muted">${esc(res.room.ratePolicy || '')}</div>
      </div>
      <div style="text-align:right">
        <div class="price">${money(res.price.total, res.price.currency)}</div>
        ${res.refundAmount != null ? `<div class="small">İade: ${money(res.refundAmount)}</div>` : ''}
        <div style="margin-top:8px;display:flex;gap:6px;justify-content:flex-end">
          <button class="ghost" data-voucher="${res.code}" data-testid="btn-voucher-${res.code}">Voucher</button>
          ${res.status === 'onaylandi' || res.status === 'odeme-bekliyor'
            ? `<button class="danger" data-cancel="${res.code}" data-email="${esc(res.guest.email)}" data-testid="btn-cancel-${res.code}">İptal et</button>` : ''}
        </div>
      </div>
    </div>
  </div>`;
}

/** Sayfa içi onay kutusu — window.confirm yerine (otomasyon dostu). */
function confirmPanel(anchor, innerHtml) {
  return new Promise(resolve => {
    const panel = el(`<div class="card" data-testid="confirm-panel" style="border-color:var(--err)">
      ${innerHtml}
      <div style="display:flex;gap:8px;margin-top:10px">
        <button type="button" class="danger" data-testid="btn-confirm-yes">Evet, iptal et</button>
        <button type="button" class="ghost" data-testid="btn-confirm-no">Vazgeç</button>
      </div></div>`);
    anchor.closest('.card').after(panel);
    const done = v => { panel.remove(); resolve(v); };
    $('[data-testid=btn-confirm-yes]', panel).addEventListener('click', () => done(true));
    $('[data-testid=btn-confirm-no]', panel).addEventListener('click', () => done(false));
  });
}

function bindReservationActions(root, reload) {
  $$('[data-cancel]', root).forEach(b => b.addEventListener('click', async () => {
    const code = b.dataset.cancel, email = b.dataset.email;
    const pre = await api('POST', `/api/reservations/${code}/cancel-preview`, { email });
    if (!pre.body.ok) { toast('İptal bilgisi alınamadı.'); return; }
    const q = pre.body.quote;
    const onay = await confirmPanel(b, `
      <h3>İptal onayı</h3>
      <p class="small">${esc(q.policy)}</p>
      <div class="summary"><dl>
        <dt>Kesinti</dt><dd data-testid="cancel-fee">${money(q.fee)}</dd>
        <dt class="total">İade edilecek</dt><dd class="total" data-testid="cancel-refund">${money(q.refund)}</dd>
      </dl></div>`);
    if (!onay) return;
    const r = await api('POST', `/api/reservations/${code}/cancel`, { email });
    if (!r.body.ok) { toast(r.body.message || 'İptal edilemedi.'); return; }
    toast(`Rezervasyon iptal edildi. İade: ${money(r.body.quote.refund)}`);
    reload();
  }));
  $$('[data-voucher]', root).forEach(b => b.addEventListener('click', async () => {
    const n = await api('GET', '/api/notifications?recipient=' + encodeURIComponent(b.closest('[data-testid^=reservation-]').dataset.email || ''));
    const w = window.open('', '_blank');
    const code = b.dataset.voucher;
    const r = await api('GET', `/api/reservations/${code}`);
    const res = r.body.reservation;
    w.document.write(`<pre style="font:14px/1.6 monospace;padding:24px">
DEMO OTEL — VOUCHER
Rezervasyon kodu : ${res.code}
Tesis            : ${res.hotel.name} (${res.hotel.city})
Oda              : ${res.room.name}
Giriş / Çıkış    : ${res.checkin} / ${res.checkout} (${res.nights} gece)
Misafir          : ${res.guest.name}
Durum            : ${(STATUS[res.status] || [res.status])[0]}
Toplam           : ${res.price.total} ${res.price.currency} (vergi dahil)
</pre>`);
    w.document.close();
  }));
}

async function viewConfirmation(app, code, query) {
  const email = new URLSearchParams(query).get('email') || '';
  const r = await api('GET', `/api/reservations/${code}?email=${encodeURIComponent(email)}`);
  if (!r.body.ok) { app.innerHTML = `<div class="card alert err">Rezervasyon bulunamadı.</div>`; return; }
  const res = r.body.reservation;
  app.innerHTML = `
    <div class="alert ok" data-testid="booking-success">Rezervasyonunuz oluşturuldu. Onay e-postası ${esc(res.guest.email)} adresine gönderildi.</div>
    ${reservationCard(res)}
    <div class="card">
      <h2>Fiyat dökümü</h2>
      <table>
        <tr><td>Oda tutarı</td><td style="text-align:right">${money(res.price.roomTotal)}</td></tr>
        ${res.extras.map(e => `<tr><td>${esc(e.name)}</td><td style="text-align:right">${money(e.price)}</td></tr>`).join('')}
        ${res.price.discount ? `<tr><td>İndirim${res.couponCode ? ' (' + esc(res.couponCode) + ')' : ''}</td><td style="text-align:right">-${money(res.price.discount)}</td></tr>` : ''}
        <tr><td>İçindeki vergi</td><td style="text-align:right">${money(res.price.tax)}</td></tr>
        <tr><th>Toplam</th><th style="text-align:right">${money(res.price.total)}</th></tr>
      </table>
      ${res.payments.length ? `<p class="small muted" style="margin-top:10px">Ödeme: ${esc(res.paymentMethod)} ${res.payments[0].card_last4 ? '· kart sonu ' + res.payments[0].card_last4 : ''} · referans ${esc(res.payments[0].gateway_ref || '-')}</p>` : ''}
    </div>
    <a href="#/"><button class="ghost">Yeni arama</button></a>`;
  bindReservationActions(app, () => viewConfirmation(app, code, query));
}

async function viewMyReservations(app) {
  if (!S.token) { app.innerHTML = `<div class="card">Rezervasyonlarınızı görmek için <a href="#/giris">giriş yapın</a>. Üye değilseniz rezervasyon kodunuzla sorgulayabilirsiniz.</div>` + lookupFormHtml(); bindLookup(app); return; }
  const r = await api('GET', '/api/me/reservations');
  if (r.status === 401) { S.token = null; localStorage.removeItem('token'); location.hash = '#/giris'; return; }
  const { upcoming, past } = r.body;
  app.innerHTML = `<h1>Rezervasyonlarım</h1>
    <h2>Gelecek (${upcoming.length})</h2>
    <div data-testid="upcoming">${upcoming.map(reservationCard).join('') || '<div class="card muted">Yaklaşan rezervasyonunuz yok.</div>'}</div>
    <h2>Geçmiş (${past.length})</h2>
    <div data-testid="past">${past.map(reservationCard).join('') || '<div class="card muted">Geçmiş rezervasyonunuz yok.</div>'}</div>`;
  bindReservationActions(app, () => viewMyReservations(app));
}

function lookupFormHtml() {
  return `<form class="card" id="lookup-form" data-testid="lookup-form">
    <h2>Rezervasyon sorgula</h2>
    <div class="row">
      <div><label for="l-code">Rezervasyon kodu</label><input id="l-code" data-testid="input-lookup-code" placeholder="DEMO-XXXXXX"></div>
      <div><label for="l-email">E-posta</label><input id="l-email" data-testid="input-lookup-email"></div>
      <div style="display:flex;align-items:flex-end"><button data-testid="btn-lookup">Sorgula</button></div>
    </div>
  </form>`;
}
function bindLookup(app) {
  $('#lookup-form', app).addEventListener('submit', (e) => {
    e.preventDefault();
    const code = $('#l-code').value.trim().toUpperCase();
    const email = $('#l-email').value.trim();
    location.hash = `#/onay/${code}?email=${encodeURIComponent(email)}`;
  });
}

async function viewLogin(app) {
  app.innerHTML = `
    <div class="grid" style="grid-template-columns:1fr 1fr">
      <form class="card" id="login-form" data-testid="login-form">
        <h2>Giriş yap</h2>
        <div><label for="li-email">E-posta</label><input id="li-email" type="email" data-testid="input-login-email"></div>
        <div style="margin-top:8px"><label for="li-pass">Şifre</label><input id="li-pass" type="password" data-testid="input-login-password"></div>
        <label style="margin-top:8px;display:flex;gap:6px;align-items:center"><input type="checkbox" id="li-remember" data-testid="input-remember" style="width:auto"> Beni hatırla</label>
        <div id="login-errors"></div>
        <button style="margin-top:10px" data-testid="btn-login">Giriş yap</button>
      </form>
      <form class="card" id="register-form" data-testid="register-form">
        <h2>Üye ol</h2>
        <div><label for="r-name">Ad soyad</label><input id="r-name" data-testid="input-register-name"></div>
        <div style="margin-top:8px"><label for="r-email">E-posta</label><input id="r-email" type="email" data-testid="input-register-email"></div>
        <div style="margin-top:8px"><label for="r-phone">Telefon</label><input id="r-phone" data-testid="input-register-phone" placeholder="+90 5xx xxx xx xx"></div>
        <div style="margin-top:8px"><label for="r-pass">Şifre</label><input id="r-pass" type="password" data-testid="input-register-password">
          <div class="small muted">En az 8 karakter, 1 büyük harf, 1 rakam.</div></div>
        <div id="register-errors"></div>
        <button style="margin-top:10px" data-testid="btn-register">Üye ol</button>
      </form>
    </div>`;

  $('#login-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    // İstek sürerken ikinci basış ikinci hatalı deneme sayılmasın: düğme kapanır ve form cevap gelene kadar meşgul görünür.
    const form = $('#login-form'); const btn = $('[data-testid="btn-login"]');
    if (form.getAttribute('aria-busy') === 'true') return;
    form.setAttribute('aria-busy', 'true'); btn.disabled = true; btn.textContent = 'Giriş deneniyor…';
    let r;
    try {
      r = await api('POST', '/api/auth/login', {
        email: $('#li-email').value.trim(), password: $('#li-pass').value, remember: $('#li-remember').checked,
      });
    } finally {
      form.removeAttribute('aria-busy'); btn.disabled = false; btn.textContent = 'Giriş yap';
    }
    if (!r.body.ok) {
      $('#login-errors').innerHTML = `<div class="alert err" data-testid="login-error">${esc(r.body.message)}
        ${r.body.remainingAttempts != null ? `<div class="small">Kalan deneme: ${r.body.remainingAttempts}</div>` : ''}</div>`;
      return;
    }
    S.token = r.body.token; S.user = r.body.user; localStorage.setItem('token', S.token);
    updateNav(); toast('Giriş yapıldı.'); location.hash = '#/rezervasyonlarim';
  });

  $('#register-form').addEventListener('submit', async (e) => {
    e.preventDefault();
    const r = await api('POST', '/api/auth/register', {
      name: $('#r-name').value.trim(), email: $('#r-email').value.trim(),
      phone: $('#r-phone').value.trim(), password: $('#r-pass').value,
    });
    if (!r.body.ok) {
      $('#register-errors').innerHTML = r.body.errors ? errorsHtml(r.body.errors)
        : `<div class="alert err" data-testid="register-error">${esc(r.body.message)}</div>`;
      return;
    }
    S.token = r.body.token; S.user = r.body.user; localStorage.setItem('token', S.token);
    updateNav();
    toast('Kayıt tamamlandı, doğrulama e-postası gönderildi.');
    location.hash = '#/rezervasyonlarim';
  });
}

function updateNav() {
  const a = $('#nav-auth');
  if (S.token) {
    a.textContent = 'Çıkış yap'; a.href = '#'; a.dataset.testid = 'nav-logout';
    a.onclick = async (e) => {
      e.preventDefault();
      await api('POST', '/api/auth/logout', {});
      S.token = null; S.user = null; localStorage.removeItem('token');
      updateNav(); toast('Çıkış yapıldı.'); location.hash = '#/';
    };
  } else {
    a.textContent = 'Giriş yap'; a.href = '#/giris'; a.dataset.testid = 'nav-login'; a.onclick = null;
  }
}

/* ------------------------------------ router ------------------------------------ */
async function router() {
  const app = $('#app');
  const raw = location.hash.replace(/^#/, '') || '/';
  const [path, query] = raw.split('?');
  const parts = path.split('/').filter(Boolean);
  clearInterval(S.holdTimer);
  window.scrollTo(0, 0);

  try {
    if (!parts.length) return viewHome(app);
    if (parts[0] === 'sonuclar') return viewResults(app, query);
    if (parts[0] === 'otel') return viewHotel(app, parts[1], query);
    if (parts[0] === 'rezervasyon') return viewCheckout(app);
    if (parts[0] === 'onay') return viewConfirmation(app, parts[1], query);
    if (parts[0] === 'rezervasyonlarim') return viewMyReservations(app);
    if (parts[0] === 'giris') return viewLogin(app);
    app.innerHTML = `<div class="card">Sayfa bulunamadı. <a href="#/">Ana sayfaya dön</a></div>`;
  } catch (e) {
    app.innerHTML = `<div class="card alert err">Beklenmeyen bir hata oluştu: ${esc(e.message)}</div>`;
  }
}

window.addEventListener('hashchange', router);
window.addEventListener('DOMContentLoaded', async () => {
  updateNav();
  if (S.token) {
    const me = await api('GET', '/api/me');
    if (me.body.ok) S.user = me.body.user; else { S.token = null; localStorage.removeItem('token'); updateNav(); }
  }
  const h = await api('GET', '/api/health');
  $('#build-info').textContent = 'v' + (h.body.version || '-');
  router();
});
