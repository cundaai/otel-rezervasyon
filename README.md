# Otel Rezervasyon

Otel zincirimizin rezervasyon sitesi: otel arama, müsaitlik, rezervasyon, ödeme, üyelik ve iptal.
Harici bağımlılık yoktur; yalnız Node.js 22 standart kütüphanesi (`node:sqlite`) kullanılır.

## Çalıştırma

```bash
npm start        # http://localhost:3000
npm test         # birim ve API testleri
```

## Ortamlar

| Ortam | Adres | Ne zaman güncellenir |
|---|---|---|
| Önizleme | https://otel-gh-preview.azurewebsites.net | pull request (dalın kodu) |
| Test | https://otel-gh-test.azurewebsites.net | `main`'e birleştirme |

## Çalışma şekli

1. İş GitHub'da issue olarak açılır ve Projects panosunda (Otel Rezervasyon) izlenir; kabul kriterleri issue'dadır.
2. Test case'leri TestingOps'tadır; issue'ya bağlıdır ve issue'daki TestingOps yorumunda görünür.
3. Dal issue'dan açılır: `feature/<issue no>-<kısa ad>` (IntelliJ'de *Open Task* ya da issue'da *Create a branch*).
4. Pull request `main`'e açılır ve issue'yu kapatır (`Closes #<no>`). Derleme ve TestingOps kontrolü (*TestingOps impact*) yeşil olmadan birleşmez.
5. Pull request dalı önizleme ortamına kurulur; TestingOps etkilenen testleri orada koşar (`@testingops validate`).
6. `main` test ortamına kurulur; ortamın TestingOps deploy kapısı testler geçmeden deploy'u bekletir.

## Mimari

| Dosya | Sorumluluk |
|---|---|
| `src/server.js` | HTTP sunucusu ve API uçları |
| `src/rules.js` | İş kuralları (saf fonksiyonlar) |
| `src/store.js` | Arama, müsaitlik, rezervasyon |
| `src/db.js` | SQLite şeması ve demo veri |
| `src/auth.js`, `src/payments.js` | Üyelik ve ödeme |
| `public/` | Tek sayfalık arayüz |
