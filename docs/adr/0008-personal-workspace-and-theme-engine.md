# ADR 0008: Personal Workspace, Launcher, IDE Theme Engine & Native RSS Architecture

## Status
Accepted

## Context
Sentinel began as a household control plane and Apple Home bridge. To become a daily browser homepage and personal workspace without introducing separate services or runtimes, Sentinel must embed customizable workspaces, application/bookmark launching, an IDE-grade theme engine, and native RSS/Atom aggregation directly inside the existing Rust binary, SQLite/Diesel persistence layer, Tokio supervisor, Axum HTTP/WebSocket API, MCP server, and embedded React 19 frontend.

## Decisions
1. **Unified Single-Binary Architecture**: All launcher entities (`launcher_apps`, `launcher_workspaces`, `cached_assets`, `custom_themes`, `feed_subscriptions`, `feed_articles`, `app_health_history`) live in SQLite via Diesel migration `2026-11-28-000002_launcher_workspace`, served through existing `AppService`, `ApiState`, WebSocket `DomainEvent` bus, and `rmcp` MCP server.
2. **IDE-Grade Theme Engine (Gruvbox Dark Default)**: Default appearance is authentic `gruvbox-dark-medium` (`#282828` canvas, `#ebdbb2` text, `#fe8019` accent) backed by 35+ canonical IDE/terminal themes, semantic CSS custom properties, WCAG 2.1 AA/AAA contrast validation, flash-free `localStorage` bootstrap, custom theme storage with server-side CSS-injection rejection, and per-workspace theme overrides.
3. **React 19 + Compiler + TanStack + Modern `@dnd-kit/react`**:
   - React Compiler (`babel-plugin-react-compiler`) enabled via Vite.
   - Route-level lazy code splitting so the `/` launcher homepage never eagerly loads infrastructure administration bundles.
   - Centralized shortcuts powered by `@tanstack/react-hotkeys` with conflict detection and remapping.
   - Drag-and-drop powered exclusively by modern `@dnd-kit/react` + `@dnd-kit/helpers` (never legacy `@dnd-kit/core`), with dedicated touch-safe drag handles (`touch-none` on handles only).
   - Virtualized icon picker and RSS article list via `@tanstack/react-virtual`.
4. **Security & Privacy**:
   - Outbound RSS, favicon, and opt-in health checks use a shared SSRF guard blocking loopback, link-local, cloud metadata (`169.254.169.254`), and private RFC1918 ranges unless explicitly opted in per-item, with hop-by-hop redirect validation.
   - Uploaded and fetched SVGs are strictly sanitized via `roxmltree` and served with `Content-Security-Policy: default-src 'none'; sandbox`.
   - RSS HTML bodies are strictly sanitized server-side before persistence.
   - PWA Service Worker caches only static shell assets and immutable local icon assets—never credentials, tokens, privileged APIs, or camera snapshots/streams—and clears caches on logout.
