# Kharcha & Udhaar

A 9:16 mobile-first, ultra-light, **100% offline-first PWA** for personal daily expense (`Kharcha`) and peer debt (`Udhaar`) tracking. Zero backend, zero login, zero ads, zero analytics, and zero external dependencies.

## Features

- **Local-Only IndexedDB Storage**: All records live strictly on your device inside `kharcha_udhaar_db` (`expenses`, `people`, `udhaar`, `meta`). Nothing is ever transmitted over the network.
- **Exact Integer Paise Math**: Every amount is stored as a positive safe integer in paise (e.g., `₹125.50` = `12550`) to eliminate floating-point rounding drift.
- **Kharcha Screen**: Month total, daily average, quick month switcher, `Local Only` badge, search + category chips (`Chai`, `Auto`, `Rashan`, `Food`, `Bills`, `Other`), 30-item fast initial render with load-more, tap-to-edit, and touch swipe-left to delete.
- **Udhaar Screen**: Total `Lena hai (+₹...)` / `Dena hai (−₹...)`, net balance, per-person ledger cards, inline person creation, full chronological history, and one-tap **Mark Settled** (appends a balancing settlement entry so history stays intact and balance hits exact `0`).
- **Summary Screen**: Monthly Kharcha vs Udhaar inline SVG bars, ranked top-spending categories, and top pending balances.
- **Vault & Backup**: JSON export/import (strict validation with Merge or Replace), RFC 4180 CSV export, Web Share API with download fallback, double-confirmation `Clear Local Data`, storage footprint readout, and Android/iOS install instructions.
- **Mobile-Native Polish**: `100dvh` shell, `viewport-fit=cover` safe-area insets, `interactive-widget=resizes-content`, 16px+ inputs (no iOS zoom), zero tap-highlight flash, `overscroll-behavior` containment, gated `:hover`, `tabular-nums`, and reduced-motion support.

## Project Structure

```text
kharcha-udhaar/
├── index.html                  # App shell & bottom sheet containers
├── styles.css                  # Dark obsidian + emerald/teal design system
├── manifest.json               # Standalone portrait PWA manifest
├── sw.js                       # Versioned app-shell Service Worker
├── js/
│   ├── app.js                  # Screens, keypad, swipe gestures, event handlers
│   ├── db.js                   # IndexedDB storage abstraction layer
│   ├── money.js                # Exact integer-paise math & Indian formatting
│   ├── export.js               # JSON/CSV export, validation, Web Share helper
│   └── icons.js                # Single-stroke inline SVG icon registry
└── icons/
    ├── icon.svg
    ├── icon-192.png
    ├── icon-512.png
    └── icon-maskable-512.png
```

## Run & Test Locally

No build step is required. Serve the folder over `http://localhost` (Service Workers require `localhost` or HTTPS):

```bash
# Option A: Python
python -m http.server 8080

# Option B: Node (npx)
npx serve -l 8080 .
```

Then open `http://localhost:8080` in Chrome or Safari.

### Testing on a real phone

1. Find your computer's LAN IP (e.g., `192.168.1.10`) and start the server bound to all interfaces: `python -m http.server 8080 --bind 0.0.0.0`.
2. Open `http://<LAN-IP>:8080` on your phone. Note: Service Worker installation and `beforeinstallprompt` require **HTTPS** (deploy free on GitHub Pages, Cloudflare Pages, or Netlify for full standalone install + airplane-mode testing).
3. Test offline mode in Chrome DevTools: **Application → Service Workers** (verify active), then check **Offline** and reload — the full app shell loads immediately.

## Android APK Build (Automatic Offline Local Notifications)

This project includes a native **Capacitor Android project** (`android/`) with `@capacitor/local-notifications` so Udhaar reminders use **real Android OS AlarmManager alarms** (fires offline even when the app is completely closed or after a phone reboot).

### Option 1: Build APK on GitHub (No Android Studio needed)
1. Push this folder to a GitHub repository (`main` branch).
2. Open the **Actions** tab → **Build Android APK** workflow runs automatically (`.github/workflows/build-apk.yml`).
3. Download **`Kharcha-Udhaar-APK`** (`app-debug.apk`) and install it on your Android phone.

### Option 2: Build locally with Android Studio
```bash
npm run cap:sync
npm run cap:open
```
In Android Studio: **Build → Build Bundle(s) / APK(s) → Build APK(s)**.

## Storage Footprint & Cache Versioning

- **App Shell Cache** (`kharcha-udhaar-shell-v1` in `sw.js`): ~131 KB total unminified (HTML, CSS, 5 ES modules, manifest, and PNG/SVG icons; ~30 KB gzipped over the wire).
- **Updating the app**: Bump `CACHE_VERSION` in `sw.js` (e.g., `v2`). On activation, old caches are automatically deleted.
- **User data**: Roughly ~160–220 bytes per expense/udhaar entry in IndexedDB (1,000 entries ≈ ~200 KB).
