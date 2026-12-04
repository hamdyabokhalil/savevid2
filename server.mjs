/* ══════════════════════════════════════════════════════════
   SaveVid — خادم محلي بسيط (بدون أي حزم خارجية)

   الوظائف:
     1) تقديم ملفات الموقع (index.html / assets).
     2) /api/resolve  ← تحليل رابط الفيديو عبر yt-dlp وإرجاع الجودات.
     3) /api/download ← بثّ الملف مباشرة إلى المتصفح.

   التشغيل:
     node server.mjs            (المنفذ الافتراضي 4180)
     PORT=3000 node server.mjs

   يتطلب yt-dlp لتفعيل التحميل الحقيقي:
     winget install yt-dlp
     أو: pip install -U yt-dlp
   ══════════════════════════════════════════════════════════ */

import http from "node:http";
import { readFile, stat, readdir, unlink, mkdir } from "node:fs/promises";
import { createReadStream, existsSync, readdirSync, mkdirSync, writeFileSync, unlinkSync, readFileSync } from "node:fs";
import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));

/* ─── مجلد العمل المؤقت ───
   نسخة yt-dlp المحمولة (one-file) تفكّ ضغط نفسها داخل TEMP قبل التشغيل. إذا كان
   المسار طويلاً جداً (مجلد داخل OneDrive مثلاً) أو غير قابل للكتابة يفشل المحرّك
   ويظهر الموقع كأنه «وضع معاينة». لذلك نختار أول مسار قصير قابل للكتابة:
   Temp النظام، ثم LocalAppData، ثم مجلد التطبيق نفسه. */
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
  // مسار يحدده المشغّل صراحةً (مفيد على الاستضافات أو عند تعارض الصلاحيات)
  if (process.env.SAVEVID_TMP) candidates.push(path.resolve(process.env.SAVEVID_TMP));
  try {
    const sys = os.tmpdir();
    if (sys) candidates.push(path.join(sys, "savevid-tmp"));
  } catch { /* نكمل بالبدائل */ }
  if (process.env.LOCALAPPDATA) candidates.push(path.join(process.env.LOCALAPPDATA, "SaveVid", "tmp"));
  candidates.push(APP_TMP);

  for (const dir of candidates) {
    if (isWritableDir(dir)) return dir;
  }
  return null;
}

const CHOSEN_TMP = chooseWorkTmp();
const WORK_DIR = CHOSEN_TMP || APP_TMP;
const WORK_DIR_OK = CHOSEN_TMP !== null;

/* نجعل كل العمليات الابنة (yt-dlp و FFmpeg) تستخدم نفس المجلد القصير */
process.env.TEMP = WORK_DIR;
process.env.TMP = WORK_DIR;
process.env.TMPDIR = WORK_DIR;
const PORT = Number(process.env.PORT || 4180);
const HOST = process.env.HOST || "0.0.0.0";   // 0.0.0.0 مطلوب داخل الاستضافات (Docker/Railway)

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

/* ─── اكتشاف yt-dlp ─── */
let ytdlpBin = null;      // { cmd, pre: [] }
let ytdlpVersion = null;
let ytdlpChecked = false;
let ytdlpCheckedAt = 0;
let ytdlpError = null;
let ffmpegOk = false;
let ffmpegPath = null;

/* يبحث عن نسخة FFmpeg محلية مرفقة (مفيدة على ويندوز بدون تثبيت نظامي) */
function findLocalFfmpeg() {
  // ١) ملف تنفيذي مرفق مباشرة داخل tools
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

    while (queue.length && guard++ < 200) {
      const dir = queue.shift();
      const exe = path.join(dir, "bin", "ffmpeg.exe");
      if (existsSync(exe)) return exe;

      try {
        for (const entry of readdirSync(dir, { withFileTypes: true })) {
          if (entry.isDirectory()) queue.push(path.join(dir, entry.name));
        }
      } catch { /* نتجاهل أي مجلد غير مقروء */ }
    }
  }
  return null;
}

/* بيئة تشغيل الأبناء: مسار مؤقت قصير + مجلد FFmpeg وNode ضمن PATH
   حتى يجدها yt-dlp ويستطيع تشغيل Node لتحديات يوتيوب */
function childEnv() {
  const env = { ...process.env, TEMP: WORK_DIR, TMP: WORK_DIR, TMPDIR: WORK_DIR };
  const extra = [];
  if (ffmpegPath) extra.push(path.dirname(ffmpegPath));
  try {
    extra.push(path.dirname(process.execPath));
  } catch { /* ignore */ }

  const key = Object.keys(env).find((k) => k.toUpperCase() === "PATH") || "PATH";
  env[key] = [...new Set([...extra, env[key] || ""])].filter(Boolean).join(path.delimiter);
  return env;
}

/* الكوكيز اختيارية. يدعم الخادم:
   1) YOUTUBE_COOKIES_B64: محتوى cookies.txt بصيغة Netscape بترميز Base64.
   2) YOUTUBE_COOKIES: محتوى cookies.txt نصاً (يدعم \n الحرفية).
   3) ملف cookies.txt بجوار server.mjs.
   تُحفظ نسخة متغير البيئة في مجلد العمل المؤقت، ولا نعرض محتواها في السجلات/API. */
const COOKIE_ENV_B64 = process.env.YOUTUBE_COOKIES_B64 || "";
const COOKIE_ENV_RAW = process.env.YOUTUBE_COOKIES || "";
const COOKIE_ENV_VALUE = COOKIE_ENV_B64 || COOKIE_ENV_RAW;
let cookieConfigError = null;
let cookieSource = "none";
let COOKIES_FILE = path.join(__dirname, "cookies.txt");

if (COOKIE_ENV_VALUE) {
  try {
    const decoded = COOKIE_ENV_B64
      ? Buffer.from(COOKIE_ENV_B64.replace(/\\s/g, ""), "base64").toString("utf8")
      : COOKIE_ENV_RAW.replace(/\\r?\\n/g, "\n");
    const normalized = decoded.replace(/^\\uFEFF/, "").replace(/\\r\\n/g, "\n").trim() + "\n";
    const hasNetscapeRows = normalized.split("\n").some((line) =>
      line && !line.startsWith("#") && line.split("\\t").length >= 7
    );
    if (!hasNetscapeRows) throw new Error("ملف الكوكيز فارغ أو ليس بتنسيق Netscape (cookies.txt)");
    COOKIES_FILE = path.join(WORK_DIR, "savevid-cookies.txt");
    writeFileSync(COOKIES_FILE, normalized, { encoding: "utf8", mode: 0o600 });
    cookieSource = COOKIE_ENV_B64 ? "YOUTUBE_COOKIES_B64" : "YOUTUBE_COOKIES";
  } catch (error) {
    cookieConfigError = error.message;
  }
} else if (existsSync(COOKIES_FILE)) {
  cookieSource = "file";
}

function engineArgs() {
  const args = [];
  if (ffmpegPath) args.push("--ffmpeg-location", path.dirname(ffmpegPath));
  if (!cookieConfigError && existsSync(COOKIES_FILE)) args.push("--cookies", COOKIES_FILE);
  return args;
}

/* طرق تشغيل yt-dlp بالترتيب: النسخة المرفقة، ثم المثبّتة كأمر، ثم كوحدة بايثون */
const CANDIDATES = [
  { cmd: path.join(__dirname, "tools", "yt-dlp.exe"), pre: [] },
  { cmd: "yt-dlp", pre: [] },
  { cmd: "yt-dlp.exe", pre: [] },
  { cmd: "py", pre: ["-m", "yt_dlp"] },
  { cmd: "python", pre: ["-m", "yt_dlp"] },
  { cmd: "python3", pre: ["-m", "yt_dlp"] },
];

function runYtdlp(args, { timeout = 90000, bin = null } = {}) {
  const target = bin || ytdlpBin || { cmd: "yt-dlp", pre: [] };
  return new Promise((resolve, reject) => {
    const child = spawn(target.cmd, [...target.pre, ...engineArgs(), ...args], {
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      env: childEnv(),
    });

    let out = "";
    let err = "";
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error("انتهت مهلة التحليل"));
    }, timeout);

    child.stdout.on("data", (d) => (out += d.toString()));
    child.stderr.on("data", (d) => (err += d.toString()));
    child.on("error", (e) => { clearTimeout(timer); reject(e); });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve(out);
      else reject(new Error(err.trim().split("\n").pop() || `yt-dlp خرج بالرمز ${code}`));
    });
  });
}

async function detectFfmpeg() {
  // ١) نسخة محلية مرفقة مع المشروع
  const local = findLocalFfmpeg();
  if (local) {
    ffmpegPath = local;
    ffmpegOk = true;
    console.log(`✔ FFmpeg (نسخة محلية) — ${local}`);
    return true;
  }

  // ٢) نسخة نظامية في PATH
  try {
    return await new Promise((resolve) => {
      const child = spawn("ffmpeg", ["-version"], { windowsHide: true, stdio: ["ignore", "pipe", "pipe"] });
      const done = (v) => { ffmpegOk = v; resolve(v); };
      child.on("error", () => done(false));
      child.stdout.once("data", () => { child.kill("SIGKILL"); done(true); });
      child.on("close", (c) => done(c === 0));
    });
  } catch {
    ffmpegOk = false;
    return false;
  }
}

async function detectYtdlp(force = false) {
  if (ytdlpBin && !force) return ytdlpBin;
  // إعادة المحاولة تلقائياً بعد 15 ثانية إذا فشل الكشف سابقاً
  if (!force && ytdlpChecked && Date.now() - ytdlpCheckedAt < 15000) return null;

  ytdlpChecked = true;
  ytdlpCheckedAt = Date.now();
  ytdlpError = null;

  for (const candidate of CANDIDATES) {
    try {
      const v = await runYtdlp(["--version"], { timeout: 30000, bin: candidate });
      ytdlpBin = candidate;
      ytdlpVersion = v.trim();
      console.log(`✔ yt-dlp متوفّر (${ytdlpVersion}) عبر: ${candidate.cmd} ${candidate.pre.join(" ")}`);
      return candidate;
    } catch (e) {
      if (!ytdlpError && !/ENOENT|not found/i.test(e.message || "")) ytdlpError = e.message;
    }
  }

  ytdlpBin = null;
  return null;
}

/* ─── الأدوات ─── */
const json = (res, code, body) => {
  const data = JSON.stringify(body);
  res.writeHead(code, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "Content-Length": Buffer.byteLength(data),
  });
  res.end(data);
};

/* ─── التحويلات الدائمة (القسم 5 من ملف الإصلاحات) ───
   ١) أي نطاق آخر (www أو نطاق Railway) ← النطاق الأساسي
   ٢) /index.html ← /
   ٣) /youtube ← /youtube/ (شرطة أخيرة) */
const SITE_URL = (process.env.SITE_URL || "https://savevid.app").replace(/\/+$/, "");
const CANONICAL_HOST = (() => {
  try { return new URL(SITE_URL).host; } catch { return "savevid.app"; }
})();

function canonicalRedirect(req, res, url) {
  const host = (req.headers.host || "").toLowerCase().split(":")[0];
  const { pathname, search } = url;

  // ١) توحيد النطاق (يُفعّل في الإنتاج أو عند ضبط SITE_URL صراحةً)
  const enforce = process.env.NODE_ENV === "production" || Boolean(process.env.SITE_URL);
  if (enforce && host && host !== CANONICAL_HOST) {
    res.writeHead(301, { Location: `${SITE_URL}${pathname}${search}` });
    res.end();
    return true;
  }

  // ٢) حذف index.html من أي رابط
  if (/\/index\.html$/i.test(pathname)) {
    const clean = pathname.slice(0, -"index.html".length);
    res.writeHead(301, { Location: `${clean}${search}` });
    res.end();
    return true;
  }

  // ٣) إضافة الشرطة الأخيرة للمسارات التي بلا امتداد — فقط إذا كان المجلد موجوداً
  const last = pathname.split("/").pop();
  if (
    !pathname.endsWith("/") &&
    !pathname.startsWith("/api") &&
    last &&
    !last.includes(".")
  ) {
    const candidate = path.join(__dirname, pathname.replace(/^\/+/, ""), "index.html");
    if (candidate.startsWith(__dirname) && existsSync(candidate)) {
      res.writeHead(301, { Location: `${pathname}/${search}` });
      res.end();
      return true;
    }
  }

  return false;
}

/* ─── تقديم الملفات الثابتة (يدعم المسارات النظيفة /youtube/ ← /youtube/index.html) ─── */
const serveStatic = async (req, res, pathname) => {
  let rel = pathname === "/" ? "index.html" : decodeURIComponent(pathname).replace(/^\/+/, "");
  if (rel.endsWith("/")) rel += "index.html";
  const file = path.join(__dirname, rel);

  // منع الخروج من مجلد الموقع
  if (!file.startsWith(__dirname)) return json(res, 403, { ok: false, error: "ممنوع" });

  try {
    const info = await stat(file);
    if (!info.isFile()) throw new Error("ليس ملفاً");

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
};

/* صفحة 404 الحقيقية بحالة 404 */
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
    res.writeHead(404, { "Content-Type": "text/plain; charset=utf-8" });
    res.end("404 — الصفحة غير موجودة");
  }
}

/* ─── أسماء الجودات المتعارف عليها ─── */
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

/* يقرّب أي ارتفاع غير قياسي إلى أقرب جودة معروفة (مثال: 1079 ← 1080، 2158 ← 2160) */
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

/* تقدير حجم الملف عندما لا يرسله المصدر (bitrate × المدة) */
function estimateBytes(format, duration) {
  const tbr = Number(format.tbr || format.vbr || 0);
  if (!tbr || !duration) return 0;
  return Math.round((tbr * 1000 * duration) / 8);
}

/* ─── مهام التحميل (تقدّم حقيقي) ─── */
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

/* ─── قراءة صيغة الطلب ───
   الواجهة قد ترسل: v720 · video-720 · 720 · 1080p · mp3 · audio-mp3-320 · m4a
   نستخرج منها: هل الصوت مطلوب؟ وأي ارتفاع (height)؟ */
const VALID_HEIGHTS = new Set([144, 240, 360, 480, 720, 1080, 1440, 2160, 4320]);

function parseFormat(raw) {
  const value = String(raw || "").trim().toLowerCase();
  const isAudio = /audio|mp3|m4a|m4b|opus|aac/.test(value);

  const numbers = (value.match(/\d+/g) || []).map(Number);

  // الأولوية للجودات المعروفة (720، 1080…) حتى لو سبقها رقم آخر
  let height = numbers.find((n) => VALID_HEIGHTS.has(n)) || null;

  // وإلا: أقرب جودة معروفة لأي رقم في النطاق المعقول
  if (height === null) {
    const plausible = numbers.find((n) => n >= 144 && n <= 4320);
    if (plausible) height = standardHeight(plausible);
  }

  // نأخذ آخر رقم معروف إن تكرّر (مثال: video-1080)
  for (const n of numbers) {
    if (VALID_HEIGHTS.has(n)) height = n;
  }

  const bitrate = numbers.find((n) => n === 128 || n === 192 || n === 320) || null;

  return { isAudio, height, bitrate };
}

function buildSelector({ isAudio, height }) {
  if (isAudio) return "bestaudio/best";

  const h = height ? `[height<=${height}]` : "";

  /* حتى 1080p نُفضّل H.264 (avc1) دائماً: يوتيوب يقدّم AV1/VP9 داخل حاوية
     mp4 أيضاً، وهذه الصيغ لا تُفتح في معرض صور الآيفون ولا على الأجهزة القديمة.
     أما 1440p و4K فغالباً لا تتوفر بـ H.264 أصلاً، فنقبل ما هو متاح
     حتى لا تختفي الجودات العالية من الموقع. */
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

/* ─── الحدود المعلنة في الصفحات (القسم 7 من ملف الإصلاحات) ───
   الحد الأقصى للمدة 3 ساعات، وللحجم 2 غيغابايت. نطبّقها هنا حتى
   يتطابق الوعد على الموقع مع ما ينفّذه الخادم فعلاً. */
const MAX_DURATION_SEC = 3 * 60 * 60;                 // 3 ساعات
const MAX_FILE_BYTES = 2 * 1024 * 1024 * 1024;        // 2 GB
const MAX_DURATION_LABEL = "3 ساعات";
const MAX_SIZE_LABEL = "2 غيغابايت";

/* ─── قائمة حظر بلاغات DMCA (القسم 8) ───
   ملف blocklist.txt: سطر لكل معرّف بصيغة  extractor:id  */
const BLOCKLIST_FILE = path.join(__dirname, "blocklist.txt");
let blockedIds = new Set();

function loadBlocklist() {
  try {
    if (!existsSync(BLOCKLIST_FILE)) { blockedIds = new Set(); return; }
    const raw = readFileSync(BLOCKLIST_FILE, "utf8");
    blockedIds = new Set(
      raw.split(/\r?\n/)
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
  "هذا المحتوى محظور من الأداة بعد بلاغ حقوق نشر (DMCA). راجع صفحة حقوق النشر.";

/* يتحقق أن الفيديو داخل الحدود المعلنة ويعيد رسالة واضحة عند التجاوز */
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

function startJob(target, format) {
  const parsed = parseFormat(format);
  const isAudio = parsed.isAudio;
  const height = parsed.height;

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

  const selector = isAudio
    ? "bestaudio/best"
    : buildSelector({ isAudio, height });

  mkdirSync(WORK_DIR, { recursive: true });
  const base = path.join(WORK_DIR, `job-${id}-${Date.now()}`);

  const args = [
    "-f", selector,
    "--no-playlist",
    "--newline",
    "--no-part",
    "-o", `${base}.%(ext)s`,
    // الحدود المعلنة على الموقع (3 ساعات / 2 غيغابايت)
    "--max-filesize", String(MAX_FILE_BYTES),
    "--match-filter", `duration <= ${MAX_DURATION_SEC}`,
  ];
  if (isAudio) args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  else args.push("--merge-output-format", "mp4", "--postprocessor-args", "Merger:-movflags +faststart");
  args.push(target);
  args.unshift(...engineArgs());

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
      // نترك 5% لمرحلة الدمج/التحويل
      job.progress = Math.max(job.progress, Math.min(95, pct * 0.95));
      if (job.phase === "download" && pct > 99) job.phase = "processing";
    }
    if (/\[Merger\]|\[ExtractAudio\]|\[ffmpeg\]/i.test(text)) job.phase = "processing";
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
      job.status = "error";
      job.error = stderr.trim().split("\n").filter(Boolean).pop() || `فشل التحميل (${code})`;
      return;
    }

    try {
      const dir = path.dirname(base);
      const name = path.basename(base);
      const files = (await readdir(dir)).filter((f) => f.startsWith(name));
      if (!files.length) throw new Error("لم يُنتج المحرّك أي ملف");

      let chosen = null;
      let chosenSize = -1;
      for (const f of files) {
        const s = await stat(path.join(dir, f));
        if (s.size > chosenSize) { chosen = path.join(dir, f); chosenSize = s.size; }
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

/* ─── /api/resolve ─── */
async function handleResolve(req, res, url) {
  const target = url.searchParams.get("url");
  if (!target) return json(res, 400, { ok: false, error: "لم يُرسل رابط" });

  await detectYtdlp();
  if (!ffmpegOk) await detectFfmpeg();
  if (!ytdlpBin) {
    return json(res, 503, {
      ok: false,
      error: "yt-dlp غير جاهز على هذا الخادم",
      hint: ytdlpError || "تأكد من وجود tools\\yt-dlp.exe بجانب server.mjs، أو ثبّت yt-dlp ثم أعد التشغيل.",
      temp: WORK_DIR,
    });
  }

  try {
    const raw = await runYtdlp([
      "-J", "--no-playlist", "--no-warnings", "--skip-download", target,
    ]);
    const info = JSON.parse(raw);

    // بلاغات DMCA: نمنع المحتوى المحظور قبل أي معالجة
    if (isBlocked(info)) {
      return json(res, 451, { ok: false, code: "blocked", error: BLOCKED_MESSAGE });
    }

    // الحدود المعلنة على الصفحات (3 ساعات / 2 غيغابايت)
    const over = checkLimits(info);
    if (over) {
      return json(res, 413, { ok: false, code: over.code, error: over.error });
    }

    const formats = [];

    /* كل الجودات المتاحة (فيديو).
       بعض المنصات (فيسبوك مثلاً) تُرجع صيغاً بلا height أو vcodec،
       ووضع شرط height كان يُسقط كل جودات الفيديو ويُبقي MP3 وحده.
       لذلك نصنّف الصيغة كفيديو إذا لم تكن صوتاً صريحاً. */
    const isAudioOnly = (f) =>
      (f.vcodec === "none" && f.acodec && f.acodec !== "none") ||
      (f.audio_ext && f.audio_ext !== "none" && (!f.video_ext || f.video_ext === "none"));

    let video = (info.formats || []).filter((f) => {
      if (isAudioOnly(f)) return false;
      if (f.vcodec === "none") return false;
      return true;
    });

    // نستنتج الارتفاع عندما لا تذكره المنصة (من resolution أو من format_id)
    const inferHeight = (f) => {
      if (f.height) return f.height;
      const fromRes = /^(\d+)x(\d+)$/.exec(f.resolution || "");
      if (fromRes) return Number(fromRes[2]);
      if (typeof f.format_note === "string") {
        const m = /(\d{3,4})p/.exec(f.format_note);
        if (m) return Number(m[1]);
      }
      // صيغ فيسبوك: sd / hd
      const id = String(f.format_id || "").toLowerCase();
      if (id === "hd" || /hd/.test(id)) return 720;
      if (id === "sd" || /sd/.test(id)) return 480;
      return null;
    };

    video = video.map((f) => ({ ...f, height: inferHeight(f) }));

    // إذا لم نعرف أي ارتفاع، نعتبره جودة واحدة عامة بدل إسقاطه
    const unknownVideo = video.filter((f) => !f.height);
    const knownVideo = video.filter((f) => f.height);

    const buckets = new Map();
    for (const f of knownVideo) {
      const std = standardHeight(f.height);
      if (!buckets.has(std)) buckets.set(std, []);
      buckets.get(std).push(f);
    }

    for (const [height, group] of [...buckets.entries()].sort((a, b) => a[0] - b[0])) {
      const withAudio = group.find((f) => f.acodec && f.acodec !== "none");
      const best = withAudio || group.find((f) => f.ext === "mp4") || group[group.length - 1];

      // بدون FFmpeg لا يمكن دمج الفيديو مع الصوت المنفصل
      if (!withAudio && !ffmpegOk) continue;

      formats.push({
        id: `v${height}`,
        label: qualityLabel(height),
        ext: best.ext || "mp4",
        height,
        filesize: best.filesize || best.filesize_approx || estimateBytes(best, info.duration),
        audio: false,
        needsMerge: !withAudio,
        url: `/api/download?url=${encodeURIComponent(target)}&format=v${height}`,
      });
    }

    /* جودة عامة واحدة عندما لا تُصرّح المنصة بأي ارتفاع:
       نجمع أفضل صيغة فيديو متاحة ونعرضها كـ"أفضل جودة". */
    if (!formats.length && unknownVideo.length) {
      const best = unknownVideo
        .slice()
        .sort((a, b) => (b.filesize || b.filesize_approx || 0) - (a.filesize || a.filesize_approx || 0))[0];
      formats.push({
        id: "vbest",
        label: "أفضل جودة",
        ext: best.ext || "mp4",
        height: null,
        filesize: best.filesize || best.filesize_approx || estimateBytes(best, info.duration),
        audio: false,
        needsMerge: !(best.acodec && best.acodec !== "none"),
        url: `/api/download?url=${encodeURIComponent(target)}&format=vbest`,
      });
    }

    // صيغ الصوت (تحتاج FFmpeg للتحويل إلى MP3)
    if (ffmpegOk) {
      // تقدير حجم الصوت من أعلى bitrate متاح (افتراضي 192kbps)
      const audioOnly = (info.formats || [])
        .filter((f) => f.acodec && f.acodec !== "none" && (!f.vcodec || f.vcodec === "none"))
        .sort((a, b) => (b.abr || b.tbr || 0) - (a.abr || a.tbr || 0));

      const audioFormat = audioOnly[0] || { tbr: 192 };

      formats.push({
        id: "mp3",
        label: "MP3",
        ext: "mp3",
        audio: true,
        needsMerge: !ffmpegOk,
        filesize: estimateBytes(audioFormat, info.duration) || 0,
        url: `/api/download?url=${encodeURIComponent(target)}&format=mp3`,
      });
    }

    const notes = [];
    if (!ffmpegOk) notes.push("FFmpeg غير مثبّت: الجودات العالية (1080p+) واستخراج MP3 لن تعمل.");
    if (!formats.length) notes.push("لم تُعثر على جودات قابلة للتحميل لهذا الرابط.");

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
    return json(res, 502, { ok: false, error: e.message || "تعذّر تحليل الرابط" });
  }
}

/* ─── /api/download ───
   يُنزّل الملف على الخادم (مع دمج الصوت عبر FFmpeg عند الحاجة) ثم يبثّه للمتصفح. */
async function handleDownload(req, res, url) {
  const target = url.searchParams.get("url");
  const format = url.searchParams.get("format") || "v720";
  if (!target) { res.writeHead(400); return res.end("رابط مفقود"); }

  await detectYtdlp();
  if (!ytdlpBin) {
    res.writeHead(503, { "Content-Type": "text/plain; charset=utf-8" });
    return res.end("yt-dlp غير مثبّت على الخادم — ثبّته ثم أعد التشغيل.");
  }

  const parsed = parseFormat(format);
  const isAudio = parsed.isAudio;
  const height = parsed.height;

  const selector = buildSelector({ isAudio, height });

  await mkdir(WORK_DIR, { recursive: true });
  const base = path.join(WORK_DIR, `savevid-${Date.now()}-${Math.random().toString(36).slice(2, 8)}`);
  const args = ["-f", selector, "--no-playlist", "--no-warnings", "--no-part", "-o", `${base}.%(ext)s`];
  if (isAudio) {
    args.push("-x", "--audio-format", "mp3", "--audio-quality", "0");
  } else {
    args.push("--merge-output-format", "mp4");
  }
  args.push(target);

  args.unshift(...engineArgs());

  const child = spawn(ytdlpBin.cmd, [...ytdlpBin.pre, ...args], {
    windowsHide: true,
    stdio: ["ignore", "pipe", "pipe"],
    env: childEnv(),
  });

  let stderr = "";
  child.stderr.on("data", (d) => { stderr += d.toString(); });

  child.on("error", () => {
    if (!res.headersSent) {
      res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
      res.end("تعذّر تشغيل محرّك التحميل");
    }
  });

  child.on("close", async (code) => {
    try {
      if (code !== 0) {
        const last = stderr.trim().split("\n").filter(Boolean).pop() || "";
        throw new Error(last || `فشل التحميل (${code})`);
      }

      const dir = path.dirname(base);
      const name = path.basename(base);
      const files = (await readdir(dir)).filter((f) => f.startsWith(name));
      if (!files.length) throw new Error("لم يُنتج المحرّك أي ملف");

      // اختيار الملف النهائي (الأكبر حجماً بعد الدمج)
      let chosen = null;
      let chosenSize = -1;
      for (const f of files) {
        const s = await stat(path.join(dir, f));
        if (s.size > chosenSize) { chosen = path.join(dir, f); chosenSize = s.size; }
      }

      // نوع الملف الحقيقي (قد يخرج mkv/webm إذا تعذّر الدمج في mp4)
      const ext = (path.extname(chosen).slice(1) || (isAudio ? "mp3" : "mp4")).toLowerCase();
      const mime = {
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
        "Content-Disposition": `attachment; filename="savevid-${isAudio ? "audio" : height + "p"}.${ext}"`,
        "Cache-Control": "no-store",
      });

      const stream = createReadStream(chosen);
      stream.pipe(res);
      stream.on("close", () => {
        for (const f of files) unlink(path.join(dir, f)).catch(() => {});
      });
    } catch (e) {
      if (!res.headersSent) {
        res.writeHead(502, { "Content-Type": "text/plain; charset=utf-8" });
        res.end(`تعذّر التحميل: ${e.message}`);
      } else {
        res.destroy();
      }
    }
  });
}

/* ─── الخادم ─── */
const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://${req.headers.host || HOST + ":" + PORT}`);
  const { pathname } = url;

  // يسمح بالطلب حتى عند فتح index.html محلياً (file://)
  res.setHeader("Access-Control-Allow-Origin", "*");
  res.setHeader("Access-Control-Allow-Headers", "Content-Type");

  if (req.method === "OPTIONS") {
    res.writeHead(204, { "Access-Control-Allow-Origin": "*" });
    return res.end();
  }

  try {
    // التحويلات الدائمة قبل أي مسار آخر (عدا واجهات API)
    if (!pathname.startsWith("/api/") && canonicalRedirect(req, res, url)) return;

    if (pathname === "/api/health") {
      await detectYtdlp();
      if (!ffmpegOk) await detectFfmpeg();
      return json(res, 200, {
        ok: true,
        ytdlp: ytdlpVersion,
        ffmpeg: ffmpegOk,
        ready: Boolean(ytdlpBin),
        temp: WORK_DIR,
        tempWritable: WORK_DIR_OK,
        cookies: existsSync(COOKIES_FILE),
        error: ytdlpError,
      });
    }
    if (pathname === "/api/resolve") return await handleResolve(req, res, url);
    if (pathname === "/api/download") return handleDownload(req, res, url);

    /* مهام التحميل مع تقدّم */
    if (pathname === "/api/job" && req.method === "POST") {
      await detectYtdlp();
      if (!ffmpegOk) await detectFfmpeg();
      if (!ytdlpBin) return json(res, 503, { ok: false, error: "yt-dlp غير مثبّت" });
      if (activeJobs >= 3) return json(res, 429, { ok: false, error: "هناك عمليات تحميل كثيرة الآن، جرّب بعد قليل" });

      const target = url.searchParams.get("url");
      const format = url.searchParams.get("format") || "v720";
      if (!target) return json(res, 400, { ok: false, error: "رابط مفقود" });

      const job = startJob(target, format);
      return json(res, 200, { ok: true, job: publicJob(job) });
    }

    if (pathname === "/api/job") {
      const job = jobs.get(url.searchParams.get("id"));
      if (!job) return json(res, 404, { ok: false, error: "مهمة غير موجودة" });
      return json(res, 200, { ok: true, job: publicJob(job) });
    }

    if (pathname === "/api/job/cancel" && req.method === "POST") {
      const job = jobs.get(url.searchParams.get("id"));
      if (!job) return json(res, 404, { ok: false, error: "مهمة غير موجودة" });
      try { job.child?.kill("SIGKILL"); } catch { /* ignore */ }
      if (job.file) unlink(job.file).catch(() => {});
      jobs.delete(job.id);
      return json(res, 200, { ok: true });
    }

    if (pathname === "/api/file") {
      const job = jobs.get(url.searchParams.get("id"));
      if (!job || job.status !== "ready" || !job.file) {
        return json(res, 404, { ok: false, error: "الملف غير جاهز" });
      }

      const ext = (path.extname(job.file).slice(1) || "mp4").toLowerCase();
      const mime = {
        mp4: "video/mp4", m4v: "video/mp4", webm: "video/webm", mkv: "video/x-matroska",
        mp3: "audio/mpeg", m4a: "audio/mp4", opus: "audio/ogg",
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

    if (pathname.startsWith("/api/")) return json(res, 404, { ok: false, error: "مسار غير معروف" });
    return await serveStatic(req, res, pathname);
  } catch (e) {
    return json(res, 500, { ok: false, error: e.message || "خطأ غير متوقع" });
  }
});

server.listen(PORT, HOST, async () => {
  console.log(`\n  SaveVid يعمل الآن على المنفذ ${PORT} (HOST=${HOST})\n  محلياً: http://127.0.0.1:${PORT}\n`);
  try {
    const bin = await detectYtdlp();
    const ff = await detectFfmpeg();
    if (!bin) {
      console.log("  ⚠  لم يتم العثور على yt-dlp — سيعمل الموقع في «وضع المعاينة».");
      console.log("     للتثبيت:  winget install yt-dlp   أو   py -m pip install -U yt-dlp\n");
    }
    if (!ff) {
      console.log("  ⚠  لم يتم العثور على FFmpeg — لن يعمل دمج الصوت ولا استخراج MP3.");
      console.log("     للتثبيت:  winget install Gyan.FFmpeg\n");
    }
    if (bin && ff) console.log("  ✔ المحرّك جاهز: التحميل الحقيقي مُفعّل بكل الجودات.\n");
  } catch (e) {
    console.log(`  ⚠  تعذّر فحص المحرّك: ${e.message}\n`);
  }
});
