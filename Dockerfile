# Multi-stage production Dockerfile for Sentinel (supports linux/amd64 and linux/arm64)
FROM node:22-slim AS frontend
RUN corepack enable && corepack prepare pnpm@10 --activate
WORKDIR /app/dashboard
COPY dashboard/package.json dashboard/pnpm-lock.yaml* ./
RUN pnpm install --frozen-lockfile || pnpm install
COPY dashboard/ ./
RUN pnpm run build

FROM rust:slim-bookworm AS backend
WORKDIR /app
RUN apt-get update \
    && apt-get install -y --no-install-recommends pkg-config ca-certificates \
    && rm -rf /var/lib/apt/lists/*
COPY Cargo.toml Cargo.lock* ./
COPY crates ./crates
COPY skills ./skills
COPY --from=frontend /app/dashboard/dist ./dashboard/dist
RUN cargo build --release -p sentinel-server --bin sentinel -p sentinel-memory-bank --bin sentinel-memoryd

FROM debian:bookworm-slim AS runtime
RUN apt-get update \
    && apt-get install -y --no-install-recommends ca-certificates curl ffmpeg poppler-utils \
    && rm -rf /var/lib/apt/lists/* \
    && useradd --system --uid 10001 --home-dir /data --create-home sentinel \
    && mkdir -p /data/backups /data/skins \
    && chown -R sentinel:sentinel /data

COPY --from=backend /app/target/release/sentinel /usr/local/bin/sentinel
COPY --from=backend /app/target/release/sentinel-memoryd /usr/local/bin/sentinel-memoryd
COPY demo/alder_ridge_demo.stwin /opt/sentinel/demo/alder_ridge_demo.stwin
COPY demo/cameras /opt/sentinel/demo/cameras

USER sentinel
WORKDIR /data

ENV SENTINEL_DATA_DIR=/data
ENV SENTINEL_BIND_HOST=0.0.0.0
ENV SENTINEL_PORT=8443
ENV SENTINEL_LOG_FORMAT=human
ENV SENTINEL_LOG_LEVEL=info
ENV SENTINEL_DEMO_STWIN_DIR=/opt/sentinel/demo/alder_ridge_demo.stwin
ENV SENTINEL_DEMO_CAMERAS_DIR=/opt/sentinel/demo/cameras

VOLUME ["/data"]
EXPOSE 8443 51827

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD sh -c 'curl -fsS "http://127.0.0.1:${SENTINEL_PORT:-8443}/api/v1/ready" || exit 1'

ENTRYPOINT ["/usr/local/bin/sentinel"]
CMD ["serve"]
