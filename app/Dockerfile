# syntax=docker/dockerfile:1

# ---- web build -------------------------------------------------------------
FROM node:22-alpine AS web
WORKDIR /web
COPY web/package.json web/package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci --prefer-offline --no-audit --no-fund
COPY web/ ./
RUN npm run build

# ---- Python package --------------------------------------------------------
FROM python:3.12-slim AS backend
WORKDIR /build
ENV PIP_DISABLE_PIP_VERSION_CHECK=1
COPY app/pyproject.toml ./
# Keep the runtime dependencies, build tools and application in separate paths.
RUN --mount=type=cache,target=/root/.cache/pip python - <<'PY'
import subprocess, sys, tomllib
with open("pyproject.toml", "rb") as f:
    project = tomllib.load(f)
install = [sys.executable, "-m", "pip", "install", "--no-compile"]
subprocess.check_call([*install, "--prefix=/deps", *project["project"]["dependencies"]])
subprocess.check_call([*install, *project["build-system"]["requires"]])
PY
COPY app/src ./src
RUN --network=none python -m pip install --no-build-isolation --no-deps --no-compile --prefix=/package .

# ---- runtime ---------------------------------------------------------------
FROM python:3.12-slim
ARG GIT_ENABLED=false
RUN case "$(echo "$GIT_ENABLED" | tr '[:upper:]' '[:lower:]')" in \
      1|true|t|yes|y|on) apt-get update \
        && apt-get install -y --no-install-recommends git \
        && rm -rf /var/lib/apt/lists/* ;; \
      0|false|f|no|n|off) ;; \
      *) echo 'Invalid GIT_ENABLED value' >&2; exit 1 ;; \
    esac

ENV PYTHONUNBUFFERED=1 \
    PYTHONDONTWRITEBYTECODE=1 \
    GIT_ENABLED=${GIT_ENABLED} \
    WEB_DIST=/app/web/dist

WORKDIR /app
COPY --from=backend /deps/ /usr/local/
COPY --from=backend /package/ /usr/local/
COPY --from=web /web/dist /app/web/dist

EXPOSE 8000
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD python -c "import urllib.request; urllib.request.urlopen('http://127.0.0.1:8000/api/health', timeout=3)"

CMD ["uvicorn", "aikg.main:create_app", "--factory", "--host", "0.0.0.0", "--port", "8000", "--proxy-headers"]
