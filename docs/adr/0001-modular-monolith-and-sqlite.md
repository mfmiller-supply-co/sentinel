# ADR 0001: Modular Monolith with Diesel and Embedded SQLite

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

Household Command Center must run reliably on modest household infrastructure (e.g., a single Debian Proxmox LXC container) with zero mandatory external services, strong transactional durability, and clean internal boundaries that scale across many integrations.

## Decision

1. Structure the backend as a **Cargo workspace modular monolith** following ports-and-adapters (`hcc-core` at the center, `hcc-application` for use cases, `hcc-storage` for persistence, `hcc-runtime` for supervision, transport crates `hcc-api`, `hcc-mcp`, `hcc-cli`, `hcc-homekit`, and integration adapters).
2. Use **Diesel 2.4 + `diesel_migrations` + bundled SQLite (`libsqlite3-sys/bundled`)** from day one.
3. Configure every SQLite connection with `PRAGMA journal_mode = WAL`, `PRAGMA foreign_keys = ON`, `PRAGMA synchronous = NORMAL`, and `PRAGMA busy_timeout = 5000`.
4. Isolate synchronous Diesel execution behind a bounded `tokio::task::spawn_blocking` worker wrapper (`DbPool::run`) backed by an `r2d2` pool so Tokio async executor threads are never blocked.
5. Separate high-volume observation/media storage policies from transactional state using explicit retention pruning rather than unbounded event sourcing.

## Consequences

- Single binary + single persistent data directory deployment.
- Strong compile-time SQL schema verification via Diesel macros.
- Write contention is serialized cleanly by SQLite WAL + short explicit transactions; if multi-node scale is ever needed, `hcc-storage` can add a PostgreSQL backend behind the same repository boundary.
