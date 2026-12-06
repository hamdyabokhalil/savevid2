# ─────────────────────────────────────────────
#  SaveVid — صورة جاهزة للنشر (Docker)
#  Node 22 + Deno + yt-dlp[default] + FFmpeg + bgutil POT
# ─────────────────────────────────────────────
FROM node:22-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOST=0.0.0.0 \
    PORT=7860 \
    PYTHONUNBUFFERED=1 \
    DENO_INSTALL=/usr/local

# 1) أدوات النظام + FFmpeg + Python
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip ffmpeg ca-certificates curl unzip \
 && rm -rf /var/lib/apt/lists/*

# 2) Deno (مطلوب لـ EJS — محرك تحديات يوتيوب)
RUN curl -fsSL https://deno.land/install.sh | sh \
 && ln -sf /usr/local/bin/deno /usr/bin/deno

# 3) yt-dlp[default] يشمل yt-dlp-ejs تلقائياً + bgutil
RUN pip3 install --no-cache-dir --break-system-packages -U \
      "yt-dlp[default]" \
      bgutil-ytdlp-pot-provider

WORKDIR /app
COPY . .

RUN rm -rf .tmp && mkdir -p /app/.tmp && chmod -R 777 /app

EXPOSE 7860

# تحديث yt-dlp + bgutil + التحقق من Deno عند كل تشغيل
CMD ["sh", "-c", "\
  pip3 install --no-cache-dir --break-system-packages -U -q \
    'yt-dlp[default]' bgutil-ytdlp-pot-provider >/dev/null 2>&1 || true; \
  echo '✔ deno:' $(deno --version 2>/dev/null | head -1 || echo 'missing'); \
  echo '✔ yt-dlp:' $(yt-dlp --version 2>/dev/null || echo 'missing'); \
  exec node server.mjs"]
