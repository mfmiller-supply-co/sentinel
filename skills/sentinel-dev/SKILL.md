---
name: sentinel-dev
description: Build, develop, test, and maintain the Sentinel codebase — the single-binary Rust 2024 + React 19 local-first household control plane, OpenAPI contract pipeline, Diesel SQLite WAL storage, and Vite dashboard (mfmiller-supply-co/sentinel). For operating or controlling a running Sentinel hub, use the sibling sentinel skill.
---

# Sentinel Contributor & Build Skill (`mfmiller-supply-co/sentinel`)

Use this skill when developing or testing the Sentinel repository itself (for controlling a deployed Sentinel hub via CLI/MCP/REST, use `skills/sentinel/SKILL.md`).

## Workspace Architecture

12 Rust workspace crates under `crates/` + Vite/React 19 SPA under `dashboard/`:

- `crates/core` — Domain types, entities, invariants (inward-only, zero I/O)
- `crates/storage` — Diesel + bundled SQLite WAL persistence and migrations
- `crates/integrations` / `crates/integration-protect` — Local LAN device & UniFi Protect adapters
- `crates/homekit` — Apple HomeKit bridge
- `crates/automation` — Natural-language & rule-based Flow Studio engine
- `crates/application` / `crates/runtime` — Use cases, schedulers, camera fMP4 hub, health monitors
- `crates/api` — Axum HTTP/WS API + OpenAPI generation
- `crates/mcp` — Streamable HTTP & stdio MCP server
- `crates/cli` / `crates/server` — Standalone CLI & single-binary server (`sentinel-server`)

## Verified Commands (`Makefile`)

```bash
# Local dev with seeded Alder Ridge House fixture
make dev-backend          # cargo run -p sentinel-server -- serve --dev-seed
make dev-frontend         # pnpm --dir dashboard run dev

# Regenerate OpenAPI spec & typed TypeScript client after API edits
make contracts            # sentinel-server openapi -> pnpm --dir dashboard run generate:api

# Full verification gate
make ci                   # fmt-check + lint (clippy -D warnings, oxlint, tsc) + tests + build
make test-rust            # cargo test --workspace
make test-frontend        # pnpm --dir dashboard run test
make e2e                  # pnpm --dir dashboard run test:e2e
```

## Working Rules & Invariants

1. **API-first contracts:** Whenever modifying routes or DTOs in `crates/api`, run `make contracts` so `dashboard/openapi.json` and generated TypeScript bindings stay in sync.
2. **Rust Edition 2024 discipline:** Preserve `Cargo.lock`, avoid `unwrap()` in runtime paths, and pass `cargo clippy --workspace --all-targets -- -D warnings`.
3. **Zero-PII demos:** Never commit real household addresses, personal camera snapshots, RFC 1918 LAN IPs, or credentials. Validate demos against `--dev-seed` / `compose.demo.yaml`.
4. **Dashboard performance:** Avoid `backdrop-filter` on repeated cards or over Three.js `<canvas>` viewports; keep `dashboard/` formatted with Oxfmt and linted with Oxlint.
