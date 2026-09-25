// Copy to app-config.js and fill in before building a release.
// app-config.js is gitignored — the key must not be committed.
//
// Local development: skip this entirely. Without app-config.js the app talks to
// http://127.0.0.1:8000 and sends no app key, which is what the dev backend expects.
//
// Release build (desktop or Android):
//   1. cp www/assets/app-config.example.js www/assets/app-config.js
//   2. Paste the SAME key you set as MARMATA_APP_KEY in backend/.env on the server.
//   3. npm run dist            (desktop)
//      npm run android:sync    (Android, then rebuild in Android Studio)
window.MARMATA_API_BASE_URL = 'https://matamemorial.com';
window.MARMATA_APP_KEY = 'PASTE_THE_SAME_KEY_AS_backend/.env_MARMATA_APP_KEY';
