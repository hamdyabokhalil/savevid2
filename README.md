---
title: SaveVid
emoji: 🎬
colorFrom: teal
colorTo: green
sdk: docker
app_port: 7860
pinned: false
---

# SaveVid — محمّل الفيديوهات الشامل

موقع عربي/إنجليزي لتحميل الفيديوهات والصوت من منصات التواصل الاجتماعي،
بجودات 360p · 480p · 720p · 1080p · 2K · 4K وصيغ MP3.

## كيف يعمل
- **الواجهة:** `index.html` + `assets/` (صفحات عربية في الجذر، إنجليزية في `/en/`).
- **الخادم:** `server.mjs` — Node خالص بدون أي حزمة خارجية.
- **المحرّك:** yt-dlp + FFmpeg (مثبّتان داخل الصورة عبر `Dockerfile`).

## واجهات الخادم
| المسار | الوظيفة |
|---|---|
| `GET /api/health` | حالة المحرّك (`ready: true` = التحميل يعمل) |
| `GET /api/resolve?url=` | تحليل الرابط وإرجاع الجودات |
| `POST /api/job?url=&format=` | بدء تحميل مع تقدّم |
| `GET /api/job?id=` | متابعة التقدّم |
| `GET /api/file?id=` | تنزيل الملف النهائي |

## ملاحظات
- الخادم يقدّم المسارات الحرفية: الصفحة الرئيسية `/`، وصفحة منصة مثل `/youtube/index.html`.
- لتغيير الدومين في `canonical` و`sitemap` و`og:url` شغّل: `node set-domain.mjs https://your-domain.com`
- الكوكيز (اختياري) للمنصات المحمية: ضع ملف `cookies.txt` بجوار `server.mjs`.

> للاستخدام الشخصي فقط. احترم حقوق الملكية وشروط استخدام كل منصة.
