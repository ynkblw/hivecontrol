# HiveControl – web controller for Aerohive AP230
# Multi-arch: docker buildx build --platform linux/amd64,linux/arm64 .

# ---- stage 1: frontend libraries (bundled, no CDN needed at runtime).
# Architecture-independent, so it always runs natively on the build machine.
ARG BUILDPLATFORM=linux/amd64
FROM --platform=$BUILDPLATFORM node:22-alpine AS web
WORKDIR /w
RUN npm init -y >/dev/null \
 && npm install --no-audit --no-fund --loglevel=error vue@3.5 @xterm/xterm@5 @xterm/addon-fit@0.10 qrcode-generator@1.4 \
 && mkdir -p /vendor \
 && cp node_modules/vue/dist/vue.global.prod.js /vendor/ \
 && cp node_modules/@xterm/xterm/lib/xterm.js /vendor/ \
 && cp node_modules/@xterm/xterm/css/xterm.css /vendor/ \
 && cp node_modules/@xterm/addon-fit/lib/addon-fit.js /vendor/ \
 && cp node_modules/qrcode-generator/qrcode.js /vendor/

# ---- stage 2: controller
FROM python:3.12-slim
LABEL org.opencontainers.image.title="HiveControl" \
      org.opencontainers.image.description="Web controller for Aerohive AP230 access points" \
      org.opencontainers.image.licenses="NOASSERTION"
ENV PYTHONDONTWRITEBYTECODE=1 \
    PYTHONUNBUFFERED=1 \
    PYTHONWARNINGS=ignore \
    HC_DATA=/data \
    HC_PORT=8080
WORKDIR /opt/hivecontrol
COPY requirements.txt .
RUN pip install --no-cache-dir --root-user-action=ignore -r requirements.txt
COPY app ./app
COPY web ./web
COPY --from=web /vendor ./web/vendor
VOLUME /data
EXPOSE 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD python -c "import os,urllib.request;urllib.request.urlopen(f'http://127.0.0.1:{os.environ.get(\"HC_PORT\",\"8080\")}/api/setup/status',timeout=4)" || exit 1
CMD ["sh", "-c", "exec uvicorn app.main:app --host ${HC_HOST:-0.0.0.0} --port ${HC_PORT:-8080} --proxy-headers --no-access-log"]
