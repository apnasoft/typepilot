# ⌨️ **TypePilot** — Offline Hindi/English Typing Tutor

> A single-page, zero-dependency Vue 2 SPA that lets you practice typing for government exams (CPCT, SSC, court clerk) **completely offline**. Works on **Windows** (`start‑typepilot.bat`) and **Android** (standalone APK built from JDK 21 + Android SDK tools). All data lives in a self-contained SQLite DB (`data/tgurudb.db`). No internet required.

🔗 **Live demo:** [typepilot.netlify.app](https://typepilot.netlify.app)

---

![Typing demo](docs/screenshots/typing-demo.gif)

## ✨ Features

- 🌐 **Three languages** — Hindi, Punjabi & English layouts
- 📚 **Guided lessons** — raavi, gail, eng, asees, kruti, inscript, bamini, marathi, mclbharathi
- 🖊️ **Exam Practice mode** — simulate real test conditions with selectable durations
- ⏱️ **Selectable test length** — pick your test duration
- 📊 **Live typing stats** — speed (WPM), accuracy, error count
- 🔒 **Fully offline** — no external network calls; DB bundled locally
- 💾 **Preserve existing user data** — `users`, `plans`, `subscription` seed schema untouched; additive `user_auth` table for passwords

---

## 🛠️ Tech Stack

| Layer | Technology |
|---|---|
| Frontend | HTML, CSS, JavaScript (single page) |
| Backend | Node.js, Express.js (static+API server) |
| Database | SQLite (node:sqlite, built-in) |
| API | REST `/api/...` |

---

## 📁 Project Structure

```
typepilot/
├── index.html          # SPA entry (no Cloudflare beacon, HTTrack comments removed)
├── css/
│   ├── app.dd77add3.css   # static styles (Google Fonts @import stripped)
│   └── typepilot-custom607e.css   # local @font-face for Russo One
├── js/
│   ├── app.25b77aab176d.js   # Vue bundle (keypress-only input)
│   └── typepilot-lessons607e.js   # lesson manager
├── server/
│   ├── server.js         # Node static+SQLite API server (port 3000, --open browser launch)
│   ├── package.json      # scripts: start, start:open
│   └── data/
│       └── tgurudb.db    # bundled 4 MB SQLite DB (394 lessons, 18 types)
├── android/
│   ├── app/src/main/java/com/typepilot/offline/MainActivity.java
│   ├── assets/
│   │   ├── index.html
│   │   ├── native-bridge.js   # XHR/fetch shim + soft-keyboard proxy + menu items
│   │   ├── manifest.webmanifest
│   │   ├── service-worker.js
│   │   ├── css/*.css
│   │   ├── js/*.js
│   │   ├── fonts/RussoOne-Regular.ttf … element-icons.woff/.ttf
│   │   └── img/typepilot-icon-192.png / typepilot-icon-512.png
│   └── resources/...
└── data/
    └── tgurudb.db        # copied from C:\Users\JS\tgurudb.db (4067 KB)
```

### Config options (server.js CLI)

```bash
node server.js                     # default: http://localhost:3000
node server.js --db "C:\\path\\to\\tgurudb.db"
node server.js --open              # opens browser automatically
node server.js --port 4000 TYPEPILOT_DB=/path/to/tgurudb.db
```

- Default DB path: `./data/tgurudb.db` (bundled). Override with `--db` or env var `TYPEPILOT_DB`.
- Static file whitelist: `index.html`, `manifest.webmanifest`, `service-worker.js`, `css/`, `js/`, `fonts/`, `img/` (403 otherwise).
- Cache-Control: `no-store` on API and static files.

---

## 🚀 Getting Started

### Windows (double-click launcher)

1. Open folder `C:\Users\JS\Documents\GitHub\typepilot`
2. Run **`start-typepilot.bat`** (or double-click it):
   ```bat
   @echo off
   setlocal
   cd /d "%~dp0"
   title TypePilot Offline Server
   ...
   %NODE_EXE% server.js --open %*
   ```
3. Your browser launches at **`http://localhost:3000`** — dashboard loads, lessons appear, register/login flow works.

### Android (APK)

1. Build with `build-apk.js` (JDK 21 + Android SDK 36 tools):
   ```bash
   node build-apk.js
   ```
   → produces `android/output/TypePilot.apk` (debug keystore generated).
2. Install on emulator/device:
   ```bash
   adb install -r android/output/TypePilot.apk
   ```
3. Launch the APK. WebView serves the SPA from `file:///android_asset/...` (no internet permission needed). Tap **"Import DB"** to load `tgurudb.db` via SAF, or **"Reset to Bundled DB"** to restore the bundled copy.

> **No internet permission required** — all assets are bundled into the APK.

---

## 🔌 API Overview

All endpoints are exposed under `/api/<endpoint>` and also accept `/api/api/<endpoint>`. Auth uses Bearer token stored in `localStorage.token`.

| Method | Endpoint | Body | Description |
|---|---|---|---|
| POST | `/api/checkvalidity` | `{email}` | returns `"Active"` |
| POST | `/api/getuserdetail` | `{email}` | `[{id,name,email,phone,created_at}]` |
| GET | `/api/useraccount?email=` | — | `[{plan_id,price,duration,subscription_id,...}]` |
| GET | `/api/plans` | — | `[{plan_id,price,duration}]` |
| POST | `/api/register` | `{email,password,name,phone}` | creates user |
| POST | `/api/changepassword` | `{email,password,newpass}` | updates hash |
| POST | `/api/auth/signin` | `{email,password}` | returns `{token}` |
| GET | `/api/auth/me` | — | `{name,email,...}` |
| POST | `/api/auth/signout` | — | sign out |
| POST | `/api/savelesson` | `{lesson_id,lesson_type,lesson_desc,lesson_data,duration}` | save lesson |
| POST | `/api/addperformance` | `{email,lesson_id,gross_chars,right_chars,time_taken_sec,lesson_category,lesson_type}` | log performance |
| POST | `/api/getlessonperformance` | `{email,lesson_type}` | aggregated net speed per lesson |
| POST | `/api/getperformance` | `{email,lesson_type}` | gross chars, right chars, time taken |
| GET | `/api/showlessonpractice?lesson_type=<lang>_practice` | — | list practice rows |
| GET | `/api/plans` | — | plans list |
| GET | `/api/useraccount?email=` | — | account info |

*Full contract details are in `server.js` route handlers.*

---

## 🎞️ Screenshots

Screenshots live in `docs/screenshots/`:

| Image | Description |
|---|---|
| `home.png` | Dashboard home screen (Tutor table, Gail lessons) |
| `typing-test.png` | Typing test modal with timer |
| `results.png` | Performance summary (net speed, accuracy) |
| `register.png` | Login / register flow |
| `profile.png` | Profile click attempt |

> Replace `_add screenshot_` placeholders with actual PNG/GIF files from the running browser tab `tab_7498413c-39b8-44a3-b352-2de525e3a073` at `http://localhost:3000/#/dashboard`.

---

## 👨‍💻 Author

**Sonu Kumar** — MCA 2026, Uttaranchal University  
📧 sonunsuu@gmail.com · 📱 +91 7033822233 · [LinkedIn](https://www.linkedin.com/in/sonunsuu-coder) · [GitHub](https://github.com/apnasoft) · [TypePilot Live](https://typepilot.netlify.app)

---

## 📦 Release

- **Version**: v1.0.0 (offline)
- **Date**: 30 Dec 2026
- **Status**: Ready for release — see below.
