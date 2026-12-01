# AGENTS.md — Sentinel Household Control Plane

> **Setting up or deploying Sentinel for a user?** Follow **[AGENT_SETUP.md](AGENT_SETUP.md)** — it contains the complete host-detection, port-configuration, Docker/systemd/macOS install, and verification playbook.

Architectural invariants, engineering conventions, and verification commands for human and AI contributors.

## Product Positioning Invariant

- **Apple Home is the primary everyday household interface.** Sentinel is the underlying control plane for infrastructure, advanced configuration, analytics, automation, diagnostics, CLI/API/MCP access, and bridging devices that lack native Apple Home / Matter support.
- Never unnecessarily proxy devices that already support native HomeKit or Matter (`AppleHomeMode::NativeDirect`); integrate independently for diagnostics/automation/configuration without becoming a mandatory intermediary.
- Every integration MUST declare explicit positioning metadata (`IntegrationDescriptor`): native Apple Home compatibility, capabilities exposed through Sentinel, capabilities published to Apple Home, vendor app dependencies, local vs. cloud execution, and feature parity/limitations.

## Architectural Invariants

1. **Inward Dependencies Only**: `sentinel-core` defines first-party domain models, resource identities, capabilities, commands, queries, events, spaces, relationships, and auth scopes. It MUST NOT depend on Diesel, Axum, Reqwest, vendor SDKs, HAP types, or `rmcp`.
2. **Canonical Command & Query Bus**: Every state mutation and operational read flows through `sentinel-application` (`CommandBus`, `CommandRegistry`, `QueryService`). The HTTP API, CLI, MCP server, HomeKit bridge, and automation engine are thin adapters over the same application layer.
3. **Diesel + SQLite Only**: Persistence uses Diesel 2.4 with bundled SQLite (`WAL` mode, `foreign_keys = ON`, `busy_timeout = 5000ms`), versioned embedded migrations, and bounded `spawn_blocking` execution. Never block Tokio executor threads with synchronous Diesel calls.
4. **Explicit Authorization Everywhere**: Every transport passes an explicit `ActorContext` with `PermissionScope` sets into `sentinel-application`. Local execution or MCP stdio does NOT bypass scope or confirmation policies.
5. **No Secret Leakage**: Provider credentials, encryption keys, HomeKit pairing secrets, and raw tokens are encrypted at rest (ChaCha20-Poly1305) and NEVER serialized into API responses, logs, diagnostics, or MCP outputs.
6. **Integration Failure Isolation**: Every integration runs inside a supervised task in `sentinel-runtime` with exponential backoff + jitter, bounded event channels, and explicit degraded health states.
7. **Media Boundary Isolation**: Native Rust handles HAP-IP signaling, TLV8, SRP-6a, Pair-Verify, encrypted HTTP sessions, RTP/SRTP key negotiation, and HDS/fMP4 framing. Codec transcoding (when required) is strictly isolated behind `sentinel_homekit::media::MediaPipeline`.
8. **Generated Frontend Contracts**: `dashboard/src/api/generated.ts` is generated from the backend OpenAPI 3.1 schema (`sentinel openapi`). Never hand-maintain duplicate backend DTOs.
9. **No Empty Placeholders**: Production navigation only exposes implemented functionality. The component/navigation lab is dev-only (`/lab`).
10. **Honest Validation Status**: Distinguish `implemented`, `simulated`, and `hardware-validated` in `docs/unifi-protect-parity.md`.

## Code Style & Conventions

### Rust
- Edition 2024, `#![forbid(unsafe_code)]` across workspace crates.
- `thiserror` for typed errors; `anyhow` at composition boundaries.
- Format with `cargo fmt`, lint with `cargo clippy --workspace --all-targets -- -D warnings`.

### TypeScript / React (`dashboard/`)
- Strict TypeScript (`strict: true`, `noUncheckedIndexedAccess: true`).
- React 19 with React Compiler (`babel-plugin-react-compiler`) enabled in Vite.
- **4-space indentation** and **semicolons** enforced by Oxfmt (`.oxfmtrc.json`).
- Linted with Oxlint (`.oxlintrc.json`).
- TanStack Query owns server state (with live WebSocket reconciliation); TanStack Router owns navigation & validated URL search params; TanStack Form owns complex forms; TanStack Table & Virtual power tables and large lists; TanStack Hotkeys (`@tanstack/react-hotkeys`) owns centralized keyboard shortcuts; React state owns ephemeral UI state. No Redux, Zustand, or external global stores.
- Drag-and-drop uses modern `@dnd-kit/react` + `@dnd-kit/helpers` with dedicated touch-safe drag handles (`touch-none` on handles only). Never use legacy `@dnd-kit/core`.
- Base UI (`@base-ui/react`) + Tailwind CSS v4 semantic custom-property tokens only. Default theme is authentic **Gruvbox Dark** (`gruvbox-dark-medium`) via the IDE Theme Engine (`dashboard/src/theme/themes.ts`).
- Mobile-first layout uses `dvh`/`svh` (never unqualified `100vh`), `viewport-fit=cover`, safe-area insets, container queries (`@container`), and never disables browser zoom.
- Outbound RSS/Atom, favicon, and opt-in app health probes run server-side through the SSRF guard in `sentinel-application`; uploaded/fetched SVGs and RSS HTML are sanitized server-side. PWA service worker (`dashboard/public/sw.js`) NEVER caches auth, tokens, privileged APIs, or camera snapshots/streams.

## Verification Commands

```bash
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace
cargo run -p sentinel-server -- openapi --output dashboard/openapi.json
pnpm --dir dashboard run generate:api
pnpm --dir dashboard run format:check
pnpm --dir dashboard run lint
pnpm --dir dashboard run typecheck
pnpm --dir dashboard run test
pnpm --dir dashboard run build
pnpm --dir dashboard run test:e2e
```
