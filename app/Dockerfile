# syntax=docker/dockerfile:1

# ---- web build -------------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json* ./
RUN if [ -f package-lock.json ]; then npm ci; else npm install; fi
COPY web/ ./
RUN npm run build

# ---- runtime ---------------------------------------------------------------
FROM python:3.12-slim
# GitSync initializes the vault during application startup.
RUN apt-get update \
    && apt-get install -y --no-install-recommends git \
    && git --version \
    && rm -rf /var/lib/apt/lists/*

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    PIP_NO_CACHE_DIR=1 \
    WEB_DIST=/app/web/dist

WORKDIR /app
COPY app/pyproject.toml ./
COPY app/src ./src
RUN pip install .

COPY --from=web /web/dist /app/web/dist

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

CMD ["uvicorn", "aikg.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
