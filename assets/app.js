/* ══════════════════════════════════════════════════════════
   SaveVid — منطق الواجهة
   - تحقّق من الرابط + كشف المنصة
   - تحليل عبر الخادم (إن وُجد) أو وضع المعاينة
   - اختيار الجودة والتحميل
   - تبديل اللغة (عربي / English) مع قلب الاتجاه
   ══════════════════════════════════════════════════════════ */

(() => {
  "use strict";

  const SV = window.SV;
  const $  = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

  /* ── عناصر الصفحة ── */
  const el = {
    form:      $("#downloadForm"),
    url:       $("#videoUrl"),
    wrap:      $("#inputWrap"),
    btn:       $("#downloadBtn"),
    btnLabel:  $("#downloadBtn .btn-label"),
    spinner:   $("#downloadBtn .spinner"),
    paste:     $("#pasteBtn"),
    msg:       $("#msg"),
    hint:      $("#hintText"),
    result:    $("#result"),
    resultSrc: $("#resultSrc"),
    grid:      $("#qualityGrid"),
    note:      $("#resultNote"),
    noteText:  $("#resultNoteText"),
    title:     $("#videoTitle"),
    author:    $("#videoAuthor span"),
    dStat:     $("#statDuration"),
    pStat:     $("#statPlatform"),
    sStat:     $("#statSize"),
    badge:     $("#thumbPlatform"),
    time:      $("#thumbDuration"),
    toastWrap: $("#toastWrap"),
    banner:    $("#modeBanner"),
    bannerTitle: $("#modeBannerTitle"),
    bannerBody:  $("#modeBannerBody"),
  };

  /* ── الحالة ── */
  /* عنوان الخادم: عند فتح الصفحة كملف نستخدم الخادم المحلي مباشرة */
  const REMOTE = (window.SV_CONFIG && window.SV_CONFIG.apiBase || "").trim().replace(/\/$/, "");
  let API_BASE = REMOTE || (window.SV_API_BASE || "") || (location.protocol === "file:" ? "http://127.0.0.1:4180" : "");

  /* يؤكّد boot.js الاتصال بالخادم المحلي بعد فحصه، فنعيد الفحص فوراً */
  window.addEventListener("sv:connected", (ev) => {
    const base = ev && ev.detail && ev.detail.base;
    if (!REMOTE && base) API_BASE = String(base).replace(/\/$/, "");
    probeEngine();
  });

  const state = {
    live: false,
    data: null,
    url: "",
    type: "video",
    needsBackend: false,
    lang: "ar",
  };

  /* ترجمة نصوص الواجهة الديناميكية */
  const T = (key, ...args) => {
    const dict = SV.ui[state.lang] || SV.ui.ar;
    const value = dict[key] ?? SV.ui.ar[key] ?? key;
    return typeof value === "function" ? value(...args) : value;
  };

  /* ── حالة المحرّك: هل الخادم يعمل؟ وهل yt-dlp جاهز؟ ── */
  let engineState = "unknown";   // unknown | ok | no-server | no-engine
  let engineInfo = null;

  function renderModeBanner() {
    if (!el.banner) return;
    if (engineState === "ok" || engineState === "unknown") {
      el.banner.hidden = true;
      return;
    }
    const noServer = engineState === "no-server";
    el.bannerTitle.textContent = T(noServer ? "bannerNoServerTitle" : "bannerNoEngineTitle");
    el.bannerBody.innerHTML = T(noServer ? "bannerNoServerBody" : "bannerNoEngineBody");
    el.banner.hidden = false;
  }

  async function probeEngine() {
    try {
      const res = await fetch(`${API_BASE}/api/health`, { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const info = await res.json();
      engineInfo = info;
      engineState = info && info.ready ? "ok" : "no-engine";
    } catch {
      engineState = "no-server";
    }
    renderModeBanner();
  }

  /* ── المنصات المدعومة ── */
  const PLATFORMS = [
    { key: "youtube",   ar: "يوتيوب",   en: "YouTube",   re: /(?:youtube\.com|youtu\.be)/i },
    { key: "instagram", ar: "إنستغرام", en: "Instagram", re: /instagram\.com|instagr\.am/i },
    { key: "tiktok",    ar: "تيك توك",  en: "TikTok",    re: /tiktok\.com|vm\.tiktok/i },
    { key: "facebook",  ar: "فيسبوك",   en: "Facebook",  re: /(?:facebook\.com|fb\.watch|fb\.com)/i },
    { key: "twitter",   ar: "إكس",      en: "X",         re: /(?:twitter\.com|x\.com|t\.co)/i },
    { key: "pinterest", ar: "بينترست",  en: "Pinterest", re: /(?:pinterest\.[a-z.]+|pin\.it)/i },
    { key: "reddit",    ar: "ريديت",    en: "Reddit",    re: /(?:reddit\.com|redd\.it)/i },
    { key: "vimeo",     ar: "فيميو",    en: "Vimeo",     re: /vimeo\.com/i },
    { key: "snapchat",  ar: "سناب شات", en: "Snapchat",  re: /snapchat\.com/i },
    { key: "linkedin",  ar: "لينكدإن",  en: "LinkedIn",  re: /linkedin\.com/i },
    { key: "telegram",  ar: "تيليجرام", en: "Telegram",  re: /(?:t\.me|telegram\.)/i },
    { key: "dailymotion", ar: "ديلي موشن", en: "Dailymotion", re: /dailymotion\.com|dai\.ly/i },
  ];

  const platName = (p) => (p ? (state.lang === "ar" ? p.ar : p.en) : "");

  /* ── تعريف الجودات ── */
  const VIDEO_LADDER = [
    { id: "360",  label: "360p",    sub: "subSD",     kbps: 700,   tag: "" },
    { id: "480",  label: "480p",    sub: "subSDPlus", kbps: 1200,  tag: "tagLight" },
    { id: "720",  label: "720p HD", sub: "subBest",   kbps: 2500,  tag: "tagBest" },
    { id: "1080", label: "1080p",   sub: "subFullHD", kbps: 4800,  tag: "" },
    { id: "1440", label: "2K",      sub: "subQHD",    kbps: 9000,  tag: "" },
    { id: "2160", label: "4K",      sub: "subUHD",    kbps: 18000, tag: "" },
  ];

  const AUDIO_LADDER = [
    { id: "mp3-128", label: "MP3", sub: "128 kbps", kbps: 128, tag: "" },
    { id: "mp3-320", label: "MP3", sub: "320 kbps", kbps: 320, tag: "tagHQ" },
    { id: "m4a",     label: "M4A", sub: "AAC · 192", kbps: 192, tag: "" },
  ];

  const ICONS = {
    video: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><rect x="2.5" y="6" width="13" height="12" rx="2.5"/><path d="M15.5 10.5 21 7.5v9l-5.5-3z"/></svg>`,
    audio: `<svg viewBox="0 0 24 24" width="19" height="19" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M9 18V6l10-2v12"/><circle cx="6.5" cy="18" r="2.5"/><circle cx="16.5" cy="16" r="2.5"/></svg>`,
    dl:    `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.9" stroke-linecap="round" stroke-linejoin="round"><path d="M12 3.5v11"/><path d="M7.5 10.5 12 15l4.5-4.5"/><path d="M4.5 18.5h15"/></svg>`,
    check: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round"><path d="M5 12.5 10 17.5 19 7"/></svg>`,
    info:  `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><circle cx="12" cy="8" r=".7" fill="currentColor"/></svg>`,
    alert: `<svg viewBox="0 0 24 24" width="17" height="17" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round"><path d="M12 4 2.8 20h18.4z"/><path d="M12 10v4"/><circle cx="12" cy="17.2" r=".7" fill="currentColor"/></svg>`,
  };

  /* ══════════════ أدوات مساعدة ══════════════ */

  const fmtTime = (sec) => {
    sec = Math.max(0, Math.round(sec || 0));
    const h = Math.floor(sec / 3600);
    const m = Math.floor((sec % 3600) / 60);
    const s = sec % 60;
    const pad = (n) => String(n).padStart(2, "0");
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  };

  const fmtSize = (mb) => {
    if (!mb || !isFinite(mb)) return "—";
    return mb >= 1024
      ? `${(mb / 1024).toFixed(2)} ${T("unitGB")}`
      : `${mb.toFixed(1)} ${T("unitMB")}`;
  };

  const detectPlatform = (url) => PLATFORMS.find((p) => p.re.test(url)) || null;

  const isValidUrl = (value) => {
    try {
      const u = new URL(value.trim());
      return (u.protocol === "http:" || u.protocol === "https:") && u.hostname.includes(".");
    } catch { return false; }
  };

  const hash = (str) => {
    let h = 2166136261;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return Math.abs(h);
  };

  /* ══════════════ التنبيهات ══════════════ */

  function toast(text, kind = "info", ms = 3200) {
    const node = document.createElement("div");
    node.className = `toast ${kind}`;
    const icon = kind === "success" ? ICONS.check : kind === "error" ? ICONS.alert : ICONS.info;
    node.innerHTML = `${icon}<span></span>`;
    node.querySelector("span").textContent = text;
    el.toastWrap.appendChild(node);

    setTimeout(() => {
      node.classList.add("hide");
      node.addEventListener("animationend", () => node.remove(), { once: true });
      setTimeout(() => node.remove(), 500);
    }, ms);
  }

  function showMsg(text, kind = "error") {
    el.msg.className = `msg ${kind}`;
    el.msg.innerHTML = `${kind === "error" ? ICONS.alert : ICONS.check}<span></span>`;
    el.msg.querySelector("span").textContent = text;
    el.msg.hidden = false;
  }
  const hideMsg = () => { el.msg.hidden = true; };
  const setHint = (text) => { el.hint.textContent = text; };


  /* ══════════════ المظهر ══════════════ */

  const themeBtn = $("#themeBtn");
  const savedTheme = (() => { try { return localStorage.getItem("sv-theme"); } catch { return null; } })();
  const prefersDark = window.matchMedia?.("(prefers-color-scheme: dark)").matches;
  const applyTheme = (mode) => {
    document.documentElement.dataset.theme = mode;
    try { localStorage.setItem("sv-theme", mode); } catch { /* ignore */ }
  };
  applyTheme(savedTheme || (prefersDark ? "dark" : "light"));
  themeBtn?.addEventListener("click", () => {
    applyTheme(document.documentElement.dataset.theme === "dark" ? "light" : "dark");
  });

  /* ══════════════ الترجمة ══════════════ */

  const textOriginals = new WeakMap();
  const SKIP = "[data-i18n-html], script, style, noscript";

  /* يترجم عقد النصوص التي لها مقابل في القاموس فقط */
  function translateTree(lang) {
    const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT, {
      acceptNode(node) {
        const text = node.nodeValue;
        if (!text || !text.trim()) return NodeFilter.FILTER_REJECT;
        if (node.parentElement?.closest(SKIP)) return NodeFilter.FILTER_REJECT;
        return NodeFilter.FILTER_ACCEPT;
      },
    });

    const nodes = [];
    while (walker.nextNode()) nodes.push(walker.currentNode);

    for (const node of nodes) {
      const current = node.nodeValue;
      const key = current.trim();

      if (lang === "en") {
        const en = SV.dict[key];
        if (en == null) continue;
        if (!textOriginals.has(node)) textOriginals.set(node, current);
        node.nodeValue = current.replace(key, en);
      } else {
        const original = textOriginals.get(node);
        if (original == null) continue;
        node.nodeValue = original;
        textOriginals.delete(node);
      }
    }
  }

  function applyHtmlBlocks(lang) {
    $$("[data-i18n-html]").forEach((node) => {
      const block = SV.html[node.dataset.i18nHtml];
      if (block) node.innerHTML = block[lang];
    });
  }

  const ARIA = {
    ar: {
      theme: "تبديل المظهر",
      paste: "لصق من الحافظة",
      input: "رابط الفيديو",
      langGroup: "اللغة",
    },
    en: {
      theme: "Toggle theme",
      paste: "Paste from clipboard",
      input: "Video link",
      langGroup: "Language",
    },
  };

  function setLanguage(lang, { persist = true } = {}) {
    state.lang = lang === "en" ? "en" : "ar";
    const isAr = state.lang === "ar";

    document.documentElement.lang = state.lang;
    document.documentElement.dir = isAr ? "rtl" : "ltr";

    $$(".lang-switch button").forEach((btn) => {
      const active = btn.dataset.lang === state.lang;
      btn.classList.toggle("active", active);
      btn.setAttribute("aria-pressed", String(active));
    });

    applyHtmlBlocks(state.lang);
    translateTree(state.lang);
    renderModeBanner();

    // العنوان والوصف يبقى كما كتبه البناء لكل صفحة (لا نُعيد كتابته هنا)
    if (!document.title || document.title === "SaveVid") {
      const meta = SV.meta[state.lang];
      document.title = meta.title;
      $('meta[name="description"]')?.setAttribute("content", meta.description);
    }

    const aria = ARIA[state.lang];
    themeBtn?.setAttribute("aria-label", aria.theme);
    themeBtn?.setAttribute("title", aria.theme);
    el.paste?.setAttribute("aria-label", aria.paste);
    el.url?.setAttribute("aria-label", aria.input);
    $(".lang-switch")?.setAttribute("aria-label", `${aria.langGroup} / Language`);


    // السنة داخل حقوق النشر (تُعاد كتابتها بعد استبدال الكتلة)
    const yearEl = $("#year");
    if (yearEl) yearEl.textContent = new Date().getFullYear();

    // إعادة رسم النتائج باللغة الجديدة
    if (state.data) {
      if (state.data.live) {
        renderResult(state.data);
      } else if (state.url) {
        state.data = demoData(state.url);
        renderResult(state.data);
      }
    }

    // تحديث تلميح الحقل
    el.url?.dispatchEvent(new Event("input"));
    if (el.btn && !el.btn.classList.contains("is-loading")) el.btnLabel.textContent = T("download");

    if (persist) {
      try { localStorage.setItem("sv-lang", state.lang); } catch { /* ignore */ }
    }
  }

  $$(".lang-switch button").forEach((btn) => {
    btn.addEventListener("click", () => {
      if (btn.dataset.lang === state.lang) return;
      setLanguage(btn.dataset.lang);
      toast(state.lang === "ar" ? "تم التبديل إلى العربية" : "Switched to English", "success", 1800);
    });
  });

  /* ══════════════ الهيدر عند التمرير ══════════════ */

  const header = $(".site-header");
  const onScroll = () => header?.classList.toggle("scrolled", window.scrollY > 8);
  onScroll();
  window.addEventListener("scroll", onScroll, { passive: true });

  /* ══════════════ ظهور العناصر ══════════════ */

  const revealTargets = $$(".step, .feature, .acc, .sec-head, .cta-card");
  revealTargets.forEach((n) => n.classList.add("reveal"));

  if ("IntersectionObserver" in window) {
    const io = new IntersectionObserver(
      (entries) => {
        entries.forEach((entry) => {
          if (!entry.isIntersecting) return;
          const delay = Number(entry.target.dataset.delay || 0);
          setTimeout(() => entry.target.classList.add("in"), delay);
          io.unobserve(entry.target);
        });
      },
      { rootMargin: "-40px 0px -60px", threshold: 0.08 }
    );
    revealTargets.forEach((n, i) => {
      n.dataset.delay = String((i % 3) * 70);
      io.observe(n);
    });
  } else {
    revealTargets.forEach((n) => n.classList.add("in"));
  }

  /* ══════════════ تفاعل الإدخال ══════════════ */

  el.url?.addEventListener("input", () => {
    const value = el.url.value.trim();
    el.wrap.classList.remove("invalid");
    hideMsg();

    if (!value) return setHint(T("hintEmpty"));
    if (!isValidUrl(value)) return setHint(T("hintInvalid"));

    const platform = detectPlatform(value);
    setHint(platform ? T("hintDetected", platName(platform)) : T("hintValid"));
  });

  el.url?.addEventListener("keydown", (e) => {
    if (e.key === "Enter") { e.preventDefault(); el.form.requestSubmit(); }
  });

  /* لصق من الحافظة */
  el.paste?.addEventListener('click', async () => {
  try {
    const text = await navigator.clipboard.readText();
    const url = text.trim();

    el.url.value = url;
    el.url.focus();

    if (url.startsWith('http://') || url.startsWith('https://')) {
      el.form?.requestSubmit();
    }
  } catch (error) {
    console.error('Could not read clipboard:', error);
    el.url.focus();
  }
});
// يبدأ تحليل الرابط تلقائياً بعد اللصق داخل الحقل
el.url?.addEventListener('paste', () => {
  setTimeout(() => {
    const url = el.url.value.trim();

    // نتأكد أن ما تم لصقه رابط
    if (url.startsWith('http://') || url.startsWith('https://')) {
      el.form?.requestSubmit();
    }
  }, 100);
});
  /* الروابط التجريبية */
  $$("[data-sample]").forEach((b) => {
    b.addEventListener("click", () => {
      el.url.value = b.dataset.sample;
      el.url.dispatchEvent(new Event("input"));
      el.form.requestSubmit();
    });
  });

  /* أزرار المنصات */
  $$(".plat").forEach((b) => {
    b.addEventListener("click", () => {
      const key = b.dataset.plat;
      const samples = {
        youtube: "https://www.youtube.com/watch?v=dQw4w9WgXcQ",
        instagram: "https://www.instagram.com/reel/CyXp9ZgA1Ab/",
        tiktok: "https://www.tiktok.com/@user/video/7291847362910456123",
        facebook: "https://www.facebook.com/watch/?v=1234567890",
        twitter: "https://x.com/user/status/1700000000000000000",
        pinterest: "https://www.pinterest.com/pin/1234567890/",
        reddit: "https://www.reddit.com/r/videos/comments/abc123/",
      };
      if (!samples[key]) { toast(T("toastPickPlatform"), "info"); return; }
      el.url.value = samples[key];
      el.url.dispatchEvent(new Event("input"));
      $("#top").scrollIntoView({ behavior: "smooth", block: "start" });
      setTimeout(() => el.form.requestSubmit(), 420);
    });
  });

  /* ══════════════ التحليل ══════════════ */

  function setLoading(on) {
    el.btn.classList.toggle("is-loading", on);
    el.btn.disabled = on;
    el.spinner.hidden = !on;
    el.btnLabel.textContent = on ? T("loading") : T("download");
  }

  /* بيانات وضع المعاينة */
  function demoData(url) {
    const platform = detectPlatform(url);
    const key = platform?.key || "generic";
    const h = hash(url);
    const isAr = state.lang === "ar";

    const titles = isAr
      ? {
          youtube: [
            "دليل احترافي: كيف تصنع فيديو احترافياً بهاتفك فقط",
            "أفضل 10 حيل لتحرير الفيديو في 2026",
            "شرح كامل: من الفكرة إلى الرفع على يوتيوب",
          ],
          instagram: [
            "ريلز: ٣ أفكار سريعة لتنسيق المساحات الصغيرة ✨",
            "كواليس جلسة تصوير — 60 ثانية فقط",
            "وصفة سريعة صحية تصلح لفطور الصباح",
          ],
          tiktok: [
            "حيلة ذكية ستغير طريقة تنظيمك للمكتب",
            "تحدي الـ 30 ثانية: النتيجة صدمتني!",
            "خطوات بسيطة لتصوير فيديو بإضاءة طبيعية",
          ],
          facebook: ["بث مباشر: جلسة أسئلة وأجوبة حول التصميم", "مقطع قصير عن رحلة العمل الحر من الصفر"],
          twitter: ["مقطع قصير: أهم لحظة في المؤتمر", "فيديو توضيحي لأحدث ميزة أعلنا عنها"],
          pinterest: ["أفكار ديكور مينيمال للغرفة الصغيرة", "وصفات سريعة: عشاء في 15 دقيقة"],
          reddit: ["تجربتي الكاملة في بناء محطة عمل منزلية", "أفضل إعدادات الكاميرا لهواة التصوير"],
          generic: ["فيديو محمّل من منصة التواصل الاجتماعي", "مقطع فيديو جاهز للتحميل"],
        }
      : {
          youtube: [
            "Pro guide: how to shoot a cinematic video with your phone",
            "Top 10 video editing tricks for 2026",
            "Full walkthrough: from idea to uploading on YouTube",
          ],
          instagram: [
            "Reels: 3 quick ideas for small-space styling ✨",
            "Behind the scenes of a 60-second shoot",
            "A healthy 5-minute breakfast recipe",
          ],
          tiktok: [
            "A clever hack that will change how you organise your desk",
            "The 30-second challenge: the result shocked me!",
            "Simple steps for shooting with natural light",
          ],
          facebook: ["Live: a Q&A session about design", "A short film about going freelance from zero"],
          twitter: ["Short clip: the key moment of the conference", "A quick demo of our newest feature"],
          pinterest: ["Minimal decor ideas for a small room", "Quick recipes: dinner in 15 minutes"],
          reddit: ["My full experience building a home studio", "The best camera settings for beginners"],
          generic: ["A video downloaded from a social platform", "A ready-to-download clip"],
        };

    const authors = isAr
      ? {
          youtube: "قناة التقنية بالعربي", instagram: "@creative.daily", tiktok: "@tips.daily",
          facebook: "صفحة الإبداع", twitter: "@media_ar", pinterest: "Pin Studio",
          reddit: "u/creative_mind", generic: "@user",
        }
      : {
          youtube: "Tech Arabic", instagram: "@creative.daily", tiktok: "@tips.daily",
          facebook: "Creative Page", twitter: "@media_en", pinterest: "Pin Studio",
          reddit: "u/creative_mind", generic: "@user",
        };

    const list = titles[key] || titles.generic;
    const duration = 45 + (h % 630);

    return {
      live: false,
      title: list[h % list.length],
      author: authors[key] || authors.generic,
      duration,
      platform: platform ? platName(platform) : (isAr ? "منصة عامة" : "Generic platform"),
      platformKey: key,
      thumbnail: null,
    };
  }

  async function apiResolve(url) {
    const ctrl = new AbortController();
    /* التحليل الحقيقي قد يستغرق 10–30 ثانية (أطول على الشبكات البطيئة)،
       لذا المهلة كبيرة حتى لا يُلغى الطلب قبل أن يرد yt-dlp. */
    const timer = setTimeout(() => ctrl.abort(), 120000);
    try {
      const res = await fetch(`${API_BASE}/api/resolve?url=${encodeURIComponent(url)}`, {
        signal: ctrl.signal,
        headers: { Accept: "application/json" },
      });
      const json = await res.json().catch(() => null);
      if (!json || json.ok !== true) {
        const reason = json?.error || `HTTP ${res.status}`;
        const hint = json?.hint ? ` — ${json.hint}` : "";
        throw new Error(`${reason}${hint}`);
      }
      return json;
    } finally {
      clearTimeout(timer);
    }
  }

  el.form?.addEventListener("submit", async (e) => {
    e.preventDefault();
    hideMsg();

    const url = el.url.value.trim();
    if (!url) {
      el.wrap.classList.add("invalid");
      el.url.focus();
      showMsg(T("errEmpty"));
      return;
    }
    if (!isValidUrl(url)) {
      el.wrap.classList.add("invalid");
      el.url.focus();
      showMsg(T("errInvalid"));
      return;
    }

    setLoading(true);
    el.result.hidden = true;
    state.url = url;

    let data;
    try {
      const json = await apiResolve(url);
      data = {
        live: true,
        title: json.title || "—",
        author: json.author || "—",
        duration: Number(json.duration) || 0,
        platform: json.platform || platName(detectPlatform(url)) || "—",
        platformKey: detectPlatform(url)?.key || "generic",
        thumbnail: json.thumbnail || null,
        formats: Array.isArray(json.formats) ? json.formats : null,
      };
    } catch (err) {
      setLoading(false);
      probeEngine();
      const offline = /fetch|network|abort|load failed/i.test(err.message || "");
      showMsg(`${T(offline ? "errServer" : "errResolve")} ${err.message || ""}`.trim());
      return;
    }

    state.live = true;
    state.data = data;
    state.needsBackend = false;
    state.type = "video";
    if (engineState !== "ok") probeEngine();

    renderResult(data);
    setLoading(false);

    el.result.hidden = false;
    el.result.scrollIntoView({ behavior: "smooth", block: "center" });
  });

  /* ══════════════ عرض النتيجة ══════════════ */

  function renderResult(data) {
    el.title.textContent = data.title;
    el.author.textContent = data.author;
    el.dStat.textContent = fmtTime(data.duration);
    el.time.textContent = fmtTime(data.duration);
    el.pStat.textContent = data.platform;
    el.badge.textContent = data.platform;

    el.resultSrc.textContent = data.live ? T("srcLive") : T("srcDemo");
    el.resultSrc.classList.toggle("demo", !data.live);

    const thumb = $("#thumb");
thumb.querySelector("img")?.remove();
thumb.querySelector(".thumb-grad")?.style.removeProperty("visibility");
if (data.thumbnail) {
  const img = document.createElement("img");
  img.src = data.thumbnail;
  img.alt = "";
  img.loading = "lazy";
  img.style.cssText = "position:absolute;inset:0;width:100%;height:100%;object-fit:cover;z-index:1;";
  img.addEventListener("error", () => {
    img.remove();
    thumb.querySelector(".thumb-grad")?.style.removeProperty("visibility");
  });
  /* نُبقي الصورة فوق طبقة التدرج (والشارات فوقها) بدل إدخالها تحتها */
  thumb.insertBefore(img, thumb.querySelector(".thumb-grad")?.nextSibling || null);
  thumb.querySelector(".thumb-grad")?.style.setProperty("visibility", "hidden");
}

    const total = estimateSize(data, "720");
    el.sStat.textContent = total ? fmtSize(total) : "—";

    renderQualities();
  }

  function sizeFor(data, kbps) {
    if (!data.duration) return 0;
    return (kbps * 1000 * data.duration) / 8 / 1024 / 1024;
  }

  function formatsFromApi(type) {
    const list = state.data?.formats;
    if (!list) return null;
    const filtered = list.filter((f) => (type === "audio" ? f.audio : !f.audio));
    return filtered.length ? filtered : null;
  }

  function estimateSize(data, id) {
    const item = VIDEO_LADDER.find((v) => v.id === id);
    return item ? sizeFor(data, item.kbps) : 0;
  }

  function renderQualities() {
    el.grid.innerHTML = "";
    const type = state.type;
    const apiFormats = state.live ? formatsFromApi(type) : null;

    if (apiFormats) {
      apiFormats.forEach((f) => {
        const sizeMb = f.filesize ? f.filesize / 1024 / 1024 : 0;
        el.grid.appendChild(
          qualityTile({
            id: f.id,
            label: f.label || (f.height ? `${f.height}p` : "—"),
            sub: [f.ext ? f.ext.toUpperCase() : "", sizeMb ? fmtSize(sizeMb) : ""].filter(Boolean).join(" · "),
            audio: !!f.audio,
            url: f.url,
            sizeMb,
          })
        );
      });
      el.note.hidden = true;
      return;
    }

    const ladder = type === "audio" ? AUDIO_LADDER : VIDEO_LADDER;
    ladder.forEach((item) => {
      const mb = sizeFor(state.data, item.kbps);
      const subText = type === "audio"
        ? `${item.sub}${mb ? " · " + fmtSize(mb) : ""}`
        : `MP4${mb ? " · " + fmtSize(mb) : ""}`;

      el.grid.appendChild(
        qualityTile({
          /* معرّف نظيف يفهمه الخادم: v720 للفيديو، mp3 للصوت */
          id: type === "audio" ? "mp3" : `v${item.id}`,
          label: item.label,
          sub: subText,
          audio: type === "audio",
          tag: item.tag ? T(item.tag) : "",
          sizeMb: mb,
          url: null,
        })
      );
    });

    el.note.hidden = false;
    el.noteText.textContent = state.live ? T("noteLive") : T("noteDemo");
  }

  function qualityTile({ id, label, sub, audio, tag, url, sizeMb }) {
    const b = document.createElement("button");
    b.type = "button";
    b.className = "q";
    b.dataset.id = id;
    b.dataset.url = url || "";
    b.dataset.size = sizeMb || 0;
    b.innerHTML = `
      <span class="q-ic">${audio ? ICONS.audio : ICONS.video}</span>
      <span class="q-info">
        <span class="q-name"><span class="q-label"></span></span>
        <span class="q-sub"></span>
      </span>
      <span class="q-dl">${ICONS.dl}<span></span></span>
      <span class="q-progress"><i></i></span>
    `;

    b.querySelector(".q-label").textContent = label;
    if (tag) {
      const t = document.createElement("span");
      t.className = "q-tag";
      t.textContent = tag;
      b.querySelector(".q-label").after(t);
    }
    b.querySelector(".q-sub").textContent = sub;
    b.querySelector(".q-dl span").textContent = T("download");

    b.addEventListener("click", () => startDownload(b, { label, url, sizeMb }));
    return b;
  }

  /* التحميل الحقيقي: مهمة على الخادم مع نسبة تقدّم */
  async function startDownload(tile, info) {
    const bar = tile.querySelector(".q-progress i");
    const dl = tile.querySelector(".q-dl");
    const sub = tile.querySelector(".q-sub");

    if (tile.classList.contains("downloading")) return;

    const originalSub = sub.textContent;
    const originalDl = dl.innerHTML;

    const reset = () => {
      tile.classList.remove("downloading");
      bar.style.width = "0";
      sub.textContent = originalSub;
      dl.innerHTML = originalDl;
    };

    /* بلا خادم/محرك: محاكاة فقط */
    if (!state.live || !state.url) {
      tile.classList.add("downloading");
      let progress = 0;
      const tick = setInterval(() => {
        progress = Math.min(100, progress + Math.random() * 13 + 5);
        bar.style.width = `${progress}%`;
        if (progress >= 100) {
          clearInterval(tick);
          tile.classList.remove("downloading");
          tile.classList.add("done");
          dl.innerHTML = `${ICONS.check}<span></span>`;
          dl.querySelector("span").textContent = T("done");
          toast(T("toastDemoDone"), "success", 4600);
        }
      }, 180);
      return;
    }

    tile.classList.add("downloading");
    dl.innerHTML = `${ICONS.dl}<span></span>`;
    dl.querySelector("span").textContent = T("preparing");

    let jobId = null;
    try {
      const res = await fetch(
        `${API_BASE}/api/job?url=${encodeURIComponent(state.url)}&format=${encodeURIComponent(tile.dataset.id)}`,
        { method: "POST" }
      );
      const json = await res.json();
      if (!json.ok) throw new Error(json.error || "");
      jobId = json.job.id;
    } catch (e) {
      reset();
      toast(`${T("toastFail")} ${e.message}`.trim(), "error", 5200);
      return;
    }

    const timer = setInterval(async () => {
      try {
        const res = await fetch(`${API_BASE}/api/job?id=${jobId}`);
        const { job } = await res.json();
        if (!job) throw new Error("gone");

        bar.style.width = `${job.progress}%`;
        dl.querySelector("span").textContent =
          `${job.phase === "processing" ? T("processing") : T("preparing")} ${job.progress}%`;

        if (job.status === "ready") {
          clearInterval(timer);
          sub.textContent = fmtSize(job.size / 1048576);
          dl.innerHTML = `${ICONS.check}<span></span>`;
          dl.querySelector("span").textContent = T("done");
          tile.classList.remove("downloading");
          tile.classList.add("done");
          window.location.href = `${API_BASE}/api/file?id=${jobId}`;
          toast(T("toastSaved"), "success", 5000);
        } else if (job.status === "error") {
          clearInterval(timer);
          reset();
          toast(job.error || T("toastFail"), "error", 6000);
        }
      } catch {
        clearInterval(timer);
        reset();
      }
    }, 800);
  }

  /* ══════════════ تبديل نوع الملف ══════════════ */

  $$(".seg-btn").forEach((b) => {
    b.addEventListener("click", () => {
      $$(".seg-btn").forEach((x) => {
        x.classList.remove("active");
        x.setAttribute("aria-selected", "false");
      });
      b.classList.add("active");
      b.setAttribute("aria-selected", "true");
      state.type = b.dataset.type;
      renderQualities();
    });
  });

  /* ══════════════ الأسئلة الشائعة ══════════════ */

  $$(".acc").forEach((item) => {
    item.addEventListener("toggle", () => {
      if (!item.open) return;
      $$(".acc").forEach((other) => { if (other !== item) other.open = false; });
    });
  });

  /* ══════════════ السنة ══════════════ */

  const yearEl = $("#year");
  if (yearEl) yearEl.textContent = new Date().getFullYear();

  /* ══════════════ الإعداد الأولي ══════════════ */

  const params = new URLSearchParams(location.search);

  if (params.get("theme") === "dark" || params.get("theme") === "light") {
    applyTheme(params.get("theme"));
  }

  // نتبع لغة الصفحة نفسها (صفحات /en/ إنجليزية)
  let initialLang = document.documentElement.lang === "en" ? "en" : "ar";
  try {
    const stored = localStorage.getItem("sv-lang");
    if (stored === "en" || stored === "ar") initialLang = stored;
  } catch { /* ignore */ }
  const paramLang = params.get("lang");
  if (paramLang === "en" || paramLang === "ar") initialLang = paramLang;

  setLanguage(initialLang, { persist: false });
  probeEngine();

  /* الصفحة الرئيسية تقرأ ?url= وتضعه في الصندوق وتبدأ التحليل */


  const incoming = params.get("url");


  if (incoming && el.url && el.form) {


    el.url.value = incoming;


    el.url.dispatchEvent(new Event("input"));


    window.setTimeout(() => { if (isValidUrl(incoming)) el.form.requestSubmit(); }, 380);


  }



  /* معاينة سريعة: ?demo=1 */
  if (params.has("demo")) {
    const value = params.get("demo");
    const sample = !value || value === "1" ? "https://www.instagram.com/reel/CyXp9ZgA1Ab/" : value;
    window.setTimeout(() => {
      el.url.value = sample;
      el.url.dispatchEvent(new Event("input"));
      el.form.requestSubmit();
    }, 400);
  }

})();
