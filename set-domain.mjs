// استبدال الدومين في كل ملفات الموقع
//
// الاستخدام:
//   node set-domain.mjs https://your-domain.com
//   node set-domain.mjs https://savevid.app        ← الافتراضي الحالي
//
// يُحدّث canonical و og:url و og:image و hreflang و sitemap.xml و robots.txt
// في كل صفحات الموقع داخل هذا المجلد.
//
// ملاحظة: الموقع مبني على https://savevid.app بالفعل. استخدم هذا الملف فقط
// إذا أردت تغيير الدومين إلى نطاق آخر.

import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const CURRENT = "https://savevid.app";
const arg = (process.argv[2] || "").trim().replace(/\/+$/, "");

if (!/^https?:\/\/[^/\s]+$/i.test(arg)) {
  console.error("الاستخدام: node set-domain.mjs https://your-domain.com");
  console.error(`الدومين الحالي في الملفات: ${CURRENT}`);
  process.exit(1);
}

if (arg === CURRENT) {
  console.log(`الدومين مضبوط بالفعل على ${CURRENT} — لا حاجة لتغيير.`);
  process.exit(0);
}

const ROOT = path.dirname(fileURLToPath(import.meta.url));

async function* walk(dir) {
  for (const entry of await readdir(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name === "node_modules" || entry.name === ".tmp" || entry.name === "tools") continue;
      yield* walk(full);
    } else if (/\.(html|xml|txt|mjs)$/i.test(entry.name)) {
      yield full;
    }
  }
}

let changed = 0;
let visited = 0;

for await (const file of walk(ROOT)) {
  visited++;
  const before = await readFile(file, "utf8");
  if (!before.includes(CURRENT)) continue;
  await writeFile(file, before.split(CURRENT).join(arg), "utf8");
  changed++;
  console.log("updated:", path.relative(ROOT, file));
}

console.log(`\n✔ ${changed} / ${visited} ملفاً استُبدل فيها الدومين بـ ${arg}`);
console.log("تذكير: أضف SITE_URL على Railway ليساوي الدومين الجديد.");
