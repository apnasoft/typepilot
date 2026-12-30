package com.typepilot.offline;

import android.annotation.SuppressLint;
import android.app.Activity;
import android.content.Intent;
import android.database.Cursor;
import android.database.sqlite.SQLiteDatabase;
import android.graphics.Bitmap;
import android.graphics.BitmapFactory;
import android.net.Uri;
import android.os.Build;
import android.os.Bundle;
import android.util.Base64;
import android.util.Log;
import android.view.View;
import android.webkit.JavascriptInterface;
import android.webkit.WebResourceRequest;
import android.webkit.WebResourceResponse;
import android.webkit.WebSettings;
import android.webkit.WebView;
import android.webkit.WebViewClient;
import android.widget.Toast;

import org.json.JSONArray;
import org.json.JSONException;
import org.json.JSONObject;

import java.io.ByteArrayInputStream;
import java.io.File;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.nio.charset.StandardCharsets;
import java.security.MessageDigest;
import java.security.SecureRandom;
import java.text.SimpleDateFormat;
import java.util.ArrayList;
import java.util.Date;
import java.util.HashMap;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;

import javax.crypto.SecretKeyFactory;
import javax.crypto.spec.PBEKeySpec;

/**
 * TypePilot offline Android app.
 *
 * The Vue SPA (bundled in assets/www/) is served from a fake origin
 * https://appassets.androidplatform.net/ via shouldInterceptRequest, so all
 * relative URLs work exactly as they do on the Node server. All /api/... calls
 * never hit the network: the JS shim (native-bridge.js) forwards them to
 * handleApi() which talks to the SQLite DB directly.
 */
public class MainActivity extends Activity {

    private static final String TAG = "TypePilot";
    private static final String VIRTUAL_ORIGIN = "https://appassets.androidplatform.net";
    private static final String ASSET_WWW = "www";
    private static final int REQ_IMPORT_DB = 4242;

    private WebView webView;
    private File dbFile;

    // ------------------------------------------------------------------
    // Lifecycle
    // ------------------------------------------------------------------

    @SuppressLint("SetJavaScriptEnabled")
    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);

        dbFile = new File(getFilesDir(), "tgurudb.db");
        ensureLocalDb();

        WebView.setWebContentsDebuggingEnabled(true);
        webView = new WebView(this);
        setContentView(webView);

        WebSettings s = webView.getSettings();
        s.setJavaScriptEnabled(true);
        s.setDomStorageEnabled(true);
        s.setDatabaseEnabled(true);
        s.setAllowFileAccess(false);
        s.setAllowContentAccess(false);
        s.setMediaPlaybackRequiresUserGesture(false);
        if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.Q) {
            // safe defaults, nothing to do
        }

        webView.addJavascriptInterface(new Bridge(), "TypePilotNativeBridge");

        webView.setWebViewClient(new WebViewClient() {
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, WebResourceRequest request) {
                return serveAsset(request.getUrl());
            }

            @SuppressWarnings("deprecation")
            @Override
            public WebResourceResponse shouldInterceptRequest(WebView view, String url) {
                return serveAsset(Uri.parse(url));
            }

            @Override
            public void onPageStarted(WebView view, String url, android.graphics.Bitmap favicon) {
                // Mark native mode as early as possible so index.html skips SW registration.
                view.evaluateJavascript("window.__TYPEPILOT_NATIVE__=true;", null);
            }

            @Override
            public void onPageFinished(WebView view, String url) {
                view.evaluateJavascript("window.__TYPEPILOT_NATIVE__=true;", null);
            }
        });

        webView.loadUrl(VIRTUAL_ORIGIN + "/index.html");
    }

    @Override
    public void onBackPressed() {
        if (webView != null && webView.canGoBack()) webView.goBack();
        else super.onBackPressed();
    }

    @Override
    protected void onActivityResult(int requestCode, int resultCode, Intent data) {
        super.onActivityResult(requestCode, resultCode, data);
        if (requestCode == REQ_IMPORT_DB && resultCode == RESULT_OK && data != null && data.getData() != null) {
            importDbFromUri(data.getData());
        }
    }

    // ------------------------------------------------------------------
    // Static asset serving from APK assets
    // ------------------------------------------------------------------

    private WebResourceResponse serveAsset(Uri uri) {
        if (uri == null) return null;
        String url = uri.toString();
        if (!url.startsWith(VIRTUAL_ORIGIN + "/")) return null; // let WebView handle (should not happen)

        // Use getPath() so query strings and URL fragments (#/dashboard) never leak into the asset path.
        String path = uri.getPath();
        if (path == null) return notFound();
        if (path.startsWith("/")) path = path.substring(1);
        if (path.isEmpty()) path = "index.html";
        // SPA routes without extension -> index.html
        if (!path.startsWith(ASSET_WWW + "/") && !path.equals("index.html")
                && !path.equals("manifest.webmanifest") && !path.equals("service-worker.js")
                && !path.startsWith("css/") && !path.startsWith("js/")
                && !path.startsWith("fonts/") && !path.startsWith("img/")) {
            if (!path.contains(".")) path = "index.html";
        }
        String asset = path.equals("index.html") || path.equals("manifest.webmanifest")
                || path.equals("service-worker.js") || path.equals("native-bridge.js")
                || path.equals("typepilot-mobile.css")
                || path.startsWith("css/") || path.startsWith("js/")
                || path.startsWith("fonts/") || path.startsWith("img/")
                ? ASSET_WWW + "/" + path : null;
        if (asset == null) return notFound();

        try {
            InputStream in = getAssets().open(asset);
            return new WebResourceResponse(guessMime(asset), asset.endsWith(".html") ? "utf-8" : null, in);
        } catch (IOException e) {
            return notFound();
        }
    }

    private WebResourceResponse notFound() {
        return new WebResourceResponse("text/plain", "utf-8", 404, "Not Found", null,
                new ByteArrayInputStream("Not found".getBytes(StandardCharsets.UTF_8)));
    }

    private static String guessMime(String name) {
        String n = name.toLowerCase(Locale.ROOT);
        if (n.endsWith(".html")) return "text/html";
        if (n.endsWith(".css")) return "text/css";
        if (n.endsWith(".js")) return "application/javascript";
        if (n.endsWith(".json") || n.endsWith(".webmanifest")) return "application/manifest+json";
        if (n.endsWith(".svg")) return "image/svg+xml";
        if (n.endsWith(".png")) return "image/png";
        if (n.endsWith(".jpg") || n.endsWith(".jpeg")) return "image/jpeg";
        if (n.endsWith(".woff")) return "font/woff";
        if (n.endsWith(".woff2")) return "font/woff2";
        if (n.endsWith(".ttf") || n.endsWith(".ttc")) return "font/ttf";
        if (n.endsWith(".eot")) return "application/vnd.ms-fontobject";
        if (n.endsWith(".otf")) return "font/otf";
        return "application/octet-stream";
    }

    // ------------------------------------------------------------------
    // Database bootstrap / import / reset
    // ------------------------------------------------------------------

    private void ensureLocalDb() {
        if (dbFile.exists() && dbFile.length() > 0) return;
        try (InputStream in = getAssets().open(ASSET_WWW + "/data/tgurudb.db");
             OutputStream out = new FileOutputStream(dbFile)) {
            copyStream(in, out);
        } catch (IOException e) {
            Log.e(TAG, "Failed to copy bundled DB", e);
            Toast.makeText(this, "Failed to initialize database", Toast.LENGTH_LONG).show();
        }
    }

    private void importDbFromUri(Uri uri) {
        try (InputStream in = getContentResolver().openInputStream(uri);
             OutputStream out = new FileOutputStream(dbFile)) {
            copyStream(in, out);
            Toast.makeText(this, "Database imported", Toast.LENGTH_SHORT).show();
            webView.reload();
        } catch (Exception e) {
            Log.e(TAG, "DB import failed", e);
            Toast.makeText(this, "Import failed: " + e.getMessage(), Toast.LENGTH_LONG).show();
        }
    }

    private void resetDb() {
        if (dbFile.exists()) dbFile.delete();
        ensureLocalDb();
        Toast.makeText(this, "Database reset to bundled version", Toast.LENGTH_SHORT).show();
        webView.reload();
    }

    private static void copyStream(InputStream in, OutputStream out) throws IOException {
        byte[] buf = new byte[8192];
        int n;
        while ((n = in.read(buf)) > 0) out.write(buf, 0, n);
        out.flush();
    }

    private SQLiteDatabase openDb() {
        return SQLiteDatabase.openDatabase(dbFile.getAbsolutePath(), null,
                SQLiteDatabase.OPEN_READWRITE);
    }

    // ------------------------------------------------------------------
    // API implementation (mirrors server.js)
    // ------------------------------------------------------------------

    static class ApiResult {
        final int status;
        final Object body; // String, JSONObject or JSONArray

        ApiResult(int status, Object body) {
            this.status = status;
            this.body = body;
        }
    }

    /** Handle one API call. url is the full request URL as the SPA built it. */
    private ApiResult api(String method, String url, String authHeader, JSONObject body) {
        try {
            Uri u = Uri.parse(url);
            String path = u.getPath() == null ? "" : u.getPath();
            List<String> parts = new ArrayList<>();
            for (String p : path.split("/")) if (!p.isEmpty()) parts.add(p);
            while (!parts.isEmpty() && parts.get(0).equalsIgnoreCase("api")) parts.remove(0);
            String key = String.join("/", parts).toLowerCase(Locale.ROOT);
            String query = u.getQueryParameter("lesson_type") == null ? "" : u.getQueryParameter("lesson_type");

            SQLiteDatabase db = openDb();
            try {
                switch (key) {
                    case "checkvalidity":
                        return new ApiResult(200, "Active");
                    case "getuserdetail": {
                        JSONArray arr = new JSONArray();
                        Cursor c = findByEmail(db, str(body, "email"));
                        if (c != null) {
                            arr.put(publicUser(db, c));
                            c.close();
                        }
                        return new ApiResult(200, arr);
                    }
                    case "getalllessonsbytype": {
                        String type = str(body, "lesson_type").trim();
                        if (type.isEmpty()) return bad("lesson_type is required");
                        JSONArray arr = new JSONArray();
                        Cursor c = db.rawQuery("SELECT lesson_id, lesson_data, lesson_desc, lesson_type FROM lessons WHERE lesson_type = ? ORDER BY lesson_id", new String[]{type});
                        while (c.moveToNext()) {
                            JSONObject o = new JSONObject();
                            o.put("lesson_id", c.getString(0)); // TEXT → keeps "2.001"
                            o.put("lesson_data", c.getString(1));
                            o.put("lesson_desc", c.getString(2));
                            o.put("lesson_type", c.getString(3));
                            arr.put(o);
                        }
                        c.close();
                        return new ApiResult(200, arr);
                    }
                    case "getlessonidsbytype": {
                        String type = str(body, "lesson_type").trim();
                        if (type.isEmpty()) return bad("lesson_type is required");
                        JSONArray arr = new JSONArray();
                        Cursor c = db.rawQuery("SELECT lesson_id FROM lessons WHERE lesson_type = ? ORDER BY lesson_id", new String[]{type});
                        while (c.moveToNext()) arr.put(c.getString(0));
                        c.close();
                        return new ApiResult(200, arr);
                    }
                    case "showlessonpractice": {
                        String type = query.isEmpty() ? str(body, "lesson_type").trim() : query.trim();
                        if (type.isEmpty()) return bad("lesson_type is required");
                        JSONArray arr = new JSONArray();
                        Cursor c = db.rawQuery("SELECT lesson_id, lesson_desc, lesson_data FROM lessons WHERE lesson_type = ? ORDER BY lesson_id", new String[]{type});
                        while (c.moveToNext()) {
                            JSONObject o = new JSONObject();
                            o.put("lessonid", c.getString(0));
                            o.put("lessondesc", c.getString(1));
                            o.put("lessondata", c.getString(2));
                            o.put("timelesson", 5);
                            arr.put(o);
                        }
                        c.close();
                        return new ApiResult(200, arr);
                    }
                    case "savelesson":
                        return saveLesson(db, body);
                    case "addperformance":
                        return addPerformance(db, body);
                    case "getlessonperformance": {
                        int uid = userIdForEmail(db, str(body, "email"));
                        List<PerfRow> rows = performanceRows(db, uid, str(body, "lesson_type").trim());
                        return new ApiResult(200, aggregateStatus(rows));
                    }
                    case "getperformance": {
                        int uid = userIdForEmail(db, str(body, "email"));
                        return new ApiResult(200, getPerformanceRows(db, uid, str(body, "lesson_type").trim()));
                    }
                    case "plans": {
                        JSONArray arr = new JSONArray();
                        Cursor c = db.rawQuery("SELECT plan_id, price, duration FROM plans", null);
                        while (c.moveToNext()) {
                            JSONObject o = new JSONObject();
                            o.put("plan_id", intOrNull(c, 0));
                            o.put("price", intOrNull(c, 1));
                            o.put("duration", intOrNull(c, 2));
                            arr.put(o);
                        }
                        c.close();
                        return new ApiResult(200, arr);
                    }
                    case "useraccount": {
                        JSONArray arr = new JSONArray();
                        Cursor c = findByEmail(db, query.isEmpty() ? str(body, "email") : query);
                        if (c != null) {
                            JSONObject o = new JSONObject();
                            o.put("plan_id", JSONObject.NULL);
                            o.put("price", JSONObject.NULL);
                            o.put("duration", JSONObject.NULL);
                            o.put("subscription_id", JSONObject.NULL);
                            o.put("deactivated", JSONObject.NULL);
                            o.put("payment_date", JSONObject.NULL);
                            o.put("start_date", JSONObject.NULL);
                            o.put("end_date", JSONObject.NULL);
                            o.put("transaction_id", JSONObject.NULL);
                            arr.put(o);
                            c.close();
                        }
                        return new ApiResult(200, arr);
                    }
                    case "register":
                        return register(db, body);
                    case "changepassword":
                        return changePassword(db, body);
                    case "auth/signin":
                        return signIn(db, body);
                    case "auth/me": {
                        Cursor c = userFromToken(db, authHeader);
                        if (c == null) return new ApiResult(401, err("Unauthenticated."));
                        JSONObject o = publicUser(db, c);
                        c.close();
                        return new ApiResult(200, o);
                    }
                    case "auth/signout":
                        return new ApiResult(200, new JSONObject().put("message", "Signed out."));
                    case "send-mail": {
                        Cursor c = findByEmail(db, str(body, "email"));
                        if (c == null) return new ApiResult(404, err("Email not registered."));
                        c.close();
                        return new ApiResult(200, new JSONObject().put("data",
                                "Password reset is not available offline. Use the Change Password option after signing in."));
                    }
                    default:
                        return new ApiResult(404, err("Unknown API endpoint: " + path));
                }
            } finally {
                db.close();
            }
        } catch (JSONException e) {
            return new ApiResult(500, err("JSON error: " + e.getMessage()));
        } catch (Exception e) {
            Log.e(TAG, "api error " + url, e);
            return new ApiResult(500, err("Internal error: " + e.getMessage()));
        }
    }

    private static ApiResult bad(String msg) { return new ApiResult(400, err(msg)); }

    private static JSONObject err(String msg) {
        JSONObject o = new JSONObject();
        try { o.put("error", msg); } catch (JSONException ignored) {}
        return o;
    }

    private static String str(JSONObject body, String key) {
        if (body == null) return "";
        Object v = body.opt(key);
        if (v == null || v == JSONObject.NULL) return "";
        return v instanceof String ? (String) v : String.valueOf(v);
    }

    private static double toDouble(Object v) {
        if (v == null) return 0;
        if (v instanceof Number) return ((Number) v).doubleValue();
        try { return Double.parseDouble(String.valueOf(v)); } catch (Exception e) { return 0; }
    }

    private Cursor findByEmail(SQLiteDatabase db, String email) {
        if (email == null || email.trim().isEmpty()) return null;
        Cursor c = db.rawQuery("SELECT user_id, user_name, email, phone FROM users WHERE lower(email) = lower(?) ORDER BY user_id LIMIT 1", new String[]{email.trim()});
        if (c.moveToFirst()) return c;
        c.close();
        return null;
    }

    private JSONObject publicUser(SQLiteDatabase db, Cursor c) throws JSONException {
        JSONObject o = new JSONObject();
        o.put("id", c.getInt(0));
        o.put("name", c.getString(1));
        o.put("email", c.getString(2));
        o.put("phone", c.isNull(3) ? "" : c.getString(3));
        return o;
    }

    private int userIdForEmail(SQLiteDatabase db, String email) {
        Cursor c = findByEmail(db, email);
        if (c == null) return 0;
        int id = c.getInt(0);
        c.close();
        return id;
    }

    private ApiResult saveLesson(SQLiteDatabase db, JSONObject body) throws JSONException {
        Object rawIdObj = body == null ? null : body.opt("lesson_id");
        String rawId = rawIdObj == null || rawIdObj == JSONObject.NULL ? "" : String.valueOf(rawIdObj).trim();
        String type = str(body, "lesson_type").trim();
        String desc = str(body, "lesson_desc").trim();
        String data = str(body, "lesson_data");
        if (type.isEmpty()) return bad("lesson_type is required");
        if (desc.isEmpty()) return bad("Description is required");
        if (data.trim().isEmpty()) return bad("Lesson text is required");

        db.beginTransaction();
        try {
            if (!rawId.isEmpty()) {
                double lessonId;
                try { lessonId = Double.parseDouble(rawId); }
                catch (NumberFormatException e) { return bad("Invalid lesson id: " + rawId); }
                Cursor c = db.rawQuery("SELECT lesson_type FROM lessons WHERE lesson_id = ?", new String[]{rawId});
                String existingType = null;
                if (c.moveToFirst()) existingType = c.getString(0);
                c.close();
                if (existingType == null) return new ApiResult(404, err("Lesson " + rawId + " was not found"));
                if (!existingType.equals(type)) {
                    return bad("Lesson " + rawId + " belongs to \"" + existingType + "\", not \"" + type + "\".");
                }
                db.execSQL("UPDATE lessons SET lesson_desc = ?, lesson_data = ? WHERE lesson_id = ? AND lesson_type = ?",
                        new Object[]{desc, data, rawId, type});
                db.setTransactionSuccessful();
                return new ApiResult(200, new JSONObject()
                        .put("success", true).put("lesson_id", rawId).put("updated", true));
            }
            // New lesson: continue after max lesson_id
            double maxId = 0;
            Cursor c = db.rawQuery("SELECT MAX(lesson_id) FROM lessons", null);
            if (c.moveToFirst() && !c.isNull(0)) maxId = c.getDouble(0);
            c.close();
            long nextId = (long) Math.floor(maxId) + 1;
            db.execSQL("INSERT INTO lessons (lesson_id, lesson_data, lesson_desc, lesson_type) VALUES (?, ?, ?, ?)",
                    new Object[]{nextId, data, desc, type});
            db.setTransactionSuccessful();
            return new ApiResult(200, new JSONObject()
                    .put("success", true).put("lesson_id", String.valueOf(nextId)).put("created", true));
        } finally {
            db.endTransaction();
        }
    }

    private ApiResult addPerformance(SQLiteDatabase db, JSONObject body) throws JSONException {
        double lessonId = toDouble(body.opt("lesson_id"));
        if (lessonId == 0 && String.valueOf(body.opt("lesson_id")).trim().isEmpty())
            return bad("Invalid lesson_id");
        int uid = userIdForEmail(db, str(body, "email"));
        long now = System.currentTimeMillis();
        db.execSQL("INSERT INTO performances (user_id, lesson_id, gross_chars, right_chars, time_taken_sec, lesson_category, lesson_type, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
                new Object[]{uid, lessonId,
                        (long) Math.round(toDouble(body.opt("gross_chars"))),
                        (long) Math.round(toDouble(body.opt("right_chars"))),
                        toDouble(body.opt("time_taken_sec")),
                        str(body, "lesson_category"),
                        str(body, "lesson_type"), now, now});
        return new ApiResult(200, new JSONObject().put("success", true));
    }

    private static class PerfRow {
        final String id, cat;
        final double gross, right, sec;
        final long updated;
        PerfRow(String id, String cat, double gross, double right, double sec, long updated) {
            this.id = id; this.cat = cat; this.gross = gross; this.right = right; this.sec = sec; this.updated = updated;
        }
    }

    private List<PerfRow> performanceRows(SQLiteDatabase db, int uid, String lessonType) {
        List<PerfRow> rows = new ArrayList<>();
        Cursor c = lessonType == null || lessonType.isEmpty()
                ? db.rawQuery("SELECT lesson_id, lesson_category, gross_chars, right_chars, time_taken_sec, updated_at FROM performances WHERE user_id = ? ORDER BY updated_at ASC, pid ASC", new String[]{String.valueOf(uid)})
                : db.rawQuery("SELECT lesson_id, lesson_category, gross_chars, right_chars, time_taken_sec, updated_at FROM performances WHERE user_id = ? AND lesson_type = ? ORDER BY updated_at ASC, pid ASC", new String[]{String.valueOf(uid), lessonType});
        try {
            while (c.moveToNext()) {
                rows.add(new PerfRow(
                    c.getString(0),
                    c.isNull(1) ? "" : c.getString(1),
                    c.getDouble(2), c.getDouble(3), c.getDouble(4), c.getLong(5)));
            }
        } finally {
            c.close();
        }
        return rows;
    }

    private JSONArray aggregateStatus(List<PerfRow> rows) throws JSONException {
        Map<String, JSONObject> groups = new LinkedHashMap<>();
        Map<String, double[]> sums = new LinkedHashMap<>();
        for (PerfRow r : rows) {
            String gkey = r.id + "|" + r.cat;
            double minutes = r.sec / 60.0;
            double net = minutes > 0 ? r.right / 5.0 / minutes : 0;
            double grossSpd = minutes > 0 ? r.gross / 5.0 / minutes : 0;
            double acc = r.gross > 0 ? r.right / r.gross * 100 : 0;
            if (!groups.containsKey(gkey)) {
                JSONObject g = new JSONObject();
                g.put("lesson_id", r.id);
                g.put("lesson_category", r.cat);
                groups.put(gkey, g);
                sums.put(gkey, new double[]{net, grossSpd, acc, r.updated, 1});
            } else {
                double[] s = sums.get(gkey);
                s[0] += net; s[1] += grossSpd; s[2] += acc;
                s[3] = Math.max(s[3], r.updated);
                s[4] += 1;
            }
        }
        JSONArray arr = new JSONArray();
        for (JSONObject g : groups.values()) {
            double[] s = sums.get(g.getString("lesson_id") + "|" + g.getString("lesson_category"));
            g.put("net_speed", (int) Math.round(s[0] / s[4]));
            g.put("gross_speed", (int) Math.round(s[1] / s[4]));
            g.put("accuracy", (int) Math.round(s[2] / s[4]));
            g.put("attempts", (int) s[4]);
            g.put("updated_at", formatDate(s[3]));
            arr.put(g);
        }
        return arr;
    }

    private JSONArray getPerformanceRows(SQLiteDatabase db, int uid, String lessonType) throws JSONException {
        List<PerfRow> rows = performanceRows(db, uid, lessonType);
        Map<String, JSONObject> groups = new LinkedHashMap<>();
        Map<String, double[]> sums = new LinkedHashMap<>();
        for (PerfRow r : rows) {
            String gkey = r.id + "|" + r.cat;
            if (!groups.containsKey(gkey)) {
                JSONObject g = new JSONObject();
                g.put("lesson_id", r.id);
                g.put("lesson_category", r.cat);
                groups.put(gkey, g);
                sums.put(gkey, new double[]{r.gross, r.right, r.sec, r.updated, 1});
            } else {
                double[] s = sums.get(gkey);
                s[0] += r.gross; s[1] += r.right; s[2] += r.sec;
                s[3] = Math.max(s[3], r.updated); s[4]++;
            }
        }
        JSONArray arr = new JSONArray();
        for (Map.Entry<String, JSONObject> e : groups.entrySet()) {
            JSONObject g = e.getValue();
            double[] s = sums.get(e.getKey());
            int n = (int) s[4];
            g.put("gross_chars", (long) Math.round(s[0] / n));
            g.put("right_chars", (long) Math.round(s[1] / n));
            g.put("time_taken_sec", (long) Math.round(s[2] / n));
            g.put("updated_at", formatDate(s[3]));
            arr.put(g);
        }
        return arr;
    }

    private static String formatDate(double epochMs) {
        if (epochMs <= 0) return "";
        SimpleDateFormat f = new SimpleDateFormat("yyyy-MM-dd HH:mm", Locale.getDefault());
        return f.format(new Date((long) epochMs));
    }

    // ---------------- auth ----------------

    private void ensureAuthTable(SQLiteDatabase db) {
        db.execSQL("CREATE TABLE IF NOT EXISTS user_auth (user_id INTEGER PRIMARY KEY, password_hash TEXT NOT NULL, created_at TEXT)");
    }

    private ApiResult register(SQLiteDatabase db, JSONObject body) throws JSONException {
        String email = str(body, "email").trim();
        String password = str(body, "password");
        String name = str(body, "name").trim();
        if (name.isEmpty()) name = email.contains("@") ? email.split("@")[0] : "User";
        Object phoneObj = body == null ? null : body.opt("phone");
        String phone = phoneObj == null || phoneObj == JSONObject.NULL ? "" : String.valueOf(phoneObj);

        if (email.isEmpty() || !email.matches("^[^\\s@]+@[^\\s@]+\\.[^\\s@]+$"))
            return bad("Please enter a valid email address.");
        if (password.length() < 6) return bad("Password must be at least 6 characters.");

        db.beginTransaction();
        try {
            Cursor c = findByEmail(db, email);
            if (c != null) { c.close(); return bad("Email address already registered."); }
            db.execSQL("INSERT INTO users (user_name, email, phone) VALUES (?, ?, ?)",
                    new Object[]{name, email, phone.isEmpty() ? null : phone});
            long uid = -1;
            Cursor cc = db.rawQuery("SELECT last_insert_rowid()", null);
            if (cc.moveToFirst()) uid = cc.getLong(0);
            cc.close();
            ensureAuthTable(db);
            db.execSQL("INSERT INTO user_auth (user_id, password_hash, created_at) VALUES (?, ?, ?)",
                    new Object[]{uid, hashPassword(password), new SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).format(new Date())});
            db.setTransactionSuccessful();
            return new ApiResult(200, new JSONObject()
                    .put("success", true).put("message", "User registered successfully").put("user_id", uid));
        } finally {
            db.endTransaction();
        }
    }

    private ApiResult signIn(SQLiteDatabase db, JSONObject body) throws JSONException {
        Cursor c = findByEmail(db, str(body, "email"));
        if (c == null) return new ApiResult(401, err("Invalid email or password."));
        long uid = c.getLong(0);
        String email = c.getString(2);
        c.close();
        ensureAuthTable(db);
        Cursor a = db.rawQuery("SELECT password_hash FROM user_auth WHERE user_id = ?", new String[]{String.valueOf(uid)});
        String stored = a.moveToFirst() ? a.getString(0) : null;
        a.close();
        if (stored == null || !verifyPassword(str(body, "password"), stored))
            return new ApiResult(401, err("Invalid email or password."));
        JSONObject payload = new JSONObject();
        payload.put("uid", uid);
        payload.put("email", email);
        payload.put("iat", System.currentTimeMillis());
        String token = Base64.encodeToString(payload.toString().getBytes(StandardCharsets.UTF_8), Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
        return new ApiResult(200, new JSONObject().put("token", token));
    }

    private ApiResult changePassword(SQLiteDatabase db, JSONObject body) throws JSONException {
        Cursor c = findByEmail(db, str(body, "email"));
        if (c == null) return new ApiResult(200, new JSONObject().put("status", "error").put("message", "Account not found."));
        long uid = c.getLong(0);
        c.close();
        ensureAuthTable(db);
        Cursor a = db.rawQuery("SELECT password_hash FROM user_auth WHERE user_id = ?", new String[]{String.valueOf(uid)});
        String stored = a.moveToFirst() ? a.getString(0) : null;
        a.close();
        if (stored == null) return new ApiResult(200, new JSONObject().put("status", "error").put("message", "Account not found."));
        if (!verifyPassword(str(body, "password"), stored))
            return new ApiResult(200, new JSONObject().put("status", "error").put("message", "Current password is incorrect."));
        String newPass = str(body, "newpass");
        if (newPass.length() < 6)
            return new ApiResult(200, new JSONObject().put("status", "error").put("message", "New password must be at least 6 characters."));
        db.execSQL("UPDATE user_auth SET password_hash = ? WHERE user_id = ?", new Object[]{hashPassword(newPass), uid});
        return new ApiResult(200, new JSONObject().put("status", "success").put("message", "Password was successfully changed."));
    }

    private Cursor userFromToken(SQLiteDatabase db, String authHeader) {
        if (authHeader == null) return null;
        String t = authHeader.trim();
        if (t.toLowerCase(Locale.ROOT).startsWith("bearer ")) t = t.substring(7).trim();
        if (t.isEmpty()) return null;
        try {
            byte[] json = Base64.decode(t, Base64.URL_SAFE | Base64.NO_WRAP | Base64.NO_PADDING);
            JSONObject payload = new JSONObject(new String(json, StandardCharsets.UTF_8));
            String email = payload.optString("email", "");
            Cursor c = findByEmail(db, email);
            if (c == null) return null;
            if (payload.has("uid") && payload.optDouble("uid") != c.getLong(0)) { c.close(); return null; }
            return c;
        } catch (Exception e) {
            return null;
        }
    }

    // ---------------- password hashing ----------------
    // Format: pbkdf2$<saltHex>$<iterations>$<hashHex>  (compatible with server.js format style)

    private static String hashPassword(String password) {
        byte[] salt = new byte[16];
        new SecureRandom().nextBytes(salt);
        int iterations = 120000;
        byte[] hash = pbkdf2(password, salt, iterations, 256);
        return "pbkdf2$" + hex(salt) + "$" + iterations + "$" + hex(hash);
    }

    private static boolean verifyPassword(String password, String stored) {
        try {
            String[] parts = stored.split("\\$");
            if (parts.length != 4 || !parts[0].equals("pbkdf2")) return false;
            byte[] salt = unhex(parts[1]);
            int iterations = Integer.parseInt(parts[2]);
            byte[] expected = unhex(parts[3]);
            byte[] actual = pbkdf2(password, salt, iterations, expected.length * 8);
            return MessageDigest.isEqual(expected, actual);
        } catch (Exception e) {
            return false;
        }
    }

    private static byte[] pbkdf2(String password, byte[] salt, int iterations, int keyBits) {
        try {
            PBEKeySpec spec = new PBEKeySpec(password.toCharArray(), salt, iterations, keyBits);
            return SecretKeyFactory.getInstance("PBKDF2WithHmacSHA256").generateSecret(spec).getEncoded();
        } catch (Exception e) {
            throw new RuntimeException(e);
        }
    }

    private static String hex(byte[] b) {
        StringBuilder sb = new StringBuilder();
        for (byte x : b) sb.append(String.format("%02x", x));
        return sb.toString();
    }

    private static byte[] unhex(String s) {
        int len = s.length();
        byte[] out = new byte[len / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(s.substring(i * 2, i * 2 + 2), 16);
        return out;
    }

    private static Object intOrNull(Cursor c, int col) {
        return c.isNull(col) ? JSONObject.NULL : (Object) c.getInt(col);
    }

    // ------------------------------------------------------------------
    // JS bridge
    // ------------------------------------------------------------------

    private class Bridge {

        @JavascriptInterface
        public String request(String method, String url, String headersJson, String bodyJson) {
            JSONObject body = null;
            if (bodyJson != null && !bodyJson.trim().isEmpty()) {
                try { body = new JSONObject(bodyJson); }
                catch (JSONException e) { body = new JSONObject(); }
            }
            String auth = null;
            if (headersJson != null) {
                try {
                    JSONObject h = new JSONObject(headersJson);
                    // headers may be stored lowercase by the shim
                    auth = h.has("Authorization") ? h.getString("Authorization")
                         : h.has("authorization") ? h.getString("authorization") : null;
                } catch (JSONException ignored) {}
            }
            ApiResult r = api(method == null ? "GET" : method.toUpperCase(Locale.ROOT), url, auth, body);
            try {
                JSONObject envelope = new JSONObject();
                envelope.put("status", r.status);
                if (r.body instanceof String) envelope.put("body", (String) r.body);
                else envelope.put("body", r.body);
                return envelope.toString();
            } catch (JSONException e) {
                return "{\"status\":500,\"body\":{\"error\":\"bridge error\"}}";
            }
        }

        @JavascriptInterface
        public void importDb() {
            runOnUiThread(() -> {
                Intent i = new Intent(Intent.ACTION_OPEN_DOCUMENT);
                i.addCategory(Intent.CATEGORY_OPENABLE);
                i.setType("*/*");
                startActivityForResult(Intent.createChooser(i, "Choose tgurudb.db"), REQ_IMPORT_DB);
            });
        }

        @JavascriptInterface
        public void resetDb() {
            runOnUiThread(MainActivity.this::resetDb);
        }

        @JavascriptInterface
        public void toast(String msg) {
            runOnUiThread(() -> Toast.makeText(MainActivity.this, msg, Toast.LENGTH_SHORT).show());
        }
    }
}
