/* ══════════════════════════════════════════════════════════
   SaveVid — server.mjs
   Node 22 + yt-dlp + FFmpeg
   Static files + /api/resolve + /api/download + /api/job + /api/thumb
   ══════════════════════════════════════════════════════════ */

import http from "node:http";
import { readFile, stat, readdir, unlink, mkdir } from "node:fs/promises";
import {
  createReadStream,
  existsSync,
  readdirSync,
  mkdirSync,
  writeFileSync,
  unlinkSync,
  readFileSync,
} from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ─── إعدادات Railway / yt-dlp ─── */

const BGUTIL_BASE_URL = (process.env.BGUTIL_BASE_URL || "").trim();
const YTDLP_PROXY = (process.env.YTDLP_PROXY || "").trim();

const BOT_USER_MESSAGE =
  "تعذّر تحميل هذا الفيديو من يوتيوب حالياً. جرّب مرة أخرى بعد قليل.";

const BOT_MARKERS = [
  "sign in to confirm you're not a bot",
  "sign in to confirm you’re not a bot",
  "confirm you're not a bot",
  "confirm you’re not a bot",
  "this helps protect our community",
  "http error 403",
  "http error 429",
  "too many requests",
];

function isBotError(text) {
  const lower = String(text || "").toLowerCase();
  return BOT_MARKERS.some((m) => lower.includes(m));
}

/* ─── مجلد مؤقت قابل للكتابة ─── */

const APP_TMP = path.join(__dirname, ".tmp");

function isWritableDir(dir) {
  try {
    mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, `.probe-${process.pid}-${Date.now()}`);
    writeFileSync(probe, "ok");
    unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

function chooseWorkTmp() {
  const candidates = [];

  if (process.env.SAVEVID_TMP) {
    candidates.push(path.resolve(process.env.SAVEVID_TMP));
  }

  try {
    const sys = os.tmpdir();
    if (sys) candidates.push(path.join(sys, "savevid-tmp"));
  } catch {}

  if (process.env.LOCALAPPDATA) {
    candidates.push(path.join(process.env.LOCALAPPDATA, "SaveVid", "tmp"));
  }

  candidates.push(APP_TMP);

  for (const dir of candidates) {
    if (isWritableDir(dir)) return dir;
  }

  return null;
}

const CHOSEN_TMP = chooseWorkTmp();
const WORK_DIR = CHOSEN_TMP || APP_TMP;
const WORK_DIR_OK = CHOSEN_TMP !== null;

process.env.TEMP = WORK_DIR;
process.env.TMP = WORK_DIR;
process.env.TMPDIR = WORK_DIR;

const PORT = Number(process.env.PORT || 4180);
const HOST = process.env.HOST || "0.0.0.0";

/* ─── MIME ─── */

const MIME = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".webp": "image/webp",
  ".ico": "image/x-icon",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

/* ─── حالة المحرّك ─── */

let ytdlpBin = null;
let ytdlpVersion = null;
let ytdlpChecked = false;
let ytdlpCheckedAt = 0;
let ytdlpError = null;

let ffmpegOk = false;
let ffmpegPath = null;

/* ─── FFmpeg ─── */

function findLocalFfmpeg() {
  const direct = path.join(__dirname, "tools", "ffmpeg.exe");
  if (existsSync(direct)) return direct;

  const roots = [
    path.join(__dirname, "tools", "ffmpeg"),
    path.join(__dirname, "..", "tools", "ffmpeg-bin"),
  ];

  for (const root of roots) {
    if (!existsSync(root)) continue;

    const queue = [root];
    let guard = 0;

    while (queue.length && guard++ < 300) {
      const dir = queue.shift();
      const exe = path.join(dir, "bin", "ffmpeg.exe");

      if (existsSync(exe)) return exe;

      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) queue.push(path.join(dir, entry.name));
        }
      } catch {}
    }
  }

  return null;
}

function childEnv() {
  const env = {
    ...process.env,
    TEMP: WORK_DIR,
    TMP: WORK_DIR,
    TMPDIR: WORK_DIR,
  };

  const extra = [];

  if (ffmpegPath) extra.push(path.dirname(ffmpegPath));

  try {
    extra.push(path.dirname(process.execPath));
  } catch {}

  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  env[key] = [...new Set([...extra, env[key] || ""])]
    .filter(Boolean)
    .join(path.delimiter);

  return env;
}

/* ─── الكوكيز ─── */

const COOKIE_ENV_B64 = process.env.YOUTUBE_COOKIES_B64 || "";
const COOKIE_ENV_RAW = process.env.YOUTUBE_COOKIES || "";
const COOKIE_ENV_VALUE = COOKIE_ENV_B64 || COOKIE_ENV_RAW;

let cookieConfigError = null;
let cookieSource = "none";
let COOKIES_FILE = path.join(__dirname, "cookies.txt");

if (COOKIE_ENV_VALUE) {
  try {
    const decoded = COOKIE_ENV_B64
      ? Buffer.from(COOKIE_ENV_B64.replace(/\s/g, ""), "base64").toString("utf8")
      : COOKIE_ENV_RAW.replace(/\\r?\\n/g, "\n");

    const normalized =
      decoded.replace(/^\uFEFF/, "").replace(/\r\n/g, "\n").trim() + "\n";

    const hasNetscapeRows = normalized.split("\n").some((line) => {
      return line && !line.startsWith("#") && line.split("\t").length >= 7;
    });

    if (!hasNetscapeRows) {
      throw new Error("ملف الكوكيز فارغ أو ليس بتنسيق Netscape cookies.txt");
    }

    COOKIES_FILE = path.join(WORK_DIR, "savevid-cookies.txt");
    writeFileSync(COOKIES_FILE, normalized, {
      encoding: "utf8",
      mode: 0o600,
    });

    cookieSource = COOKIE_ENV_B64 ? "YOUTUBE_COOKIES_B64" : "YOUTUBE_COOKIES";
  } catch (error) {
    cookieConfigError = error.message;
  }
} else if (existsSync(COOKIES_FILE)) {
  cookieSource = "file";
}

/* ─── وسائط yt-dlp المشتركة ─── */

function engineArgs() {
  const args = [];

  if (ffmpegPath) {
    args.push("--ffmpeg-location", path.dirname(ffmpegPath));
  }

  if (!cookieConfigError && existsSync(COOKIES_FILE)) {
    args.push("--cookies", COOKIES_FILE);
  }

  return args;
}

function youtubeModeArgs(mode = "balanced") {
  const args = [];

  const clients = "web_safari,mweb,ios";

  if (mode === "basic") {
    args.push("--extractor-args", `youtube:player-client=${clients}`);
    return args;
  }

  if (mode === "pot") {
    args.push("--extractor-args", `youtube:player-client=${clients}`);

    if (BGUTIL_BASE_URL) {
      args.push(
        "--extractor-args",
        `youtubepot-bgutilhttp:base_url=${BGUTIL_BASE_URL}`
      );
    }

    return args;
  }

  if (mode === "proxy") {
    args.push("--extractor-args", `youtube:player-client=${clients}`);

    if (BGUTIL_BASE_URL) {
      args.push(
        "--extractor-args",
        `youtubepot-bgutilhttp:base_url=${BGUTIL_BASE_URL}`
      );
    }

    if (YTDLP_PROXY) {
      args.push("--proxy", YTDLP_PROXY);
    }

    return args;
  }

  args.push("--extractor-args", `youtube:player-client=${clients}`);

  if (BGUTIL_BASE_URL) {
    args.push(
      "--extractor-args",
      `youtubepot-bgutilhttp:base_url=${BGUTIL_BASE_URL}`
    );
  }

  if (YTDLP_PROXY) {
    args.push("--proxy", YTDLP_PROXY);
  }

  return args;
}

function shouldUseYoutubeFallback(args = []) {
  const joined = args.join(" ");

  if (joined.includes("--version")) return false;

  return /youtube\.com|youtu\.be|\/shorts\//i.test(joined);
}

function classifyYtdlpError(text) {
  const lower = String(text || "").toLowerCase();

  if (
    lower.includes("private video") ||
    lower.includes("video unavailable") ||
    lower.includes("members-only") ||
    lower.includes("premieres in") ||
    lower.includes("has been removed") ||
    lower.includes("not available in your country") ||
    lower.includes("age-restricted")
  ) {
    return "permanent";
  }

  if (isBotError(lower) || lower.includes("__bot_check__")) {
    return "blocked";
  }

  return "transient";
}

/* ─── طرق تشغيل yt-dlp ─── */

const CANDIDATES = [
  { cmd: path.join(__dirname, "tools", "yt-dlp.exe"), pre: [] },
  { cmd: "yt-dlp", pre: [] },
  { cmd: "yt-dlp.exe", pre: [] },
  { cmd: "py", pre: ["-m", "yt_dlp"] },
  { cmd: "python", pre: ["-m", "yt_dlp"] },
  { cmd: "python3", pre: ["-m", "yt_dlp"] },
];

function runYtdlpOnce(args, { timeout = 90000, bin = null, mode = "balanced" } = {}) {
  const target = bin || ytdlpBin || { cmd: "yt-dlp", pre: [] };

  return new Promise((resolve, reject) => {
    const extraArgs = shouldUseYoutubeFallback(args) ? youtubeModeArgs(mode) : [];

    const child = spawn(
      target.cmd,
      [...target.pre, ...engineArgs(), ...extraArgs, ...args],
      {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
        env: childEnv(),
      }
    );

    let out = "";
    let err = "";

    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("انتهت مهلة التحليل"));
    }, timeout);

    child.stdout.on("data", (d) => {
      out += d.toString();
    });

    child.stderr.on("data", (d) => {
      err += d.toString();
    });

    child.on("error", (e) => {
      clearTimeout(timer);
      reject(e);
    });

    child.on("close", (code) => {
      clearTimeout(timer);

      if (code === 0) {
        resolve(out);
        return;
      }

      const fullError = `${err}\n${out}`.trim();
      const lastLine =
        err.trim().split("\n").filter(Boolean).pop() ||
        `yt-dlp خرج بالرمز ${code}`;

      if (isBotError(fullError)) {
        reject(new Error("__BOT_CHECK__"));
        return;
      }

      reject(new Error(lastLine));
    });
  });
}

async function runYtdlp(args, { timeout = 90000, bin = null } = {}) {
  if (!shouldUseYoutubeFallback(args)) {
    return runYtdlpOnce(args, { timeout, bin, mode: "balanced" });
  }

  const modes = ["basic", "pot", "proxy", "balanced"];
  let lastError = null;

  for (const mode of modes) {
    if (mode === "pot" && !BGUTIL_BASE_URL) continue;
    if (mode === "proxy" && !YTDLP_PROXY) continue;

    for (let attempt = 1; attempt <= 2; attempt++) {
      try {
        const result = await runYtdlpOnce(args, { timeout, bin, mode });
        console.log(`✔ YouTube resolved via mode=${mode} attempt=${attempt}`);
        return result;
      } catch (error) {
        lastError = error;
        const kind = classifyYtdlpError(error.message);

        console.warn(
          `⚠ YouTube yt-dlp failed mode=${mode} attempt=${attempt} kind=${kind}: ${String(
            error.message
          ).slice(0, 220)}`
        );

        if (kind === "permanent") {
          throw error;
        }

        if (kind === "blocked") {
          break;
        }

        await new Promise((r) => setTimeout(r, 1200 * attempt));
      }
    }
  }

  if (lastError && classifyYtdlpError(lastError.message) === "blocked") {
    throw new Error("__BOT_CHECK__");
  }

  throw lastError || new Error("تعذّر تحليل الرابط");
}

/* ─── اكتشاف FFmpeg و yt-dlp ─── */

async function detectFfmpeg() {
  const local = findLocalFfmpeg();

  if (local) {
    ffmpegPath = local;
    ffmpegOk = true;
    console.log(`✔ FFmpeg محلي: ${local}`);
    return true;
  }

  try {
    return await new Promise((resolve) => {
      const child = spawn("ffmpeg", ["-version"], {
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });

      const done = (v) => {
        ffmpegOk = v;
        resolve(v);
      };

      child.on("error", () => done(false));

      child.stdout.once("data", () => {
        child.kill("SIGKILL");
        done(true);
      });

      child.on("close", (c) => done(c === 0));
    });
  } catch {
    ffmpegOk = false;
    return false;
  }
}

async function detectYtdlp(force = false) {
  if (ytdlpBin && !force) return ytdlpBin;

  if (!force && ytdlpChecked && Date.now() - ytdlpCheckedAt < 15000) {
    return null;
  }

  ytdlpChecked = true;
  ytdlpCheckedAt = Date.now();
  ytdlpError = null;

  for (const candidate of CANDIDATES) {
    try {
      const v = await runYtdlp(["--version"], {
        timeout: 30000,
        bin: candidate,
      });

      ytdlpBin = candidate;
      ytdlpVersion = v.trim();

      console.log(
        `✔ yt-dlp متوفر (${ytdlpVersion}) عبر: ${candidate.cmd} ${candidate.pre.join(" ")}`
      );

      return candidate;
    } catch (e) {
      if (!ytdlpError && !/ENOENT|not found/i.test(e.message || "")) {
        ytdlpError = e.message;
      }
    }
  }

  ytdlpBin = null;
  return null;
}

/* ─── أدوات عامة ─── */

function json(res, code, body) {
  const data = JSON.stringify(body);

  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data),
  });

  res.end(data);
}

const SITE_URL = (process.env.SITE_URL || "https://savevid.app").replace(/\/+$/, "");

const CANONICAL_HOST = (() => {
  try {
    return new URL(SITE_URL).host;
  } catch {
    return "savevid.app";
  }
})();

function canonicalRedirect(req, res, url) {
  const host = (req.headers.host || "").toLowerCase().split(":")[0];
  const { pathname, search } = url;

  const enforce = process.env.NODE_ENV === "production" || Boolean(process.env.SITE_URL);

  if (enforce && host && host !== CANONICAL_HOST) {
    res.writeHead(301, {
      Location: `${SITE_URL}${pathname}${search}`,
    });
    res.end();
    return true;
  }

  if (/\/index\.html$/i.test(pathname)) {
    const clean = pathname.slice(0, -"index.html".length);

    res.writeHead(301, {
      Location: `${clean}${search}`,
    });
    res.end();
    return true;
  }

  const last = pathname.split("/").pop();

  if (
    !pathname.endsWith("/") &&
    !pathname.startsWith("/api") &&
    last &&
    !last.includes(".")
  ) {
    const candidate = path.join(
      __dirname,
      pathname.replace(/^\/+/, ""),
      "index.html"
    );

    if (candidate.startsWith(__dirname) && existsSync(candidate)) {
      res.writeHead(301, {
        Location: `${pathname}/${search}`,
      });
      res.end();
      return true;
    }
  }

  return false;
}

/* ─── الملفات الثابتة ─── */

async function serveStatic(req, res, pathname) {
  let rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");

  if (rel.endsWith("/")) rel += "index.html";

  const file = path.join(__dirname, rel);

  if (!file.startsWith(__dirname)) {
    return json(res, 403, {
      ok: false,
      error: "ممنوع",
    });
  }

  try {
    const info = await stat(file);

    if (!info.isFile()) {
      throw new Error("ليس ملفاً");
    }

    const type = MIME[path.extname(file).toLowerCase()] || "application/octet-stream";
    const body = await readFile(file);

    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": body.length,
      "Cache-Control": "no-cache",
    });

    res.end(body);
  } catch {
    await serve404(res, pathname);
  }
}

async function serve404(res, pathname) {
  const rel = pathname.startsWith("/en/") ? "en/404.html" : "404.html";
  const file = path.join(__dirname, rel);

  try {
    const body = await readFile(file);

    res.writeHead(404, {
      "Content-Type": "text/html; charset=utf-8",
      "Content-Length": body.length,
      "Cache-Control": "no-store",
    });

    res.end(body);
  } catch {
    res.writeHead(404, {
      "Content-Type": "text/plain; charset=utf-8",
    });

    res.end("404 — الصفحة غير موجودة");
  }
}

/* ─── /api/thumb : جلب صورة الفيديو عبر الخادم ─── */

const THUMB_HOSTS = [
  "ytimg.com",
  "ggpht.com",
  "googleusercontent.com",
  "cdninstagram.com",
  "fbcdn.net",
  "tiktokcdn.com",
  "tiktokcdn-us.com",
  "tiktokcdn-eu.com",
  "ibyteimg.com",
  "byteimg.com",
  "twimg.com",
  "pinimg.com",
  "redd.it",
  "redditmedia.com",
  "redditstatic.com",
  "vimeocdn.com",
  "dmcdn.net",
  "licdn.com",
  "sc-cdn.net",
  "snapchat.com",
];

const MAX_THUMB_BYTES = 5 * 1024 * 1024;

function isThumbHostAllowed(hostname) {
  const host = String(hostname || "").toLowerCase();
  return THUMB_HOSTS.some((h) => host === h || host.endsWith("." + h));
}

async function handleThumb(req, res, url) {
  let target;

  try {
    target = new URL(url.searchParams.get("u") || "");
  } catch {
    return json(res, 400, {
      ok: false,
      error: "رابط صورة غير صالح",
    });
  }

  if (!/^https?:$/.test(target.protocol) || !isThumbHostAllowed(target.hostname)) {
    return json(res, 403, {
      ok: false,
      error: "مصدر صورة غير مسموح",
    });
  }

  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), 10000);

  try {
    const r = await fetch(target, {
      signal: ctrl.signal,
      redirect: "follow",
      headers: {
        "User-Agent":
          "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131 Safari/537.36",
        Accept: "image/avif,image/webp,image/*,*/*;q=0.8",
      },
    });

    const finalHost = new URL(r.url).hostname;
    const type = r.headers.get("content-type") || "";

    if (!r.ok || !type.startsWith("image/") || !isThumbHostAllowed(finalHost)) {
      throw new Error("bad image");
    }

    const buf = Buffer.from(await r.arrayBuffer());

    if (buf.length > MAX_THUMB_BYTES) {
      throw new Error("too large");
    }

    res.writeHead(200, {
      "Content-Type": type,
      "Content-Length": buf.length,
      "Cache-Control": "public, max-age=86400",
    });

    res.end(buf);
  } catch {
    if (!res.headersSent) {
      res.writeHead(404);
      res.end();
    }
  } finally {
    clearTimeout(timer);
  }
}

/* ─── الجودات ─── */

const STD_HEIGHTS = [144, 240, 360, 480, 720, 1080, 1440, 2160, 4320];

const QUALITY_LABELS = {
  144: "144p",
  240: "240p",
  360: "360p",
  480: "480p",
  720: "720p HD",
  1080: "1080p Full HD",
  1440: "2K",
  2160: "4K",
  4320: "8K",
};

function standardHeight(height) {
  let best = STD_HEIGHTS[0];
  let bestDiff = Infinity;

  for (const std of STD_HEIGHTS) {
    const diff = Math.abs(std - height);

    if (diff < bestDiff || (diff === bestDiff && std < best)) {
      bestDiff = diff;
      best = std;
    }
  }

  return best;
}

function qualityLabel(height) {
  return QUALITY_LABELS[height] || `${height}p`;
}

function estimateBytes(format, duration) {
  const tbr = Number(format.tbr || format.vbr || 0);

  if (!tbr || !duration) return 0;

  return Math.round((tbr * 1000 * duration) / 8);
}

/* ─── قراءة الصيغة المطلوبة ─── */

const VALID_HEIGHTS = new Set([144, 240, 360, 480, 720, 1080, 1440, 2160, 4320]);

function parseFormat(raw) {
  const value = String(raw || "").trim().toLowerCase();
  const isAudio = /audio|mp3|m4a|m4b|opus|aac/.test(value);
  const numbers = (value.match(/\d+/g) || []).map(Number);

  let height = numbers.find((n) => VALID_HEIGHTS.has(n)) || null;

  if (height === null) {
    const plausible = numbers.find((n) => n >= 144 && n <= 4320);
    if (plausible) height = standardHeight(plausible);
  }

  for (const n of numbers) {
    if (VALID_HEIGHTS.has(n)) height = n;
  }

  const bitrate = numbers.find((n) => n === 128 || n === 192 || n === 320) || null;

  return {
    isAudio,
    height,
    bitrate,
  };
}

function buildSelector({ isAudio, height }) {
  if (isAudio) return "bestaudio/best";

  const h = height ? `[height<=${height}]` : "";

  const preferAvc = height == null || height <= 1080;

  const chain = preferAvc
    ? [
        `bv*${h}[vcodec^=avc1]+ba[ext=m4a]`,
        `bv*${h}[vcodec^=avc1]+ba`,
        `b${h}[vcodec^=avc1]`,
        `bv*${h}[ext=mp4]+ba[ext=m4a]`,
        `b${h}[ext=mp4]`,
        `bv*${h}+ba`,
        `b${h}`,
        "bv*+ba/b",
      ]
    : [
        `bv*${h}[ext=mp4]+ba[ext=m4a]`,
        `b${h}[ext=mp4]`,
        `bv*${h}+ba`,
        `b${h}`,
        "bv*+ba/b",
      ];

  return chain.join("/");
}

/* ─── الحدود والحظر ─── */

const MAX_DURATION_SEC = 3 * 60 * 60;
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;
const MAX_DURATION_LABEL = "3 ساعات";
const MAX_SIZE_LABEL = "2 غيغابايت";

const BLOCKLIST_FILE = path.join(__dirname, "blocklist.txt");
let blockedIds = new Set();

function loadBlocklist() {
  try {
    if (!existsSync(BLOCKLIST_FILE)) {
      blockedIds = new Set();
      return;
    }

    const raw = readFileSync(BLOCKLIST_FILE, "utf8");

    blockedIds = new Set(
      raw
        .split(/\r?\n/)
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith("#"))
        .map((l) => l.toLowerCase())
    );
  } catch {
    blockedIds = new Set();
  }
}

loadBlocklist();

function isBlocked(info) {
  if (!blockedIds.size || !info) return false;

  const extractor = String(info.extractor_key || info.extractor || "").toLowerCase();
  const id = String(info.id || "").toLowerCase();

  if (!extractor || !id) return false;

  return blockedIds.has(`${extractor}:${id}`) || blockedIds.has(id);
}

const BLOCKED_MESSAGE =
  "هذا المحتوى محظور من الأداة بعد بلاغ حقوق نشر DMCA. راجع صفحة حقوق النشر.";

function checkLimits(info) {
  const duration = Number(info?.duration || 0);

  if (duration && duration > MAX_DURATION_SEC) {
    return {
      code: "too-long",
      error: `مدة الفيديو تتجاوز الحد الأقصى (${MAX_DURATION_LABEL}).`,
    };
  }

  const size = Number(info?.filesize || info?.filesize_approx || 0);

  if (size && size > MAX_FILE_BYTES) {
    return {
      code: "too-large",
      error: `حجم الملف يتجاوز الحد الأقصى (${MAX_SIZE_LABEL}).`,
    };
  }

  return null;
}

/* ─── /api/resolve ─── */

async function handleResolve(req, res, url) {
  const target = url.searchParams.get("url");

  if (!target) {
    return json(res, 400, {
      ok: false,
      error: "لم يُرسل رابط",
    });
  }

  await detectYtdlp();

  if (!ffmpegOk) {
    await detectFfmpeg();
  }

  if (!ytdlpBin) {
    return json(res, 503, {
      ok: false,
      error: "yt-dlp غير جاهز على هذا الخادم",
      hint:
        ytdlpError ||
        "تأكد من تثبيت yt-dlp داخل Dockerfile أو بجوار server.mjs.",
      temp: WORK_DIR,
    });
  }

  try {
    const raw = await runYtdlp([
      "-J",
      "--no-playlist",
      "--no-warnings",
      "--skip-download",
      target,
    ]);

    const info = JSON.parse(raw);

    if (isBlocked(info)) {
      return json(res, 451, {
        ok: false,
        code: "blocked",
        error: BLOCKED_MESSAGE,
      });
    }

    const over = checkLimits(info);

    if (over) {
      return json(res, 413, {
        ok: false,
        code: over.code,
        error: over.error,
      });
    }

    const formats = [];

    const isAudioOnly = (f) => {
      return (
        (f.vcodec === "none" && f.acodec && f.acodec !== "none") ||
        (f.audio_ext &&
          f.audio_ext !== "none" &&
          (!f.video_ext || f.video_ext === "none"))
      );
    };

    const inferHeight = (f) => {
      if (f.height) return f.height;

      const fromRes = /^(\d+)x(\d+)$/.exec(f.resolution || "");
      if (fromRes) return Number(fromRes[2]);

      if (typeof f.format_note === "string") {
        const m = /(\d{3,4})p/.exec(f.format_note);
        if (m) return Number(m[1]);
      }

      const id = String(f.format_id || "").toLowerCase();

      if (id === "hd" || /hd/.test(id)) return 720;
      if (id === "sd" || /sd/.test(id)) return 480;

      return null;
    };

    let video = (info.formats || [])
      .filter((f) => {
        if (isAudioOnly(f)) return false;
        if (f.vcodec === "none") return false;
        return true;
      })
      .map((f) => ({
        ...f,
        height: inferHeight(f),
      }));

    const unknownVideo = video.filter((f) => !f.height);
    const knownVideo = video.filter((f) => f.height);

    const buckets = new Map();

    for (const f of knownVideo) {
      const std = standardHeight(f.height);

      if (!buckets.has(std)) {
        buckets.set(std, []);
      }

      buckets.get(std).push(f);
    }

    for (const [height, group] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
      const withAudio = group.find((f) => f.acodec && f.acodec !== "none");
      const best = withAudio || group.find((f) => f.ext === "mp4") || group[group.length - 1];

      if (!withAudio && !ffmpegOk) continue;

      formats.push({
        id: `v${height}`,
        label: qualityLabel(height),
        ext: best.ext || "mp4",
        height,
        filesize:
          best.filesize ||
          best.filesize_approx ||
          estimateBytes(best, info.duration),
        audio: false,
        needsMerge: !withAudio,
        url: `/api/download?url=${encodeURIComponent(target)}&format=v${height}`,
      });
    }

    if (!formats.length && unknownVideo.length) {
      const best = unknownVideo
        .slice()
        .sort((a, b) => {
          return (
            (b.filesize || b.filesize_approx || 0) -
            (a.filesize || a.filesize_approx || 0)
          );
        })[0];

      formats.push({
        id: "vbest",
        label: "أفضل جودة",
        ext: best.ext || "mp4",
        height: null,
        filesize:
          best.filesize ||
          best.filesize_approx ||
          estimateBytes(best, info.duration),
        audio: false,
        needsMerge: !(best.acodec && best.acodec !== "none"),
        url: `/api/download?url=${encodeURIComponent(target)}&format=vbest`,
      });
    }

    if (ffmpegOk) {
      const audioOnly = (info.formats || [])
        .filter((f) => {
          return f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none");
        })
        .sort((a, b) => {
          return (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0);
        });

      const audioFormat = audioOnly[0] || {
        tbr: 192,
      };

      formats.push({
        id: "mp3",
        label: "MP3",
        ext: "mp3",
        audio: true,
        needsMerge: false,
        filesize: estimateBytes(audioFormat, info.duration) || 0,
        url: `/api/download?url=${encodeURIComponent(target)}&format=mp3`,
      });
    }

    const notes = [];

    if (!ffmpegOk) {
      notes.push("FFmpeg غير مثبّت: الجودات العالية واستخراج MP3 لن تعمل.");
    }

    if (!formats.length) {
      notes.push("لم تُعثر على جودات قابلة للتحميل لهذا الرابط.");
    }

    return json(res, 200, {
      ok: true,
      title: info.title || "فيديو",
      author: info.uploader || info.channel || "غير معروف",
      duration: info.duration || 0,
      thumbnail: info.thumbnail || null,
      platform: info.extractor_key || "—",
      notes,
      formats,
    });
  } catch (e) {
    const msg =
      e.message === "__BOT_CHECK__"
        ? BOT_USER_MESSAGE
        : e.message || "تعذّر تحليل الرابط";

    return json(res, 502, {
      ok: false,
      error: msg,
    });
  }
}

/* ─── /api/download ─── */

async function handleDownload(req, res, url) {
  const target = url.searchParams.get("url");
  const format = url.searchParams.get("format") || "v720";

  if (!target) {
    res.writeHead(400, {
      "Content-Type": "text/plain; charset=utf-8",
    });
    return res.end("رابط مفقود");
  }

  await detectYtdlp();

  if (!ytdlpBin) {
    res.writeHead(503, {
      "Content-Type": "text/plain; charset=utf-8",
    });
    return res.end("yt-dlp غير مثبّت على الخادم.");
  }

  const { isAudio, height } = parseFormat(format);
  const selector = buildSelector({ isAudio, height });

  await mkdir(WORK_DIR, {
    recursive: true,
  });

  const base = path.join(
    WORK_DIR,
    `savevid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`
  );

  const args = [
    ...engineArgs(),
    ...youtubeModeArgs("balanced"),
    "-f",
    selector,
    "--no-playlist",
    "--no-warnings",
    "--no-part",
    "--max-filesize",
    String(MAX_FILE_BYTES),
    "--match-filter",
    `duration <= ${MAX_DURATION_SEC}`,
    "-o",
    `${base}.%(ext)s`,
  ];

  if (isAudio) {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else {
    args.push("--merge-output-format", "mp4");
  }

  args.push(target);

  const child = spawn(ytdlpBin.cmd, [...ytdlpBin.pre, ...args], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv(),
  });

  let stderr = "";

  child.stderr.on("data", (d) => {
    stderr += d.toString();
  });

  child.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, {
        "Content-Type": "text/plain; charset=utf-8",
      });
      res.end("تعذّر تشغيل محرّك التحميل");
    }
  });

  child.on("close", async (code) => {
    try {
      if (code !== 0) {
        const last =
          stderr.trim().split("\n").filter(Boolean).pop() ||
          `فشل التحميل (${code})`;

        const msg = isBotError(stderr) ? BOT_USER_MESSAGE : last;

        throw new Error(msg);
      }

      const dir = path.dirname(base);
      const name = path.basename(base);
      const files = (await readdir(dir)).filter((f) => f.startsWith(name));

      if (!files.length) {
        throw new Error("لم يُنتج المحرّك أي ملف");
      }

      let chosen = null;
      let chosenSize = -1;

      for (const f of files) {
        const s = await stat(path.join(dir, f));

        if (s.size > chosenSize) {
          chosen = path.join(dir, f);
          chosenSize = s.size;
        }
      }

      const ext = (path.extname(chosen).slice(1) || (isAudio ? "mp3" : "mp4")).toLowerCase();

      const mime =
        {
          mp4: "video/mp4",
          m4v: "video/mp4",
          webm: "video/webm",
          mkv: "video/x-matroska",
          mp3: "audio/mpeg",
          m4a: "audio/mp4",
          opus: "audio/ogg",
        }[ext] || "application/octet-stream";

      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": chosenSize,
        "Content-Disposition": `attachment; filename="savevid-${
          isAudio ? "audio" : (height || "best") + "p"
        }.${ext}"`,
        "Cache-Control": "no-store",
      });

      const stream = createReadStream(chosen);
      stream.pipe(res);

      stream.on("close", () => {
        for (const f of files) {
          unlink(path.join(dir, f)).catch(() => {});
        }
      });
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(502, {
          "Content-Type": "text/plain; charset=utf-8",
        });
        res.end(`تعذّر التحميل: ${e.message}`);
      } else {
        res.destroy();
      }
    }
  });
}

/* ─── مهام التحميل مع تقدّم ─── */

const jobs = new Map();
let activeJobs = 0;

function cleanupJobs() {
  const now = Date.now();

  for (const [id, job] of jobs) {
    const expired = now - job.createdAt > 30 * 60 * 1000;

    if (expired && job.status !== "running") {
      if (job.file) unlink(job.file).catch(() => {});
      jobs.delete(id);
    }
  }
}

function publicJob(job) {
  return {
    id: job.id,
    status: job.status,
    progress: Math.round(job.progress),
    phase: job.phase,
    size: job.size,
    error: job.error,
  };
}

function startJob(target, format) {
  const { isAudio, height } = parseFormat(format);

  const id = Math.random().toString(36).slice(2, 10);

  const job = {
    id,
    status: "running",
    progress: 0,
    phase: "download",
    file: null,
    size: 0,
    error: null,
    createdAt: Date.now(),
    child: null,
  };

  jobs.set(id, job);
  cleanupJobs();

  const selector = buildSelector({
    isAudio,
    height,
  });

  mkdirSync(WORK_DIR, {
    recursive: true,
  });

  const base = path.join(WORK_DIR, `job-${id}-${Date.now()}`);

  const args = [
    ...engineArgs(),
    ...youtubeModeArgs("balanced"),
    "-f",
    selector,
    "--no-playlist",
    "--newline",
    "--no-part",
    "--max-filesize",
    String(MAX_FILE_BYTES),
    "--match-filter",
    `duration <= ${MAX_DURATION_SEC}`,
    "-o",
    `${base}.%(ext)s`,
  ];

  if (isAudio) {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else {
    args.push("--merge-output-format", "mp4");
  }

  args.push(target);

  const child = spawn(ytdlpBin.cmd, [...ytdlpBin.pre, ...args], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv(),
  });

  job.child = child;
  activeJobs++;

  const onData = (chunk) => {
    const text = chunk.toString();
    const matches = [...text.matchAll(/\[download\]\s+(\d+(?:\.\d+)?)%/g)];

    if (matches.length) {
      const pct = Number(matches[matches.length - 1][1]);
      job.progress = Math.max(job.progress, Math.min(95, pct * 0.95));

      if (job.phase === "download" && pct > 99) {
        job.phase = "processing";
      }
    }

    if (/\[Merger\]|\[ExtractAudio\]|\[ffmpeg\]/i.test(text)) {
      job.phase = "processing";
    }
  };

  child.stdout.on("data", onData);

  let stderr = "";

  child.stderr.on("data", (d) => {
    stderr += d.toString();
    onData(d);
  });

  child.on("error", (e) => {
    job.status = "error";
    job.error = e.message;
    activeJobs = Math.max(0, activeJobs - 1);
  });

  child.on("close", async (code) => {
    activeJobs = Math.max(0, activeJobs - 1);

    if (job.status === "error") return;

    if (code !== 0) {
      const last =
        stderr.trim().split("\n").filter(Boolean).pop() ||
        `فشل التحميل (${code})`;

      job.status = "error";
      job.error = isBotError(stderr) ? BOT_USER_MESSAGE : last;
      return;
    }

    try {
      const dir = path.dirname(base);
      const name = path.basename(base);
      const files = (await readdir(dir)).filter((f) => f.startsWith(name));

      if (!files.length) {
        throw new Error("لم يُنتج المحرّك أي ملف");
      }

      let chosen = null;
      let chosenSize = -1;

      for (const f of files) {
        const s = await stat(path.join(dir, f));

        if (s.size > chosenSize) {
          chosen = path.join(dir, f);
          chosenSize = s.size;
        }
      }

      job.file = chosen;
      job.size = chosenSize;
      job.progress = 100;
      job.status = "ready";
    } catch (e) {
      job.status = "error";
      job.error = e.message;
    }
  });

  return job;
}

/* ─── الخادم ─── */

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST + ":" + PORT}`);
  const { pathname } = url;

  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204, {
      "Access-Control-Allow-Origin": "*",
    });
    return res.end();
  }

  try {
    if (!pathname.startsWith("/api/") && canonicalRedirect(req, res, url)) {
      return;
    }

    if (pathname === "/api/health") {
      await detectYtdlp();

      if (!ffmpegOk) {
        await detectFfmpeg();
      }

      return json(res, 200, {
        ok: true,
        ytdlp: ytdlpVersion,
        ffmpeg: ffmpegOk,
        ready: Boolean(ytdlpBin),
        temp: WORK_DIR,
        tempWritable: WORK_DIR_OK,
        cookies: existsSync(COOKIES_FILE),
        cookieSource,
        cookieError: cookieConfigError,
        pot: Boolean(BGUTIL_BASE_URL),
        proxy: Boolean(YTDLP_PROXY),
        error: ytdlpError,
      });
    }

    if (pathname === "/api/thumb") {
      return await handleThumb(req, res, url);
    }

    if (pathname === "/api/resolve") {
      return await handleResolve(req, res, url);
    }

    if (pathname === "/api/download") {
      return await handleDownload(req, res, url);
    }

    if (pathname === "/api/job" && req.method === "POST") {
      await detectYtdlp();

      if (!ffmpegOk) {
        await detectFfmpeg();
      }

      if (!ytdlpBin) {
        return json(res, 503, {
          ok: false,
          error: "yt-dlp غير مثبّت",
        });
      }

      if (activeJobs >= 3) {
        return json(res, 429, {
          ok: false,
          error: "هناك عمليات تحميل كثيرة الآن، جرّب بعد قليل",
        });
      }

      const target = url.searchParams.get("url");
      const format = url.searchParams.get("format") || "v720";

      if (!target) {
        return json(res, 400, {
          ok: false,
          error: "رابط مفقود",
        });
      }

      const job = startJob(target, format);

      return json(res, 200, {
        ok: true,
        job: publicJob(job),
      });
    }

    if (pathname === "/api/job") {
      const job = jobs.get(url.searchParams.get("id"));

      if (!job) {
        return json(res, 404, {
          ok: false,
          error: "مهمة غير موجودة",
        });
      }

      return json(res, 200, {
        ok: true,
        job: publicJob(job),
      });
    }

    if (pathname === "/api/job/cancel" && req.method === "POST") {
      const job = jobs.get(url.searchParams.get("id"));

      if (!job) {
        return json(res, 404, {
          ok: false,
          error: "مهمة غير موجودة",
        });
      }

      try {
        job.child?.kill("SIGKILL");
      } catch {}

      if (job.file) {
        unlink(job.file).catch(() => {});
      }

      jobs.delete(job.id);

      return json(res, 200, {
        ok: true,
      });
    }

    if (pathname === "/api/file") {
      const job = jobs.get(url.searchParams.get("id"));

      if (!job || job.status !== "ready" || !job.file) {
        return json(res, 404, {
          ok: false,
          error: "الملف غير جاهز",
        });
      }

      const ext = (path.extname(job.file).slice(1) || "mp4").toLowerCase();

      const mime =
        {
          mp4: "video/mp4",
          m4v: "video/mp4",
          webm: "video/webm",
          mkv: "video/x-matroska",
          mp3: "audio/mpeg",
          m4a: "audio/mp4",
          opus: "audio/ogg",
        }[ext] || "application/octet-stream";

      res.writeHead(200, {
        "Content-Type": mime,
        "Content-Length": job.size,
        "Content-Disposition": `attachment; filename="savevid-${job.id}.${ext}"`,
        "Cache-Control": "no-store",
      });

      const stream = createReadStream(job.file);
      stream.pipe(res);

      stream.on("close", () => {
        unlink(job.file).catch(() => {});
        jobs.delete(job.id);
      });

      return;
    }

    if (pathname.startsWith("/api/")) {
      return json(res, 404, {
        ok: false,
        error: "مسار غير معروف",
      });
    }

    return await serveStatic(req, res, pathname);
  } catch (e) {
    return json(res, 500, {
      ok: false,
      error: e.message || "خطأ غير متوقع",
    });
  }
});

/* ─── التشغيل ─── */

server.listen(PORT, HOST, async () => {
  console.log(
    `\n  SaveVid يعمل الآن على المنفذ ${PORT} (HOST=${HOST})\n  محلياً: http://127.0.0.1:${PORT}\n`
  );

  try {
    const bin = await detectYtdlp();
    const ff = await detectFfmpeg();

    console.log(`  ℹ  PO Token bgutil: ${BGUTIL_BASE_URL ? "مفعّل" : "غير مفعّل"}`);
    console.log(`  ℹ  Proxy:           ${YTDLP_PROXY ? "مفعّل" : "غير مفعّل"}`);
    console.log(`  ℹ  Cookies:         ${cookieSource}`);
    console.log(`  ℹ  Temp writable:   ${WORK_DIR_OK ? "نعم" : "لا"}`);

    if (!bin) {
      console.log("  ⚠  لم يتم العثور على yt-dlp.");
      console.log("     ثبّته داخل Dockerfile: pip install -U 'yt-dlp[default]'\n");
    }

    if (!ff) {
      console.log("  ⚠  لم يتم العثور على FFmpeg — لن يعمل الدمج ولا استخراج MP3.");
    }

    if (bin && ff) {
      console.log("  ✔ المحرّك جاهز: التحميل الحقيقي مُفعّل.\n");
    }
  } catch (e) {
    console.log(`  ⚠  تعذّر فحص المحرّك: ${e.message}\n`);
  }
});
