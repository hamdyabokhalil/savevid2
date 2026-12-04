# ─────────────────────────────────────────────
#  SaveVid — صورة جاهزة للنشر (Docker)
#  Node 22 + yt-dlp + FFmpeg  |  المنفذ 7860
# ─────────────────────────────────────────────
FROM node:22-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOST=0.0.0.0 \
    PORT=7860 \
    PYTHONUNBUFFERED=1

# FFmpeg لدمج الصوت مع الفيديو واستخراج MP3 · Python لتثبيت yt-dlp
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages -U "yt-dlp[default]"

WORKDIR /app
COPY . .

# مجلد الملفات المؤقتة يجب أن يكون قابلاً للكتابة (Hugging Face Spaces يعمل بالمستخدم 1000)
RUN rm -rf .tmp && mkdir -p /app/.tmp && chmod -R 777 /app

EXPOSE 7860

# تحديث yt-dlp عند كل تشغيل حتى لا تتعطّل المنصات بعد تحديثاتها
CMD ["sh", "-c", "pip3 install --no-cache-dir --break-system-packages -U -q yt-dlp >/dev/null 2>&1 || true; exec node server.mjs"]
