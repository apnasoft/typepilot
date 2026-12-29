#!/usr/bin/env node
"use strict";

/**
 * TypePilot local server
 * ----------------------
 * Serves the static TypePilot frontend and a small JSON API backed by the
 * SQLite database `tgurudb.db` (lessons, users, performances, plans, ...).
 *
 * Zero npm dependencies: uses only Node.js built-ins (node:sqlite needs
 * Node.js 22.5 or newer). Everything works fully offline. Run with:
 *
 *   node server.js
 *   node server.js --open
 *   node server.js --db "C:\path\to\tgurudb.db" --port 3000
 *   TYPEPILOT_DB=/path/to/tgurudb.db PORT=4000 node server.js
 *
 * By default the database bundled at ./data/tgurudb.db is used. Pass --db or
 * set TYPEPILOT_DB to use another tgurudb.db file.
 */

const http = require("http");
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

let DatabaseSync;
try {
  ({ DatabaseSync } = require("node:sqlite"));
} catch (err) {
  console.error("TypePilot's local server requires Node.js 22.5 or newer (node:sqlite is unavailable).");
  console.error("You are running Node.js " + process.version + ".");
  process.exit(1);
}

const ROOT = __dirname;
const CLI_ARGS = process.argv.slice(2);

function getCliOption(names) {
  for (let i = 0; i < CLI_ARGS.length; i++) {
    const arg = CLI_ARGS[i];
    for (const name of names) {
      if (arg === name) return CLI_ARGS[i + 1];
      if (arg.startsWith(name + "=")) return arg.slice(name.length + 1);
    }
  }
  return undefined;
}
const hasCliFlag = (name) => CLI_ARGS.includes(name);

const PORT = Number(getCliOption(["--port", "-p"]) || process.env.PORT || 3000);
const HOST = String(getCliOption(["--host"]) || process.env.HOST || "127.0.0.1");
const OPEN_BROWSER = hasCliFlag("--open") || process.env.TYPEPILOT_OPEN === "1";
const DISPLAY_HOST = HOST === "0.0.0.0" || HOST === "::" ? "127.0.0.1" : HOST;
const MAX_BODY_BYTES = 2 * 1024 * 1024;

if (!Number.isInteger(PORT) || PORT < 1 || PORT > 65535) {
  console.error("Invalid port: " + PORT);
  process.exit(1);
}

// Only these files/folders are exposed over HTTP. Everything else in the
// folder (server.js, data/tgurudb.db, android sources, .git, ...) stays private.
const STATIC_ROOTS = new Set(["index.html", "manifest.webmanifest", "service-worker.js", "css", "js", "fonts", "img"]);

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".mjs": "application/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".webmanifest": "application/manifest+json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".eot": "application/vnd.ms-fontobject",
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".mp4": "video/mp4",
  ".wasm": "application/wasm",
};

// ---------------------------------------------------------------------------
// Database
// ---------------------------------------------------------------------------

function resolveDbPath() {
  const explicit = [];
  const cliDb = getCliOption(["--db", "-d"]);
  if (cliDb !== undefined) {
    if (!cliDb) {
      console.error("Missing path after --db");
      process.exit(1);
    }
    explicit.push(cliDb);
  }
  if (process.env.TYPEPILOT_DB) explicit.push(process.env.TYPEPILOT_DB);

  for (const candidate of explicit) {
    const resolved = path.resolve(candidate);
    if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile()) {
      console.error("Database file not found: " + resolved);
      process.exit(1);
    }
    return resolved;
  }

  // Implicit locations, in order:
  //  1. ./data/tgurudb.db (bundled with the app, portable)
  //  2. ./tgurudb.db next to server.js
  //  3. ../tgurudb.db or ./tgurudb.db in the current working directory
  const fallbacks = [
    path.join(__dirname, "data", "tgurudb.db"),
    path.join(__dirname, "tgurudb.db"),
    path.join(__dirname, "..", "tgurudb.db"),
    path.join(process.cwd(), "tgurudb.db"),
  ];
  for (const candidate of fallbacks) {
    const resolved = path.resolve(candidate);
    if (fs.existsSync(resolved) && fs.statSync(resolved).isFile()) return resolved;
  }

  console.error("Could not find the SQLite database (tgurudb.db).");
  console.error("Place it at data\\tgurudb.db next to server.js, or pass its location explicitly:");
  console.error('  node server.js --db "C:\\path\\to\\tgurudb.db"');
  console.error("or set the TYPEPILOT_DB environment variable.");
  process.exit(1);
}

const DB_PATH = resolveDbPath();
const db = new DatabaseSync(DB_PATH);
db.exec("PRAGMA busy_timeout = 3000");

function tableExists(name) {
  const row = db.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name = ?").get(name);
  return Boolean(row);
}

if (!tableExists("lessons")) {
  console.error("The database at " + DB_PATH + " has no `lessons` table. Is this the right tgurudb.db file?");
  process.exit(1);
}

// Passwords are kept in a separate table so the existing `users` table (which
// only has user_id, user_name, email, phone) stays untouched.
let authTableReady = false;
function ensureAuthTable() {
  if (authTableReady) return;
  db.exec(
    "CREATE TABLE IF NOT EXISTS user_auth (" +
      "user_id INTEGER PRIMARY KEY, " +
      "password_hash TEXT NOT NULL, " +
      "created_at TEXT NOT NULL" +
      ")"
  );
  authTableReady = true;
}

function getAuthRow(userId) {
  try {
    return db.prepare("SELECT user_id, password_hash, created_at FROM user_auth WHERE user_id = ?").get(userId) || null;
  } catch (err) {
    return null; // user_auth has not been created yet (no one has registered)
  }
}

// ---------------------------------------------------------------------------
// Helpers
// ---------------------------------------------------------------------------

function str(value) {
  if (value === undefined || value === null) return "";
  return String(value);
}

function num(value) {
  const n = Number(value);
  return Number.isFinite(n) ? n : 0;
}

function corsHeaders() {
  return {
    "Access-Control-Allow-Origin": "*",
    "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type, Authorization",
  };
}

function sendJson(res, status, data) {
  const body = Buffer.from(JSON.stringify(data === undefined ? null : data));
  res.writeHead(status, Object.assign({
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  }, corsHeaders()));
  res.end(body);
}

function sendText(res, status, text, contentType) {
  const body = Buffer.from(String(text));
  res.writeHead(status, {
    "Content-Type": contentType || "text/plain; charset=utf-8",
    "Content-Length": body.length,
    "Cache-Control": "no-store",
  });
  res.end(body);
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    req.on("data", (chunk) => {
      total += chunk.length;
      if (total > MAX_BODY_BYTES) {
        const error = new Error("Request body is too large");
        error.statusCode = 413;
        reject(error);
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (!total) return resolve({});
      const text = Buffer.concat(chunks).toString("utf8").trim();
      if (!text) return resolve({});
      try {
        const parsed = JSON.parse(text);
        resolve(parsed && typeof parsed === "object" ? parsed : {});
      } catch (err) {
        const error = new Error("Request body must be valid JSON");
        error.statusCode = 400;
        reject(error);
      }
    });
    req.on("error", reject);
  });
}

function hashPassword(password) {
  const salt = crypto.randomBytes(16).toString("hex");
  const hash = crypto.scryptSync(String(password), salt, 64).toString("hex");
  return "scrypt$" + salt + "$" + hash;
}

function verifyPassword(password, stored) {
  try {
    const parts = String(stored || "").split("$");
    if (parts.length !== 3 || parts[0] !== "scrypt") return false;
    const expected = Buffer.from(parts[2], "hex");
    const actual = crypto.scryptSync(String(password), parts[1], 64);
    return actual.length === expected.length && crypto.timingSafeEqual(actual, expected);
  } catch (err) {
    return false;
  }
}

function findUserByEmail(email) {
  const value = str(email).trim();
  if (!value) return null;
  return (
    db
      .prepare(
        "SELECT user_id, user_name, email, phone FROM users WHERE lower(email) = lower(?) ORDER BY user_id LIMIT 1"
      )
      .get(value) || null
  );
}

function publicUser(user) {
  const auth = getAuthRow(user.user_id);
  return {
    id: user.user_id,
    user_id: user.user_id,
    name: user.user_name,
    email: user.email,
    phone: user.phone,
    created_at: auth ? auth.created_at : null,
  };
}

function makeToken(user) {
  const payload = { uid: user.user_id, email: user.email, iat: Date.now() };
  return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
}

function readBearerToken(req) {
  const header = req.headers.authorization || req.headers.Authorization || "";
  const match = /^Bearer\s+(.+)$/i.exec(String(header));
  return match ? match[1].trim() : null;
}

function userFromRequest(req) {
  const token = readBearerToken(req);
  if (!token) return null;
  try {
    const payload = JSON.parse(Buffer.from(token, "base64url").toString("utf8"));
    if (!payload || !payload.email) return null;
    const user = findUserByEmail(payload.email);
    if (!user) return null;
    if (payload.uid && Number(payload.uid) !== Number(user.user_id)) return null;
    return user;
  } catch (err) {
    return null;
  }
}

/** Map an API request's email to users.user_id; guests use 0. */
function userIdForEmail(email) {
  const user = findUserByEmail(email);
  return user ? Number(user.user_id) : 0;
}

function serializeLesson(row) {
  return {
    // The frontend calls .split(".") on lesson_id, so it must be a string
    // ("2.001"), not a JSON number (2.001).
    lesson_id: String(row.lesson_id),
    lesson_data: row.lesson_data,
    lesson_desc: row.lesson_desc,
    lesson_type: row.lesson_type,
  };
}

function performanceRows(email, lessonType) {
  const userId = userIdForEmail(email);
  let sql = "SELECT * FROM performances WHERE user_id = ?";
  const params = [userId];
  if (lessonType) {
    sql += " AND lesson_type = ?";
    params.push(lessonType);
  }
  sql += " ORDER BY updated_at ASC, pid ASC";
  return db.prepare(sql).all(...params);
}

function average(values) {
  if (!values.length) return 0;
  return values.reduce((sum, value) => sum + value, 0) / values.length;
}

function formatDateTime(value) {
  const date = new Date(Number(value));
  if (!Number.isFinite(date.getTime())) return "";
  const pad = (n) => String(n).padStart(2, "0");
  return (
    date.getFullYear() +
    "-" +
    pad(date.getMonth() + 1) +
    "-" +
    pad(date.getDate()) +
    " " +
    pad(date.getHours()) +
    ":" +
    pad(date.getMinutes())
  );
}

// ---------------------------------------------------------------------------
// API handlers
// ---------------------------------------------------------------------------

function handleCheckValidity(req, res, url, body) {
  // Local install: every user (including guests) can open all lessons.
  sendJson(res, 200, "Active");
}

function handleGetUserDetail(req, res, url, body) {
  const user = findUserByEmail(body.email);
  sendJson(res, 200, user ? [publicUser(user)] : []);
}

function handleGetAllLessonsByType(req, res, url, body) {
  const lessonType = str(body.lesson_type).trim();
  if (!lessonType) return sendJson(res, 400, { error: "lesson_type is required" });
  const rows = db
    .prepare("SELECT lesson_id, lesson_data, lesson_desc, lesson_type FROM lessons WHERE lesson_type = ? ORDER BY lesson_id")
    .all(lessonType);
  sendJson(res, 200, rows.map(serializeLesson));
}

function handleGetLessonIdsByType(req, res, url, body) {
  const lessonType = str(body.lesson_type).trim();
  if (!lessonType) return sendJson(res, 400, { error: "lesson_type is required" });
  const rows = db.prepare("SELECT lesson_id FROM lessons WHERE lesson_type = ? ORDER BY lesson_id").all(lessonType);
  sendJson(res, 200, rows.map((row) => String(row.lesson_id)));
}

function handleShowLessonPractice(req, res, url, body) {
  const lessonType = str(url.searchParams.get("lesson_type") || body.lesson_type).trim();
  if (!lessonType) return sendJson(res, 400, { error: "lesson_type is required" });
  const rows = db
    .prepare("SELECT lesson_id, lesson_desc, lesson_data FROM lessons WHERE lesson_type = ? ORDER BY lesson_id")
    .all(lessonType);
  sendJson(
    res,
    200,
    rows.map((row) => ({
      lessonid: String(row.lesson_id),
      lessondesc: row.lesson_desc,
      lessondata: row.lesson_data,
      timelesson: 5,
    }))
  );
}

function handleSaveLesson(req, res, url, body) {
  const rawId = body.lesson_id === undefined || body.lesson_id === null ? "" : String(body.lesson_id).trim();
  const lessonType = str(body.lesson_type).trim();
  const lessonDesc = str(body.lesson_desc).trim();
  const lessonData = str(body.lesson_data);

  if (!lessonType) return sendJson(res, 400, { error: "lesson_type is required" });
  if (!lessonDesc) return sendJson(res, 400, { error: "Description is required" });
  if (!lessonData.trim()) return sendJson(res, 400, { error: "Lesson text is required" });

  if (rawId) {
    const lessonId = Number(rawId);
    if (!Number.isFinite(lessonId)) return sendJson(res, 400, { error: "Invalid lesson id: " + rawId });
    const info = db
      .prepare("UPDATE lessons SET lesson_desc = ?, lesson_data = ? WHERE lesson_id = ? AND lesson_type = ?")
      .run(lessonDesc, lessonData, lessonId, lessonType);
    if (Number(info.changes) === 0) {
      const existing = db.prepare("SELECT lesson_type FROM lessons WHERE lesson_id = ?").get(lessonId);
      if (existing) {
        return sendJson(res, 400, {
          error: "Lesson " + rawId + ' belongs to "' + existing.lesson_type + '", not "' + lessonType + '".',
        });
      }
      return sendJson(res, 404, { error: "Lesson " + rawId + " was not found" });
    }
    return sendJson(res, 200, { success: true, lesson_id: String(lessonId), updated: true });
  }

  // New lesson: lesson_id is the global primary key, so continue after the
  // highest existing id (integers for practice lessons).
  const maxRow = db.prepare("SELECT MAX(lesson_id) AS max_id FROM lessons").get();
  const nextId = Math.floor(Number(maxRow && maxRow.max_id ? maxRow.max_id : 0)) + 1;
  db.prepare("INSERT INTO lessons (lesson_id, lesson_data, lesson_desc, lesson_type) VALUES (?, ?, ?, ?)").run(
    nextId,
    lessonData,
    lessonDesc,
    lessonType
  );
  return sendJson(res, 200, { success: true, lesson_id: String(nextId), created: true });
}

function handleAddPerformance(req, res, url, body) {
  const lessonId = Number(body.lesson_id);
  if (!Number.isFinite(lessonId)) return sendJson(res, 400, { error: "Invalid lesson_id" });
  const userId = userIdForEmail(body.email);
  const now = Date.now();
  const info = db
    .prepare(
      "INSERT INTO performances (user_id, lesson_id, gross_chars, right_chars, time_taken_sec, lesson_category, lesson_type, created_at, updated_at) " +
        "VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)"
    )
    .run(
      userId,
      lessonId,
      Math.round(num(body.gross_chars)),
      Math.round(num(body.right_chars)),
      num(body.time_taken_sec),
      str(body.lesson_category),
      str(body.lesson_type),
      now,
      now
    );
  sendJson(res, 200, { success: true, pid: Number(info.lastInsertRowid) });
}

function aggregateStatus(rows) {
  const groups = new Map();
  for (const row of rows) {
    const key = String(row.lesson_id) + "|" + row.lesson_category;
    let group = groups.get(key);
    if (!group) {
      group = {
        lesson_id: String(row.lesson_id),
        lesson_category: row.lesson_category,
        netSpeeds: [],
        grossSpeeds: [],
        accuracies: [],
        updatedAt: 0,
      };
      groups.set(key, group);
    }
    const gross = num(row.gross_chars);
    const right = num(row.right_chars);
    const seconds = num(row.time_taken_sec);
    const minutes = seconds / 60;
    group.netSpeeds.push(minutes > 0 ? right / 5 / minutes : 0);
    group.grossSpeeds.push(minutes > 0 ? gross / 5 / minutes : 0);
    group.accuracies.push(gross > 0 ? (right / gross) * 100 : 0);
    group.updatedAt = Math.max(group.updatedAt, num(row.updated_at));
  }
  return [...groups.values()].map((group) => ({
    lesson_id: group.lesson_id,
    lesson_category: group.lesson_category,
    net_speed: Math.round(average(group.netSpeeds)),
    gross_speed: Math.round(average(group.grossSpeeds)),
    accuracy: Math.round(average(group.accuracies)),
    attempts: group.netSpeeds.length,
    updated_at: formatDateTime(group.updatedAt),
  }));
}

function handleGetLessonPerformance(req, res, url, body) {
  const lessonType = str(body.lesson_type).trim();
  const rows = performanceRows(body.email, lessonType);
  sendJson(res, 200, aggregateStatus(rows));
}

function handleGetPerformance(req, res, url, body) {
  const lessonType = str(body.lesson_type).trim();
  const rows = performanceRows(body.email, lessonType);
  const groups = new Map();
  for (const row of rows) {
    const key = String(row.lesson_id) + "|" + row.lesson_category;
    let group = groups.get(key);
    if (!group) {
      group = {
        lesson_id: String(row.lesson_id),
        lesson_category: row.lesson_category,
        gross: [],
        right: [],
        seconds: [],
        updatedAt: 0,
      };
      groups.set(key, group);
    }
    group.gross.push(num(row.gross_chars));
    group.right.push(num(row.right_chars));
    group.seconds.push(num(row.time_taken_sec));
    group.updatedAt = Math.max(group.updatedAt, num(row.updated_at));
  }
  sendJson(
    res,
    200,
    [...groups.values()].map((group) => ({
      lesson_id: group.lesson_id,
      lesson_category: group.lesson_category,
      gross_chars: Math.round(average(group.gross)),
      right_chars: Math.round(average(group.right)),
      time_taken_sec: Math.round(average(group.seconds)),
      updated_at: formatDateTime(group.updatedAt),
    }))
  );
}

function handlePlans(req, res, url, body) {
  const rows = db.prepare("SELECT plan_id, description, price, duration FROM plans ORDER BY plan_id").all();
  sendJson(
    res,
    200,
    rows.map((row) => ({
      plan_id: row.plan_id,
      description: row.description,
      price: row.price,
      duration: row.duration,
    }))
  );
}

function handleUserAccount(req, res, url, body) {
  const email = str(url.searchParams.get("email") || body.email).trim();
  if (!email) return sendJson(res, 200, []);
  const rows = db
    .prepare("SELECT subscription_id, deactivated, subkey, subemail FROM subscription WHERE lower(subemail) = lower(?)")
    .all(email);
  // The subscription table in tgurudb.db has no plan/price/date columns, so
  // those fields are returned as nulls for any matching row.
  sendJson(
    res,
    200,
    rows.map((row) => ({
      plan_id: null,
      price: null,
      duration: null,
      subscription_id: row.subscription_id,
      deactivated: row.deactivated,
      payment_date: null,
      start_date: null,
      end_date: null,
      transaction_id: null,
    }))
  );
}

function handleRegister(req, res, url, body) {
  const email = str(body.email).trim();
  const password = str(body.password);
  const name = str(body.name).trim() || email.split("@")[0] || "User";
  const phone = body.phone === undefined || body.phone === null ? "" : body.phone;

  if (!email || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
    return sendJson(res, 400, { error: "Please enter a valid email address." });
  }
  if (password.length < 6) {
    return sendJson(res, 400, { error: "Password must be at least 6 characters." });
  }
  if (findUserByEmail(email)) {
    return sendJson(res, 400, { error: "Email address already registered." });
  }

  const info = db
    .prepare("INSERT INTO users (user_name, email, phone) VALUES (?, ?, ?)")
    .run(name, email, phone === "" ? null : phone);
  const userId = Number(info.lastInsertRowid);
  ensureAuthTable();
  db.prepare("INSERT INTO user_auth (user_id, password_hash, created_at) VALUES (?, ?, ?)").run(
    userId,
    hashPassword(password),
    new Date().toISOString()
  );
  sendJson(res, 200, { success: true, message: "User registered successfully", user_id: userId });
}

function handleSignIn(req, res, url, body) {
  const user = findUserByEmail(body.email);
  const auth = user ? getAuthRow(user.user_id) : null;
  if (!user || !auth || !verifyPassword(str(body.password), auth.password_hash)) {
    return sendJson(res, 401, { error: "Invalid email or password." });
  }
  sendJson(res, 200, { token: makeToken(user) });
}

function handleAuthMe(req, res, url, body) {
  const user = userFromRequest(req);
  if (!user) return sendJson(res, 401, { error: "Unauthenticated." });
  sendJson(res, 200, publicUser(user));
}

function handleSignOut(req, res, url, body) {
  sendJson(res, 200, { message: "Signed out." });
}

function handleChangePassword(req, res, url, body) {
  const user = findUserByEmail(body.email);
  const auth = user ? getAuthRow(user.user_id) : null;
  if (!user || !auth) {
    return sendJson(res, 200, { status: "error", message: "Account not found." });
  }
  if (!verifyPassword(str(body.password), auth.password_hash)) {
    return sendJson(res, 200, { status: "error", message: "Current password is incorrect." });
  }
  const newPassword = str(body.newpass);
  if (newPassword.length < 6) {
    return sendJson(res, 200, { status: "error", message: "New password must be at least 6 characters." });
  }
  ensureAuthTable();
  db.prepare("UPDATE user_auth SET password_hash = ? WHERE user_id = ?").run(hashPassword(newPassword), user.user_id);
  sendJson(res, 200, { status: "success", message: "Password was successfully changed." });
}

function handleDeletePerformance(req, res, url, body) {
  const user = userFromRequest(req);
  if (!user) return sendJson(res, 401, { error: "Not authenticated." });
  db.prepare("DELETE FROM performances WHERE user_id = ?").run(user.user_id);
  sendJson(res, 200, "Performance data deleted");
}

function handleSendMail(req, res, url, body) {
  const user = findUserByEmail(body.email);
  if (!user) return sendJson(res, 404, { error: "Email not registered." });
  sendJson(res, 200, {
    data: "Password reset emails are not available on this local server. Use the Change Password option after signing in.",
  });
}

// ---------------------------------------------------------------------------
// API router
// ---------------------------------------------------------------------------

/**
 * The SPA is configured with axios baseURL "/api/" and also prefixes most
 * endpoints with "/api/", so real requests look like /api/api/getalllessonsbytype.
 * Both /api/<endpoint> and /api/api/<endpoint> are accepted here.
 */
function canonicalApiKey(pathname) {
  const parts = pathname.split("/").filter(Boolean);
  while (parts.length && parts[0].toLowerCase() === "api") parts.shift();
  return parts.join("/").toLowerCase();
}

const API_ROUTES = {
  checkvalidity: { method: "POST", handler: handleCheckValidity },
  getuserdetail: { method: "POST", handler: handleGetUserDetail },
  getalllessonsbytype: { method: "POST", handler: handleGetAllLessonsByType },
  getlessonidsbytype: { method: "POST", handler: handleGetLessonIdsByType },
  showlessonpractice: { method: "GET", handler: handleShowLessonPractice },
  savelesson: { method: "POST", handler: handleSaveLesson },
  addperformance: { method: "POST", handler: handleAddPerformance },
  getlessonperformance: { method: "POST", handler: handleGetLessonPerformance },
  getperformance: { method: "POST", handler: handleGetPerformance },
  deleteperformance: { method: "POST", handler: handleDeletePerformance },
  plans: { method: "GET", handler: handlePlans },
  useraccount: { method: "GET", handler: handleUserAccount },
  register: { method: "POST", handler: handleRegister },
  changepassword: { method: "POST", handler: handleChangePassword },
  "send-mail": { method: "POST", handler: handleSendMail },
  "auth/signin": { method: "POST", handler: handleSignIn },
  "auth/me": { method: "GET", handler: handleAuthMe },
  "auth/signout": { method: "POST", handler: handleSignOut },
};

async function handleApi(req, res, url, body) {
  const key = canonicalApiKey(url.pathname);
  const method = (req.method || "GET").toUpperCase();
  const started = Date.now();

  res.on("finish", () => {
    console.log("[api] " + method + " " + url.pathname + url.search + " -> " + res.statusCode + " (" + (Date.now() - started) + "ms)");
  });

  const route = API_ROUTES[key];
  if (!route) {
    return sendJson(res, 404, { error: "Unknown API endpoint: " + url.pathname });
  }
  if (method !== route.method && !(route.method === "GET" && method === "POST" && key === "showlessonpractice")) {
    return sendJson(res, 405, { error: "Method " + method + " not allowed for " + url.pathname });
  }
  route.handler(req, res, url, body || {});
}

// ---------------------------------------------------------------------------
// Static files
// ---------------------------------------------------------------------------

function sendFile(req, res, filePath) {
  fs.stat(filePath, (err, stat) => {
    if (err || !stat.isFile()) {
      return sendText(res, 404, "Not found");
    }
    const ext = path.extname(filePath).toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || "application/octet-stream",
      "Content-Length": stat.size,
      "Cache-Control": "no-cache",
    });
    if (req.method === "HEAD") {
      res.end();
      return;
    }
    const stream = fs.createReadStream(filePath);
    stream.on("error", () => {
      if (!res.headersSent) res.writeHead(500);
      res.end();
    });
    stream.pipe(res);
  });
}

function serveStatic(req, res, url) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.writeHead(405, { Allow: "GET, HEAD", "Content-Type": "text/plain; charset=utf-8" });
    res.end("Method not allowed");
    return;
  }
  let pathname;
  try {
    pathname = decodeURIComponent(url.pathname);
  } catch (err) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }
  if (pathname === "/" || pathname === "") pathname = "/index.html";
  if (pathname.includes("\\") || pathname.includes("\0")) {
    sendText(res, 404, "Not found");
    return;
  }

  const segments = pathname.split("/").filter(Boolean);
  if (segments.some((segment) => segment.startsWith("."))) {
    sendText(res, 404, "Not found");
    return;
  }
  const top = (segments[0] || "").toLowerCase();
  const isInsideStaticRoot = segments.length > 0 && STATIC_ROOTS.has(top);

  if (!isInsideStaticRoot) {
    // Unknown path without a file extension: let the SPA handle it.
    if (!path.extname(pathname)) {
      sendFile(req, res, path.join(ROOT, "index.html"));
      return;
    }
    sendText(res, 404, "Not found");
    return;
  }

  const filePath = path.normalize(path.join(ROOT, pathname));
  if (filePath !== ROOT && !filePath.startsWith(ROOT + path.sep)) {
    res.writeHead(403, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Forbidden");
    return;
  }

  fs.stat(filePath, (err, stat) => {
    if (!err && stat.isFile()) {
      sendFile(req, res, filePath);
      return;
    }
    sendText(res, 404, "Not found: " + pathname);
  });
}

// ---------------------------------------------------------------------------
// HTTP server
// ---------------------------------------------------------------------------

const server = http.createServer(async (req, res) => {
  let url;
  try {
    url = new URL(req.url, "http://" + (req.headers.host || "localhost"));
  } catch (err) {
    res.writeHead(400, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("Bad request");
    return;
  }

  const firstSegment = (url.pathname.split("/").filter(Boolean)[0] || "").toLowerCase();
  if (firstSegment === "api") {
    if ((req.method || "GET").toUpperCase() === "OPTIONS") {
      res.writeHead(204, corsHeaders());
      res.end();
      return;
    }
    try {
      const body = await readJsonBody(req);
      await handleApi(req, res, url, body);
    } catch (err) {
      const status = err && err.statusCode ? err.statusCode : 500;
      if (status >= 500) console.error("[api error]", req.method, url.pathname, err);
      if (!res.headersSent) sendJson(res, status, { error: (err && err.message) || "Internal server error" });
      else res.end();
    }
    return;
  }

  serveStatic(req, res, url);
});

function openBrowser(url) {
  try {
    const { spawn } = require("child_process");
    let cmd;
    let args;
    if (process.platform === "win32") {
      cmd = "cmd";
      args = ["/c", "start", "", url];
    } else if (process.platform === "darwin") {
      cmd = "open";
      args = [url];
    } else {
      cmd = "xdg-open";
      args = [url];
    }
    const child = spawn(cmd, args, { stdio: "ignore", detached: true });
    child.on("error", () => {});
    child.unref();
  } catch (err) {
    // Opening a browser is best-effort; the server still runs.
  }
}

server.on("error", (err) => {
  if (err && err.code === "EADDRINUSE") {
    console.error("Port " + PORT + " is already in use. Stop the other server or start with --port <other port>.");
  } else {
    console.error("Server error:", err);
  }
  process.exit(1);
});

server.listen(PORT, HOST, () => {
  let lessonCount = 0;
  let typeCount = 0;
  try {
    lessonCount = db.prepare("SELECT COUNT(*) AS c FROM lessons").get().c;
    typeCount = db.prepare("SELECT COUNT(DISTINCT lesson_type) AS c FROM lessons").get().c;
  } catch (err) {
    console.error("Could not read the lessons table:", err.message);
  }
  const url = "http://" + DISPLAY_HOST + ":" + PORT + "/";
  console.log("TypePilot local server running at " + url);
  console.log("Serving static files from: " + ROOT);
  console.log("Connected database: " + DB_PATH + " (" + lessonCount + " lessons across " + typeCount + " lesson types)");
  console.log("Fully offline: no internet connection is needed. Press Ctrl+C to stop.");
  if (OPEN_BROWSER) openBrowser(url);
});
