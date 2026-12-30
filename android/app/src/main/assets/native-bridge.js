/* TypePilot native bridge (Android WebView).
 * Loaded as the FIRST script in index.html (injected by the build script).
 * - Sets window.__TYPEPILOT_NATIVE__ so index.html skips service-worker registration.
 * - Replaces XMLHttpRequest/fetch for /api/... calls with synchronous calls to
 *   the Java bridge (window.TypePilotNativeBridge.request).
 * - Adds a hidden textarea + floating "Type here" pill so the soft keyboard
 *   can drive the SPA's document-level keydown/keypress/keyup handlers.
 */
(function () {
  "use strict";
  window.__TYPEPILOT_NATIVE__ = true;
  var NATIVE = window.TypePilotNativeBridge;
  if (!NATIVE) {
    console.error("TypePilotNativeBridge missing; API calls will fail");
  }

  function absUrl(url) {
    try {
      return new URL(url, location.href).toString();
    } catch (e) {
      return url;
    }
  }
  function isApi(url) {
    return typeof url === "string" && url.indexOf("/api/") !== -1;
  }

  // ------------------------------------------------------------------
  // XMLHttpRequest replacement (only /api/ requests use the bridge)
  // ------------------------------------------------------------------
  var OrigXHR = window.XMLHttpRequest;

  function BridgeXHR() {
    if (!(this instanceof BridgeXHR)) return new BridgeXHR();
    this._method = "GET";
    this._url = "";
    this._async = true;
    this._requestHeaders = {};
    this.readyState = 0;
    this.status = 0;
    this.statusText = "";
    this.responseText = "";
    this.response = "";
    this.responseType = "";
    this.responseURL = "";
    this.onreadystatechange = null;
    this.onload = null;
    this.onerror = null;
    this.onabort = null;
    this.ontimeout = null;
    this._listeners = {};
  }

  BridgeXHR.prototype.open = function (method, url, async) {
    this._method = (method || "GET").toUpperCase();
    this._url = String(url);
    this._async = async !== false;
    this.readyState = 1;
    this.fire("readystatechange");
  };

  BridgeXHR.prototype.setRequestHeader = function (name, value) {
    this._requestHeaders[name] = value;
  };

  BridgeXHR.prototype.getAllResponseHeaders = function () {
    return "content-type: application/json\r\n";
  };

  BridgeXHR.prototype.getResponseHeader = function (name) {
    if (String(name).toLowerCase() === "content-type") return "application/json";
    return null;
  };

  BridgeXHR.prototype.addEventListener = function (type, fn) {
    (this._listeners[type] = this._listeners[type] || []).push(fn);
  };

  BridgeXHR.prototype.removeEventListener = function (type, fn) {
    var list = this._listeners[type] || [];
    var i = list.indexOf(fn);
    if (i >= 0) list.splice(i, 1);
  };

  BridgeXHR.prototype.fire = function (type, arg) {
    var ev = { type: type, target: this, currentTarget: this };
    var handler = this["on" + type];
    if (typeof handler === "function") handler.call(this, ev);
    var list = (this._listeners[type] || []).slice();
    for (var i = 0; i < list.length; i++) {
      try { list[i].call(this, ev); } catch (e) { console.error(e); }
    }
  };

  BridgeXHR.prototype.abort = function () {
    this.fire("abort");
  };

  BridgeXHR.prototype.send = function (body) {
    var self = this;
    if (!isApi(this._url) || !NATIVE) {
      // Non-API request: use the real XHR
      realSend(this, body);
      return;
    }
    // Synchronous call into Java
    var headersJson = "{}";
    try { headersJson = JSON.stringify(self._requestHeaders); } catch (e) {}
    var payload = body;
    if (payload && typeof payload !== "string") payload = String(payload);
    var raw;
    try {
      raw = NATIVE.request(self._method, absUrl(self._url), headersJson, payload || "");
    } catch (e) {
      self.readyState = 4;
      self.status = 0;
      self.statusText = "Bridge error";
      self.responseText = "";
      self.response = "";
      self.fire("readystatechange");
      self.fire("error");
      return;
    }
    var bodyText = "";
    var status = 500;
    try {
      var env = JSON.parse(raw);
      status = env.status || 500;
      if (typeof env.body === "string") bodyText = env.body;
      else bodyText = JSON.stringify(env.body === undefined ? null : env.body);
    } catch (e) {
      bodyText = raw;
    }
    self.readyState = 4;
    self.status = status;
    self.statusText = status === 200 ? "OK" : "Error";
    self.responseText = bodyText;
    self.response = self.responseType === "text" ? bodyText : bodyText;
    self.responseURL = absUrl(self._url);
    self.fire("readystatechange");
    self.fire("load");
  };

  // Run a non-API request through a genuine XHR, proxying events back.
  function realSend(fake, body) {
    var real = new OrigXHR();
    var proxy = function (type) {
      return function () {
        fake.readyState = real.readyState;
        fake.status = real.status;
        fake.statusText = real.statusText;
        fake.responseText = real.responseText;
        fake.response = real.response;
        fake.responseURL = real.responseURL;
        fake.fire(type);
        if (type === "readystatechange" && real.readyState === 4) {
          fake.fire("load");
        }
      };
    };
    real.onreadystatechange = proxy("readystatechange");
    real.onerror = proxy("error");
    real.onabort = proxy("abort");
    real.ontimeout = proxy("timeout");
    try {
      real.open(fake._method, fake._url, fake._async);
      for (var k in fake._requestHeaders) {
        try { real.setRequestHeader(k, fake._requestHeaders[k]); } catch (e) {}
      }
      real.send(body);
    } catch (e) {
      fake.status = 0;
      fake.readyState = 4;
      fake.fire("error");
    }
  }

  window.XMLHttpRequest = BridgeXHR;

  // ------------------------------------------------------------------
  // fetch replacement for /api/ calls
  // ------------------------------------------------------------------
  var origFetch = window.fetch;
  window.fetch = function (input, init) {
    var url = typeof input === "string" ? input : (input && input.url) || String(input);
    var method = ((init && init.method) || "GET").toUpperCase();
    if (!isApi(url) || !NATIVE) return origFetch.apply(window, arguments);
    var headers = {};
    try {
      if (init && init.headers) {
        if (typeof init.headers.forEach === "function") init.headers.forEach(function (v, k) { headers[k] = v; });
        else for (var k in init.headers) headers[k] = init.headers[k];
      }
    } catch (e) {}
    var raw;
    try {
      raw = NATIVE.request(method, absUrl(url), JSON.stringify(headers), (init && init.body) || "");
    } catch (e) {
      return Promise.reject(e);
    }
    var bodyText = "";
    var status = 500;
    try {
      var env = JSON.parse(raw);
      status = env.status || 500;
      bodyText = typeof env.body === "string" ? env.body : JSON.stringify(env.body === undefined ? null : env.body);
    } catch (e2) {
      bodyText = raw;
    }
    var resp = {
      ok: status >= 200 && status < 300,
      status: status,
      statusText: status === 200 ? "OK" : "Error",
      url: absUrl(url),
      headers: { get: function () { return "application/json"; } },
      text: function () { return Promise.resolve(bodyText); },
      json: function () { return Promise.resolve(JSON.parse(bodyText)); },
      clone: function () { return resp; }
    };
    return Promise.resolve(resp);
  };

  // ------------------------------------------------------------------
  // Soft keyboard proxy for the typing tutor
  // ------------------------------------------------------------------
  function ready(fn) {
    if (document.readyState === "loading") document.addEventListener("DOMContentLoaded", fn);
    else fn();
  }

  ready(function () {
    var ta = document.createElement("textarea");
    ta.id = "__typepilot_kb_proxy__";
    ta.setAttribute("autocapitalize", "off");
    ta.setAttribute("autocorrect", "off");
    ta.setAttribute("spellcheck", "false");
    ta.setAttribute("aria-hidden", "true");
    ta.style.cssText =
      "position:fixed;left:0;bottom:0;width:100%;height:1px;opacity:0.01;border:0;" +
      "padding:0;margin:0;z-index:-1;background:transparent;font-size:16px;";
    document.body.appendChild(ta);

    function synthesize(type, opts) {
      try {
        var e = new KeyboardEvent(type, opts);
        ta.dispatchEvent(e);
      } catch (err) { /* ignore */ }
    }

    function sendChar(ch, keyCode) {
      var code = keyCode == null ? ch.charCodeAt(0) : keyCode;
      synthesize("keydown", { key: ch, keyCode: code, which: code, charCode: 0, bubbles: true, cancelable: true });
      synthesize("keypress", { key: ch, keyCode: code, which: code, charCode: code, bubbles: true, cancelable: true });
      synthesize("keyup", { key: ch, keyCode: code, which: code, charCode: 0, bubbles: true, cancelable: true });
    }

    function sendKey(name, code) {
      synthesize("keydown", { key: name, keyCode: code, which: code, charCode: 0, bubbles: true, cancelable: true });
      synthesize("keypress", { key: name, keyCode: code, which: code, charCode: 0, bubbles: true, cancelable: true });
      synthesize("keyup", { key: name, keyCode: code, which: code, charCode: 0, bubbles: true, cancelable: true });
    }

    var lastValue = "";
    ta.addEventListener("input", function () {
      var v = ta.value;
      if (v.length > lastValue.length) {
        for (var i = lastValue.length; i < v.length; i++) sendChar(v.charAt(i));
      } else if (v.length < lastValue.length) {
        for (var i = 0; i < lastValue.length - v.length; i++) sendKey("Backspace", 8);
      }
      lastValue = v;
      // keep the buffer short so it never scrolls
      if (v.length > 40) { ta.value = ""; lastValue = ""; }
      ta.setSelectionRange(ta.value.length, ta.value.length);
    });

    // Some keyboards still emit real key events for Backspace/Enter.
    ta.addEventListener("keydown", function (e) {
      if (e.key === "Backspace" || e.key === "Enter" || e.key === "Tab") {
        e.preventDefault();
        sendKey(e.key, e.keyCode || (e.key === "Backspace" ? 8 : e.key === "Enter" ? 13 : 9));
      }
    });

    // Floating pill to summon the soft keyboard.
    var pill = document.createElement("div");
    pill.id = "__typepilot_kb_pill__";
    pill.textContent = "⌨ Tap to type";
    pill.style.cssText =
      "position:fixed;right:12px;bottom:14px;z-index:3400;background:#16a34a;" +
      "color:#fff;padding:9px 14px;border-radius:20px;font:600 13px system-ui,sans-serif;cursor:pointer;" +
      "box-shadow:0 3px 12px rgba(0,0,0,.28);display:none;";
    pill.onclick = function () {
      ta.style.zIndex = "2147483000";
      ta.style.opacity = "1";
      ta.style.height = "36px";
      ta.style.background = "#fff";
      ta.style.left = "8px";
      ta.style.right = "8px";
      ta.style.width = "auto";
      ta.focus();
      try { ta.setSelectionRange(ta.value.length, ta.value.length); } catch (e) {}
      NATIVE && NATIVE.toast && NATIVE.toast("Keyboard open — start typing");
    };
    document.body.appendChild(pill);

    // Show the "Tap to type" pill only while a typing dialog is open.
    function syncPill() {
      var openDialog = document.querySelector(".el-dialog__wrapper:not([style*='display: none']) .el-dialog");
      if (openDialog) pill.classList.add("tp-show");
      else pill.classList.remove("tp-show");
      document.body.classList.toggle("tp-typing", !!openDialog);
    }
    setInterval(syncPill, 400);
    document.addEventListener("click", syncPill, true);
    syncPill();
  });

  // ------------------------------------------------------------------
  // Mobile app shell: hamburger drawer + native "⋮" menu
  // ------------------------------------------------------------------
  ready(function () {
    var navBtn = document.createElement("button");
    navBtn.id = "tp-nav-btn";
    navBtn.type = "button";
    navBtn.setAttribute("aria-label", "Menu");
    navBtn.textContent = "☰";

    var moreBtn = document.createElement("button");
    moreBtn.id = "tp-more-btn";
    moreBtn.type = "button";
    moreBtn.setAttribute("aria-label", "More options");
    moreBtn.textContent = "⋮";

    var backdrop = document.createElement("div");
    backdrop.className = "tp-drawer-backdrop";

    var menu = document.createElement("div");
    menu.id = "tp-native-menu";
    menu.innerHTML =
      '<div class="tp-menu-label">TypePilot Offline</div>' +
      '<div data-action="import">📂 Import tgurudb.db</div>' +
      '<div data-action="reset">↺ Reset to Bundled DB</div>' +
      '<div data-action="refresh">⟳ Reload App</div>' +
      '<div data-action="about">ℹ About</div>';

    document.body.appendChild(backdrop);
    document.body.appendChild(navBtn);
    document.body.appendChild(moreBtn);
    document.body.appendChild(menu);

    function setDrawer(open) {
      var sider = document.querySelector(".ivu-layout-sider");
      if (sider) sider.classList.toggle("tp-drawer-open", !!open);
      backdrop.classList.toggle("tp-show", !!open);
    }
    function setMenu(open) {
      menu.classList.toggle("tp-show", !!open);
    }

    navBtn.onclick = function (e) {
      e.stopPropagation();
      setMenu(false);
      var sider = document.querySelector(".ivu-layout-sider");
      setDrawer(!(sider && sider.classList.contains("tp-drawer-open")));
    };
    moreBtn.onclick = function (e) {
      e.stopPropagation();
      setDrawer(false);
      setMenu(!menu.classList.contains("tp-show"));
    };
    backdrop.onclick = function () { setDrawer(false); };
    menu.onclick = function (e) {
      var act = e.target && e.target.getAttribute && e.target.getAttribute("data-action");
      if (!act) return;
      setMenu(false);
      if (act === "import") { NATIVE && NATIVE.importDb && NATIVE.importDb(); }
      else if (act === "reset") { NATIVE && NATIVE.resetDb && NATIVE.resetDb(); }
      else if (act === "refresh") { location.reload(); }
      else if (act === "about") {
        NATIVE && NATIVE.toast && NATIVE.toast("TypePilot Offline v1.0.0 — 100% local, no internet");
      }
    };
    // Close drawer when a navigation item is chosen.
    document.addEventListener("click", function (e) {
      var sider = document.querySelector(".ivu-layout-sider");
      if (sider && sider.classList.contains("tp-drawer-open") &&
          sider.contains(e.target) && !navBtn.contains(e.target)) {
        setTimeout(function () { setDrawer(false); }, 60);
      }
      if (!menu.contains(e.target) && !moreBtn.contains(e.target)) setMenu(false);
    }, false);
  });
})();
