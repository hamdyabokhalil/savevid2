/* ══════════════════════════════════════════════════════════
   SaveVid — جسر الاتصال بالخادم المحلي  (boot)

   الهدف:
   عند فتح index.html بالنقر المزدوج على الملف (file://) تتصل
   الصفحة بخادم SaveVid المحلي تلقائياً — دون تشغيل SaveVid.exe
   أو RUN-WINDOWS.bat — ثم تُبلّغ app.js بعنوان الخادم الجاهز.

   كيف يعمل:
   1) يحفظ عنوان الخادم الناجح في localStorage ليُستخدم فوراً في
      الزيارة التالية (اتصال بلا انتظار).
   2) يفحص /api/health كل 1.2 ثانية، ويستمر بالمحاولة كل 5 ثوانٍ
      حتى لو تأخّر تشغيل الخادم.
   3) يعرض مؤشراً صغيراً أسفل الصفحة: «جارٍ الاتصال» → «تم الاتصال»
      أو «الخادم متوقف» مع زر إعادة المحاولة.
   4) عند النجاح يُطلق حدث sv:connected فيعيد app.js الفحص تلقائياً.

   هذا الملف لا يفعل شيئاً عندما تُقدَّم الصفحة من الخادم نفسه أو
   عندما يكون apiBase مضبوطاً على خادم منشور.
   ══════════════════════════════════════════════════════════ */
(function () {
  "use strict";

  var cfg = window.SV_CONFIG || {};
  if (cfg.apiBase) return;                       // خادم منشور مُهيّأ مسبقاً
  if (location.protocol !== "file:") return;     // الصفحة قادمة من الخادم

  var BASES = ["http://127.0.0.1:4180"];
  var STORE = "sv.api.base";
  var FAST_MS = 1200;        // إعادة الفحص السريعة
  var SLOW_MS = 5000;        // بعد ظهور «متوقف»
  var OFFLINE_AFTER = 12000; // متى نُظهر حالة التوقف
  var PROBE_MS = 2500;       // مهلة كل فحص

  var lang = /^en/i.test(document.documentElement.getAttribute("lang") || "ar") ? "en" : "ar";
  var TXT = {
    ar: { wait: "جارٍ الاتصال بالخادم المحلي…", ok: "تم الاتصال بالخادم المحلي", off: "الخادم المحلي متوقف", retry: "إعادة المحاولة" },
    en: { wait: "Connecting to the local server…", ok: "Connected to the local server", off: "Local server is offline", retry: "Retry" }
  }[lang];

  /* عنوان محفوظ من زيارة سابقة: يبدأ app.js به فوراً */
  try {
    var saved = localStorage.getItem(STORE);
    if (saved) window.SV_API_BASE = saved;
  } catch (e) { /* file:// قد يمنع التخزين */ }

  var CSS =
    '#svBootPill{position:fixed;inset-inline-start:18px;bottom:18px;z-index:9999;display:flex;align-items:center;' +
    'gap:9px;padding:9px 14px;border-radius:999px;background:rgba(9,15,20,.94);color:#e6f4f2;' +
    'border:1px solid rgba(255,255,255,.14);box-shadow:0 12px 34px rgba(0,0,0,.38);' +
    'font:600 13px/1.35 "Cairo",system-ui,-apple-system,"Segoe UI",Tahoma,sans-serif;' +
    'opacity:0;transform:translateY(10px);pointer-events:none;' +
    'transition:opacity .3s ease,transform .3s ease}' +
    '#svBootPill.sv-in{opacity:1;transform:none;pointer-events:auto}' +
    '#svBootPill .sv-dot{width:9px;height:9px;border-radius:50%;background:#38bdf8;flex:0 0 auto}' +
    '#svBootPill.sv-wait .sv-dot{animation:svBootPulse 1.15s ease-in-out infinite}' +
    '#svBootPill.sv-ok .sv-dot{background:#34d399;box-shadow:0 0 10px rgba(52,211,153,.75)}' +
    '#svBootPill.sv-off .sv-dot{background:#fbbf24}' +
    '#svBootPill .sv-retry{all:unset;cursor:pointer;padding:3px 10px;border-radius:999px;' +
    'background:rgba(251,191,36,.16);color:#fde68a;font-weight:700;font-size:12px;' +
    'border:1px solid rgba(251,191,36,.35);white-space:nowrap}' +
    '#svBootPill .sv-retry[hidden]{display:none!important}' +
    '#svBootPill .sv-retry:hover{background:rgba(251,191,36,.28)}' +
    '@keyframes svBootPulse{0%,100%{opacity:.35;transform:scale(.85)}50%{opacity:1;transform:scale(1.15)}}' +
    '@media (prefers-reduced-motion:reduce){#svBootPill{transition:none}#svBootPill.sv-wait .sv-dot{animation:none}}';

  var pill = null, label = null, retryBtn = null;
  var connected = false, state = "", startedAt = 0, timer = 0, baseIndex = 0;

  function build() {
    if (pill) return pill;
    if (!document.body) return null;

    var style = document.createElement("style");
    style.id = "svBootStyle";
    style.textContent = CSS;
    document.head.appendChild(style);

    pill = document.createElement("div");
    pill.id = "svBootPill";
    pill.dir = lang === "en" ? "ltr" : "rtl";
    pill.setAttribute("role", "status");
    pill.setAttribute("aria-live", "polite");

    var dot = document.createElement("span");
    dot.className = "sv-dot";

    label = document.createElement("span");
    label.className = "sv-msg";

    retryBtn = document.createElement("button");
    retryBtn.type = "button";
    retryBtn.className = "sv-retry";
    retryBtn.textContent = TXT.retry;
    retryBtn.hidden = true;
    retryBtn.addEventListener("click", function (ev) {
      ev.preventDefault();
      retryBtn.hidden = true;
      startedAt = Date.now();
      paint("wait");
      tick();
    });

    pill.appendChild(dot);
    pill.appendChild(label);
    pill.appendChild(retryBtn);
    document.body.appendChild(pill);
    return pill;
  }

  function paint(next) {
    if (state === next && next !== "wait") return;
    state = next;
    build();
    if (!pill) return;
    pill.className = "sv-" + (next === "connected" ? "ok" : next === "offline" ? "off" : "wait") + " sv-in";
    retryBtn.hidden = next !== "offline";
    if (next === "connected") {
      label.textContent = TXT.ok;
      window.setTimeout(function () { if (pill) pill.classList.remove("sv-in"); }, 2400);
    } else if (next === "offline") {
      label.textContent = TXT.off;
    } else {
      label.textContent = TXT.wait;
    }
  }

  function probe(base) {
    return new Promise(function (resolve) {
      var done = false;
      var ctl = typeof AbortController === "function" ? new AbortController() : null;
      var kill = window.setTimeout(function () {
        if (done) return;
        done = true;
        if (ctl) { try { ctl.abort(); } catch (e) { /* ignore */ } }
        resolve(false);
      }, PROBE_MS);

      fetch(base + "/api/health", { cache: "no-store", signal: ctl ? ctl.signal : undefined })
        .then(function (res) { return res.ok ? res.json() : null; })
        .then(function (json) {
          if (done) return;
          done = true;
          window.clearTimeout(kill);
          resolve(Boolean(json && json.ok));
        })
        .catch(function () {
          if (done) return;
          done = true;
          window.clearTimeout(kill);
          resolve(false);
        });
    });
  }

  function onConnected(base) {
    if (connected) return;
    connected = true;
    window.clearTimeout(timer);
    window.SV_API_BASE = base;
    try { localStorage.setItem(STORE, base); } catch (e) { /* ignore */ }
    paint("connected");
    try {
      window.dispatchEvent(new CustomEvent("sv:connected", { detail: { base: base } }));
    } catch (e) {
      window.dispatchEvent(new Event("sv:connected"));
    }
  }

  function tick() {
    if (connected) return;
    window.clearTimeout(timer);

    (function attempt(i) {
      if (connected) return;
      if (i >= BASES.length) {
        if (Date.now() - startedAt >= OFFLINE_AFTER) paint("offline");
        timer = window.setTimeout(tick, state === "offline" ? SLOW_MS : FAST_MS);
        return;
      }
      probe(BASES[i]).then(function (ok) {
        if (ok) { baseIndex = i; onConnected(BASES[i]); return; }
        attempt(i + 1);
      });
    })(0);
  }

  function start() {
    startedAt = Date.now();
    if (!document.body) {
      document.addEventListener("DOMContentLoaded", start, { once: true });
      return;
    }
    // لا نُظهر المؤشر قبل 600ms حتى لا يظهر وميض عند الاتصال الفوري
    window.setTimeout(function () { if (!connected && state !== "wait") paint("wait"); }, 600);
    tick();
  }

  document.addEventListener("visibilitychange", function () {
    if (document.visibilityState === "visible" && !connected) {
      if (state === "offline") { startedAt = Date.now(); paint("wait"); }
      tick();
    }
  });

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", start, { once: true });
  } else {
    start();
  }
})();
