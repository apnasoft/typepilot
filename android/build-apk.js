#!/usr/bin/env node
// build-apk.js  –  Android APK build using JDK 21 + SDK 36 tools only (no Gradle)
// Run from the repo root: node android/build-apk.js

const fs = require("fs");
const path = require("path");
const { spawnSync } = require("child_process");

const REPO_ROOT = path.resolve(__dirname, "..");
const ANDROID_SDK = process.env.ANDROID_SDK_ROOT || "C:\\Users\\JS\\AppData\\Local\\Android\\Sdk";
const JAVA_BIN = process.env.JAVA_HOME_BIN
  || "C:\\Users\\JS\\AppData\\Local\\Temp\\opencode\\jdk21\\jdk-21.0.13.1+2\\bin";
const JDK_JAVA = path.join(JAVA_BIN, "java.exe");
const JDK_JAVAC = path.join(JAVA_BIN, "javac.exe");
const JDK_KEYTOOL = path.join(JAVA_BIN, "keytool.exe");
const JDK_JAR = path.join(JAVA_BIN, "jar.exe");
const AAPT2 = path.join(ANDROID_SDK, "build-tools", "36.0.0", "aapt2.exe");
const D8 = path.join(ANDROID_SDK, "build-tools", "36.0.0", "d8.bat");
const ZIPALIGN = path.join(ANDROID_SDK, "build-tools", "36.0.0", "zipalign.exe");
const APKSIGNER = path.join(ANDROID_SDK, "build-tools", "36.0.0", "apksigner.bat");
const ANDROID_JAR = path.join(ANDROID_SDK, "platforms", "android-37.0", "android.jar");

const MANIFEST = path.join(REPO_ROOT, "android", "app", "src", "main", "AndroidManifest.xml");
const RES_DIR = path.join(REPO_ROOT, "android", "app", "src", "main", "res");
const JAVA_DIR = path.join(REPO_ROOT, "android", "app", "src", "main", "java");
const OUT_DIR = path.join(REPO_ROOT, "android", "output");
const UNSIGNED_APK = path.join(OUT_DIR, "base-unsigned.apk");
const ALIGNED_APK = path.join(OUT_DIR, "TypePilot.apk");
const KEYSTORE = path.join(REPO_ROOT, "android", "debug.keystore");
const STOREPASS = "android";
const KEYPASS = "android";

function check(name, p) {
  if (!fs.existsSync(p)) { console.error(`❌ Missing ${name}: ${p}`); process.exit(1); }
  console.log("  ✓", name, "→", p);
}

function run(cmd, opts = {}) {
  console.log("  $", cmd);
  const env = {
    ...process.env,
    JAVA_HOME: path.join(JAVA_BIN, ".."),
    PATH: JAVA_BIN + ";" + (process.env.PATH || ""),
    ...(opts.env || {}),
  };
  const r = spawnSync(cmd, { shell: true, stdio: "inherit", encoding: "utf8", ...opts, env });
  if (r.status !== 0) {
    console.error(`❌ Command failed (exit ${r.status}): ${cmd}`);
    process.exit(r.status || 1);
  }
  return r;
}

function rimraf(p) { if (fs.existsSync(p)) fs.rmSync(p, { recursive: true, force: true }); }
function copyRec(src, dest) { fs.mkdirSync(dest, { recursive: true }); for (const e of fs.readdirSync(src, { withFileTypes: true })) { const s = path.join(src, e.name), d = path.join(dest, e.name); if (e.isDirectory()) copyRec(s, d); else fs.copyFileSync(s, d); } }

console.log("=== Verifying build tools ===");
check("java", JDK_JAVA); check("javac", JDK_JAVAC); check("keytool", JDK_KEYTOOL); check("jar", JDK_JAR);
check("aapt2", AAPT2); check("d8", D8); check("zipalign", ZIPALIGN); check("apksigner", APKSIGNER);
check("android.jar", ANDROID_JAR); check("AndroidManifest.xml", MANIFEST);

rimraf(OUT_DIR);
fs.mkdirSync(OUT_DIR, { recursive: true });

// ------------------------------------------------------------------
// 1) Compile Java → classes
// ------------------------------------------------------------------
console.log("\n=== Step 1: Compile Java ===");
const JAVA_OUT = path.join(OUT_DIR, "classes");
const javaFiles = [];
function walkJava(dir) { for (const e of fs.readdirSync(dir, { withFileTypes: true })) { const p = path.join(dir, e.name); if (e.isDirectory()) walkJava(p); else if (e.name.endsWith(".java")) javaFiles.push(p); } }
walkJava(JAVA_DIR);
const javaList = path.join(OUT_DIR, "java-sources.txt");
fs.writeFileSync(javaList, javaFiles.join("\n"), "utf8");
run(`"${JDK_JAVAC}" -source 17 -target 17 -d "${JAVA_OUT}" -cp "${ANDROID_JAR}" @"${javaList}"`);

// ------------------------------------------------------------------
// 2) d8 → classes.dex
// ------------------------------------------------------------------
console.log("\n=== Step 2: d8 → classes.dex ===");
const CLASSES_JAR = path.join(OUT_DIR, "classes.jar");
run(`"${JDK_JAR}" cf "${CLASSES_JAR}" -C "${JAVA_OUT}" .`);
run(`"${D8}" --lib "${ANDROID_JAR}" --min-api 24 --output "${OUT_DIR}" "${CLASSES_JAR}"`);
const CLASSES_DEX = path.join(OUT_DIR, "classes.dex");
if (!fs.existsSync(CLASSES_DEX)) { console.error("classes.dex not produced"); process.exit(1); }

// ------------------------------------------------------------------
// 3) Stage assets (www/) with native-bridge.js inserted early in index.html
// ------------------------------------------------------------------
console.log("\n=== Step 3: Stage web assets ===");
const WWW_STAGE = path.join(OUT_DIR, "assets", "www");
const WWW_SRC = path.join(REPO_ROOT);
copyRec(path.join(WWW_SRC, "css"), path.join(WWW_STAGE, "css"));
copyRec(path.join(WWW_SRC, "js"), path.join(WWW_STAGE, "js"));
copyRec(path.join(WWW_SRC, "fonts"), path.join(WWW_STAGE, "fonts"));
copyRec(path.join(WWW_SRC, "img"), path.join(WWW_STAGE, "img"));
fs.copyFileSync(path.join(WWW_SRC, "manifest.webmanifest"), path.join(WWW_STAGE, "manifest.webmanifest"));
fs.copyFileSync(path.join(WWW_SRC, "service-worker.js"), path.join(WWW_STAGE, "service-worker.js"));

// native-bridge.js + Android mobile stylesheet
const ASSETS_SRC = path.join(REPO_ROOT, "android", "app", "src", "main", "assets");
fs.copyFileSync(path.join(ASSETS_SRC, "native-bridge.js"), path.join(WWW_STAGE, "native-bridge.js"));
fs.copyFileSync(path.join(ASSETS_SRC, "typepilot-mobile.css"), path.join(WWW_STAGE, "typepilot-mobile.css"));

// bundled DB
fs.mkdirSync(path.join(WWW_STAGE, "data"), { recursive: true });
const DB_SRC = path.join(REPO_ROOT, "data", "tgurudb.db");
fs.copyFileSync(DB_SRC, path.join(WWW_STAGE, "data", "tgurudb.db"));

// rewrite index.html: inject <script src="/native-bridge.js"></script> before app bundle
let indexHtml = fs.readFileSync(path.join(WWW_SRC, "index.html"), "utf8");
indexHtml = indexHtml.replace(
  '<link href="css/typepilot-custom607e.css?v=lesson-manager-v6" rel="stylesheet">',
  '<link href="css/typepilot-custom607e.css?v=lesson-manager-v6" rel="stylesheet">\n<link href="/typepilot-mobile.css" rel="stylesheet">'
);
indexHtml = indexHtml.replace(
  '<script src="js/app.25b77aab176d.js?v=typepilot-backspace-highlight-v16"></script>',
  '<script src="/native-bridge.js"></script>\n<script src="js/app.25b77aab176d.js?v=typepilot-backspace-highlight-v16"></script>'
);
fs.writeFileSync(path.join(WWW_STAGE, "index.html"), indexHtml);

// ------------------------------------------------------------------
// 4) AAPT2: compile & link resources → base.apk (no DEX yet)
// ------------------------------------------------------------------
console.log("\n=== Step 4: AAPT2 resources ===");
const RES_ZIP = path.join(OUT_DIR, "res.zip");
run(`"${AAPT2}" compile --dir "${RES_DIR}" -o "${RES_ZIP}"`);
const BASE_APK = path.join(OUT_DIR, "base.apk");
run(`"${AAPT2}" link -o "${BASE_APK}" -I "${ANDROID_JAR}" --manifest "${MANIFEST}" "${RES_ZIP}" --auto-add-overlay`);

// ------------------------------------------------------------------
// 5) Add classes.dex + assets into APK via jar (update zip)
// ------------------------------------------------------------------
console.log("\n=== Step 5: Add DEX & assets to APK ===");
const STAGE = path.join(OUT_DIR, "stage");
fs.mkdirSync(STAGE, { recursive: true });
fs.copyFileSync(CLASSES_DEX, path.join(STAGE, "classes.dex"));
// assets/ dir must be inside stage for jar uf -C to add correctly
fs.cpSync(WWW_STAGE, path.join(STAGE, "assets", "www"), { recursive: true });
run(`"${JDK_JAR}" uf "${BASE_APK}" -C "${STAGE}" .`, { cwd: STAGE });

// ------------------------------------------------------------------
// 6) zipalign
// ------------------------------------------------------------------
console.log("\n=== Step 6: zipalign ===");
run(`"${ZIPALIGN}" -f 4 "${BASE_APK}" "${ALIGNED_APK}"`);

// ------------------------------------------------------------------
// 7) Sign
// ------------------------------------------------------------------
console.log("\n=== Step 7: Sign APK ===");
if (!fs.existsSync(KEYSTORE)) {
  run(`"${JDK_KEYTOOL}" -genkeypair -v -keystore "${KEYSTORE}" -alias androiddebugkey -keyalg RSA -keysize 2048 -validity 10000 -storepass ${STOREPASS} -keypass ${KEYPASS} -dname "cn=Android Debug,o=TypePilot"`);
}
run(`"${APKSIGNER}" sign --ks "${KEYSTORE}" --ks-key-alias androiddebugkey --ks-pass pass:${STOREPASS} --key-pass pass:${KEYPASS} --out "${ALIGNED_APK}.signed" "${ALIGNED_APK}"`);
fs.renameSync(`${ALIGNED_APK}.signed`, ALIGNED_APK);
run(`"${ZIPALIGN}" -c 4 "${ALIGNED_APK}"`);

console.log("\n✅ APK ready:", ALIGNED_APK);
console.log("   Size:", fs.statSync(ALIGNED_APK).size.toLocaleString(), "bytes");
console.log("\nInstall on emulator/device:");
console.log('  adb install -r "' + ALIGNED_APK + '"');