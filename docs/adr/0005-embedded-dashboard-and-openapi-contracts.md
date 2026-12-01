# ADR 0005: Embedded Dashboard and OpenAPI-Generated TypeScript Contracts

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

Deployment must require only a single Rust executable and its persistent data directory, while keeping frontend and backend contracts strictly synchronized.

## Decision

1. Annotate all Axum `/api/v1/*` handlers and DTOs with `utoipa`, serving `/api/v1/openapi.json` and exporting it via `hcc openapi`.
2. Generate `dashboard/src/api/generated.ts` from the exported OpenAPI schema using `openapi-typescript`, and verify contract freshness in CI.
3. Build the React 19 + TypeScript + Tailwind v4 + Base UI + TanStack dashboard into static assets (`dashboard/dist`) via Vite (Rolldown) and embed them into `hcc-api` via `rust-embed`, with SPA fallback routing for client-side TanStack Router paths.
4. In development, Vite proxies `/api` and `/mcp` to the local Rust server while preserving instant HMR.

## Consequences

- Zero Node.js runtime in production.
- Eliminates manual DTO drift between Rust and TypeScript.
