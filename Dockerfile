# One container = the built library + the demo + the fan-out server (one URL, no CORS).
# Cloud Run: see CLAUDE.md "Deploy". The key comes from Secret Manager (--set-secrets), never from this image.

# Stage 1: build the bundles (esbuild + tsc are dev dependencies; none ship at runtime)
FROM node:26-slim AS web
WORKDIR /web
COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src/ ./src/
RUN npm run build

# Stage 2: the Python server
FROM python:3.14-slim
COPY --from=ghcr.io/astral-sh/uv:latest /uv /usr/local/bin/uv
WORKDIR /srv/server
COPY server/pyproject.toml server/uv.lock ./
RUN uv sync --frozen --no-dev
COPY server/app.py ./
COPY demo/ /srv/demo/
COPY examples/ /srv/examples/
COPY --from=web /web/dist /srv/dist
ENV PORT=8080 FEED=twelvedata
# Cloud Run sends traffic to $PORT; bind 0.0.0.0 or nothing outside the container can reach it
CMD ["sh", "-c", "uv run --no-sync uvicorn app:app --host 0.0.0.0 --port ${PORT}"]
