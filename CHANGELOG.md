# Changelog

## v1.1.0 — Security & Production Hardening
Hardened against applicable checks from the *103 Things Developers Should Know Before Shipping to Production* checklist:
- **CSP & XSS Hardening**: Externalized theme bootstrap (`js/theme-init.js`), enforced strict `Content-Security-Policy` (`script-src 'self'`, `object-src 'none'`, `form-action 'none'`), `Referrer-Policy: no-referrer`, and `X-Content-Type-Options: nosniff`.
- **CSV Formula Injection Protection**: Neutralized leading `=`, `+`, `-`, `@`, `\t`, `\r` cells in exported CSV files.
- **Upload & Schema Limits**: Added 5 MB hard file-size limit, record-count caps, `MAX_PAISE` bounds, and prototype-pollution key filtering (`__proto__`, `constructor`, `prototype`) in JSON backup import.
- **Idempotency & Debouncing**: Added double-tap save locks on expense/udhaar forms and 150ms debouncing on expense search.
- **Privacy & Security Sheet**: Added clear local-only Privacy Policy & security summary inside Vault.
- **Automated Tests & CI Gate**: Added `tests/core.test.mjs` (`npm test`) and gated GitHub Actions APK releases on passing tests.

## v1.0.0 — Initial Release
- 100% offline-first 9:16 mobile PWA + Capacitor Android APK.
- Dark & Light theme toggle with persisted preference.
- Exact integer-paise math (INR ₹), IndexedDB storage, JSON/CSV backup & restore.
- Native Android `@capacitor/local-notifications` Udhaar reminders.
