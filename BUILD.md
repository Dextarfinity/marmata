# Building MARMATA

The app is one web codebase (`www/`) packaged two ways: **desktop** via
electron-builder and **mobile (Android)** via Capacitor + Android Studio.

The Python backend (`backend/`) is **not** bundled into either build — run it
separately (`uvicorn app.main:app`) and point the frontend at it (see
"Backend URL" below).

---

## Prerequisites

```bash
npm install        # installs electron, electron-builder, and Capacitor
```

- Node 18+ (have: v24)
- For Android: **Android Studio** (brings its own JDK + Android SDK)

---

## Desktop (Electron, electron-builder)

```bash
npm run pack       # fast unpacked build -> dist-desktop/win-unpacked/MARMATA.exe
npm run dist       # full installer      -> dist-desktop/MARMATA Setup <ver>.exe
```

- `npm run pack` produces a ready-to-run folder (no installer) — quickest to test.
- `npm run dist` produces a Windows NSIS installer (`.exe`).
- Output goes to `dist-desktop/`.
- Config lives under the `"build"` key in `package.json`
  (`appId: com.marmata.app`, target: `nsis` on Windows, `AppImage`/`dmg` on Linux/mac).

The packaged app still expects the backend at `http://127.0.0.1:8000`, so start
`uvicorn` on the same machine before launching.

---

## Mobile (Android via Capacitor + Android Studio)

```bash
npm run android:add     # one-time: scaffolds the native project into android/
npm run android:sync    # copies www/ + plugins into the native project (re-run after web changes)
npm run android:open    # opens android/ in Android Studio
```

Then in Android Studio: **Run ▶** (device/emulator) or
**Build → Build Bundle(s)/APK(s) → Build APK(s)** for a shareable `.apk`.

Whenever you change anything under `www/`, run `npm run android:sync` (or
`npm run mobile:sync`) and rebuild.

### Backend URL (REQUIRED for mobile)

On a phone, `127.0.0.1` is the phone itself — it can't reach your PC. If the app
still points at localhost you'll get **"Cannot reach the server…"** on login
(previously this showed as a misleading "invalid username or password"). Point
the app at your PC's LAN address:

1. **Find your PC's IP** — run `ipconfig` on the PC, use the IPv4 like `192.168.1.20`.
2. **Set it once** in `www/assets/common.js`, near the top:
   ```js
   const MOBILE_API_BASE_URL = 'http://192.168.1.20:8000';
   ```
   This is used only on the native mobile build; desktop/web keep localhost.
3. **Run the backend on all interfaces** (not just localhost):
   ```bash
   cd backend && npm run start:lan      # uvicorn --host 0.0.0.0 --port 8000
   ```
   and allow port 8000 through the Windows Firewall (or `netsh advfirewall
   firewall add rule name="MARMATA 8000" dir=in action=allow protocol=TCP localport=8000`).
4. **Re-sync + rebuild**: `npm run android:sync`, then Run/Build in Android Studio.

Already handled for you (no action needed): the pages' CSP `connect-src` now
allows `http:`/`https:` hosts, and the Android manifest sets
`usesCleartextTraffic="true"` so plain-HTTP LAN calls aren't blocked.

Both the phone and PC must be on the **same Wi-Fi** (and the network must not
isolate clients — some guest/public Wi-Fi blocks device-to-device traffic).

### Native notifications on mobile

`@capacitor/local-notifications` is already a dependency. After `android:sync`,
the plugin is available and `Marmata.deviceNotify` automatically uses it for the
device notification panel. No code change needed.
