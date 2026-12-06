# ─────────────────────────────────────────────
#  SaveVid — صورة جاهزة للنشر (Docker)
#  Node 22 + yt-dlp + FFmpeg + bgutil POT
# ─────────────────────────────────────────────
FROM node:22-slim

ENV DEBIAN_FRONTEND=noninteractive \
    HOST=0.0.0.0 \
    PORT=7860 \
    PYTHONUNBUFFERED=1

# FFmpeg + Python + yt-dlp + bgutil PO Token provider
RUN apt-get update \
 && apt-get install -y --no-install-recommends \
      python3 python3-pip ffmpeg ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && pip3 install --no-cache-dir --break-system-packages -U \
      "yt-dlp[default]" \
      bgutil-ytdlp-pot-provider

WORKDIR /app
COPY . .

RUN rm -rf .tmp && mkdir -p /app/.tmp && chmod -R 777 /app

EXPOSE 7860

# تحديث yt-dlp + bgutil عند كل تشغيل
CMD ["sh", "-c", "\
  pip3 install --no-cache-dir --break-system-packages -U -q yt-dlp bgutil-ytdlp-pot-provider \
    >/dev/null 2>&1 || true; \
  exec node server.mjs"]
