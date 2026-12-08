<div align="center">

<img src="dashboard/public/logo.svg" alt="Sentinel Crest" width="96" height="96" />

# **SENTINEL**

### **Self-Hosted Household Control Plane, Smart-Home Hub & House Operations Registry**

[![Rust 2024](https://img.shields.io/badge/Rust-Edition_2024-fe8019?style=flat-square&logo=rust&logoColor=white)](Cargo.toml)
[![React 19](https://img.shields.io/badge/React-19_+_TanStack_+_Zustand-83a598?style=flat-square&logo=react&logoColor=1d2021)](dashboard/package.json)
[![VoidZero](https://img.shields.io/badge/Toolchain-Vite_+_Vitest_+_Oxlint_+_Oxfmt-d3869b?style=flat-square)](dashboard/package.json)
[![SQLite WAL](https://img.shields.io/badge/Storage-Diesel_+_SQLite_WAL-b8bb26?style=flat-square&logo=sqlite&logoColor=1d2021)](crates/storage)
[![License](https://img.shields.io/badge/License-Apache_2.0-fabd2f?style=flat-square)](LICENSE)

*Single-binary. Local-first. Zero mandatory clouds. Built to run a real house.*

</div>

---

## What Is Sentinel?

**Sentinel** is a single-binary Rust + React household operating system that brings together a live **3D Digital Twin (3D House)**, zero-transcode security cameras and doorbell intercoms, local smart lighting & climate control, whole-home energy & live breaker-panel telemetry, proactive Sentinel AI & natural-language automations, Apple HomeKit bridging, a relational House Operations Registry, self-healing health monitoring & NAS backups, and an MCP server — designed to feel like a native app on iPhone, iPad, and desktop.

---

## Core Capabilities

| Surface | Highlights |
| :--- | :--- |
| **3D House Digital Twin & X-Ray Mode** | Full Three.js PBR 3D Digital Twin (`.stwin` bundles) with floor isolation, cutaway views, live astronomical sun/moon/stars & weather (3D falling snow with roof/lawn buildup, rain & reflective puddles, live ADS-B overhead flights), **interior room window glow at night**, vibrant colored LED vs. warm incandescent fixture lighting, live 3D camera presence beacons & camera-style **Event Replay** with hover clip previews and auto-play MP4 playback. Includes a **NAS-backed 3D Asset Library** (two-way Synology DSM / WebDAV / LocalMount `.glb` sync, iOS scan uploads, click-to-place, in-place model swapping, and an interactive **Move / Rotate / Scale 3D Transform Gizmo**), plus **House X-Ray Mode** for Emergency Shutoffs and glowing 3D Electrical Breaker Circuit tracing. |
| **Proactive Sentinel AI & Natural-Language Flow Studio** | Pluggable multi-provider AI engine (**Ollama, OpenAI, Anthropic, Gemini**, plus an offline local agent) with SSE streaming chat, persistent adaptive household memory, camera vision event captioning, **Natural-Language → Flow Studio Automation Compiler** (plain English → validated rules with live dry-run preview, works online or locally), and a **Proactive Household Insights** engine flagging overdue maintenance, unreachable cameras, climate/humidity drift, late-night lights left on (with 1-click fixes), and failing automations. |
| **Live Cameras & Full-Featured Doorbells** | Shared per-camera fMP4 live hub (`-c:v copy` H.264 + AAC over WebSocket) feeding Safari's hardware `ManagedMediaSource` / `MediaSource` decoder with dual-lens doorbell support, live audio, Picture-in-Picture, SWR RAM snapshot cache, and interactive timeline scrubbing + Range-streamed MP4 clips. Full **UniFi Protect Doorbell** control: OLED LCD screen messages with countdown timers & broadcast, **Neural TTS (`edge-tts`)** & **live HTTPS microphone two-way talkback** streamed via RTP, in-player intercom bar, speaker volume, scheduled screen/voice timers, and a filterable camera & intercom Event Log. |
| **Smart Lighting, Climate & Appliances** | Local **Philips Hue** (CLIP v2 HTTPS + SSE) and **LIFX LAN** with zero-lag dimmers, color temperature, adaptive circadian lighting, unified scenes, and room groups; 100% local **Ecobee** thermostat control over HomeKit HAP-IP (no Ecobee cloud required); and in-app **Devices** onboarding for **Blueair** air purifiers, **Frigidaire** dehumidifiers, **Hatch**, **Smart Life / Tuya**, **LG ThinQ**, **Bosch Home Connect**, and optional **Home Assistant**. |
| **Whole-Home Energy & House Operations Registry** | Relational equipment registry across **Electrical, HVAC, Water, Septic, and Network** systems with an interactive **2-pole Electrical Breaker Panel** showing **live per-circuit wattage & NEC load badges**, whole-home live draw & projected monthly cost, 3D X-Ray circuit deep-links, full-text indexed PDF manuals, NAS photo resolution, maintenance schedules, and lossless repeatable ZIP/JSON imports. |
| **Local Wi-Fi Presence & Smart Automations** | **UniFi Network** integration with live gateway/AP telemetry, searchable active Wi-Fi client list, topology view, and local **Who's Home** Wi-Fi presence tracking with away grace delays. Includes **One-Tap Smart Home Recipes**, built-in offline **NOAA sunrise/sunset** solar windows, per-device iOS-style **Timers**, and a deterministic rule engine + visual **Flow Studio** with dry-run testing, cooldowns, and loop prevention. |
| **Self-Healing Watchdog & Automated NAS Backups** | Built-in **Appliance Health Watchdog** monitoring SQLite WAL integrity/size, integration bridge health, NAS backup freshness, device reachability, and automation health — with 1-click **Self-Heal** (WAL checkpointing, degraded bridge re-sync, and stale backup triggers) plus encrypted automated off-box backups to **Synology DSM**, **WebDAV**, or **Local Mount**. |
| **Weather Radar, Stats & Annual Wrapped** | Live interactive NOAA/RainViewer **Weather Radar**, 24-hour household schedule timeline, energy & climate runtime analytics, and an interactive **Annual Household Wrapped** summary. |
| **Sandboxed Guest Landing Portal** | Dedicated zero-login `/guest` hospitality portal (plus optional isolated `SENTINEL_GUEST_PORT` listener that returns `404` for admin/auth/camera/MCP routes — ideal for UniFi Guest VLANs & Captive Portal redirects). Includes a network-controlled search bar, allowlisted guest room lights & clamped thermostat guardrails, curated links, house guide cards, Guest Wi-Fi QR, and Open / QR Pass / PIN access modes. |
| **Winamp-Style Full-Layout Skins** | Switch between 6 full-layout skins (**Sentinel Studio**, **Winamp Classic 2.9** with 3D hardware bevels & recessed LCD marquee, **Command Deck HUD**, **Floating Studio Dock**, **Field Instrument OP-1**, and **Cyberdeck CRT**). Built-in zero-code **Skin Studio**, `.sentinel-skin.json` & share-code export/import, remote HTTPS community catalog installer, and server `<data_dir>/skins/` drop-in folder. |
| **Installable PWA, Mobile, Apple Shortcuts & HomeKit Bridge** | Full Progressive Web App (Face ID passkeys, push notifications, Wall-Tablet View, Apple Shortcuts endpoints) plus a pure-Rust **Apple HomeKit HAP-IP Bridge** exposing non-native devices (like UniFi Protect cameras & sensors) directly into Apple Home. |
| **Personal Workspace, RSS, API, CLI & MCP** | Container-responsive personal home dashboard, SSRF-guarded RSS/Atom reader with OPML import/export, canonical REST API + OpenAPI 3.1 contract, scoped revocable agent tokens, real-time WebSocket event bus, and full **Model Context Protocol (MCP)** server (stdio + Streamable HTTP). |

---

## Supported Integrations

| Integration | Transport | Highlights |
| :--- | :--- | :--- |
| **UniFi Protect** | Local HTTPS + WebSocket + RTSPS + RTP | Live H.264+AAC video, dual-lens doorbells, timeline & clips, OLED LCD messages, Neural TTS & live mic talkback, chimes, sensors, floodlights |
| **Philips Hue & LIFX** | Local CLIP v2 HTTPS + SSE / LIFX LAN UDP | Instant brightness dimming, color/CT control, circadian adaptive lighting, rooms, zones, scenes |
| **Ecobee** | Local HomeKit HAP-IP | Thermostats, target heat/cool temps, HVAC modes, humidity & sensors (zero cloud dependency) |
| **UniFi Network** | Local Controller API | Gateways, switches, APs, live active Wi-Fi clients, topology, household Wi-Fi presence, and 1-tap **Guest Wi-Fi QR Pass** (toggle SSID & rotate password) |
| **Apple HomeKit Bridge** | Local HAP-IP + mDNS | Publishes non-HomeKit Sentinel resources into Apple Home |
| **Blueair & Frigidaire** | Native provider bridge | Air purifiers & dehumidifiers with in-app credential onboarding |
| **Smart Life / LG ThinQ / Bosch / Home Assistant** | Optional connectors | In-app setup sheets under **Devices → + Add** |

---

## Architecture

```
sentinel (single Rust binary, embedded React 19 + Tailwind v4 SPA)
├── crates/core                 Domain model, auth scopes, canonical events & errors
├── crates/storage              Diesel + bundled SQLite (WAL, mmap, 32 MB cache), ChaCha20-Poly1305 secrets
├── crates/integrations         Provider traits & local/device adapters (Hue, Ecobee HAP, UniFi Network, Appliances)
├── crates/integration-protect  UniFi Protect local API, SWR snapshot cache, clips, timeline, LCD & RTP talkback
├── crates/homekit              Pure-Rust HAP-IP bridge (SRP-6a, Ed25519, mDNS, HKSV pre-buffer)
├── crates/automation           Deterministic rule engine, offline NOAA solar windows, cooldown & loop prevention
├── crates/application          Use-case orchestration, House lossless importer, NAS & PDF indexing
├── crates/runtime              Supervised background tasks, live event bus, presence tracker & snapshot warmer
├── crates/api                  Axum HTTP/WS/SSE, zero-transcode fMP4 camera hub, Brotli/Gzip, ETag
├── crates/mcp                  MCP server (stdio + Streamable HTTP) for House & smart-home operations
├── crates/cli                  Operational CLI (config, OpenAPI export, backups, commands)
├── crates/server               Binary entrypoint (`sentinel`) wiring runtime, API, HomeKit & CLI
└── dashboard/                  React 19 + React Compiler + TanStack Router/Query/Table + Base UI
```

---

## Quickstart (Self-Hosting in 2 Minutes)

> Full walkthrough for Docker, Linux/Proxmox, macOS, custom ports, Tailscale HTTPS, and iPhone PWA: **[docs/getting-started.md](docs/getting-started.md)**

### Option A: Hand Off to Any AI Agent (Easiest!)

Clone or point Claude Code, Antigravity, Cursor, Codex, or Gemini CLI at this repo and say:

> *"Set up Sentinel from https://github.com/mfmiller-supply-co/sentinel on my machine following AGENT_SETUP.md — run it on port 9000 (or any free port) and verify it's healthy."*

Agents automatically follow **[AGENT_SETUP.md](AGENT_SETUP.md)** to detect your OS, check port conflicts, configure `.env` or `sentinel.toml`, start Sentinel, and verify `/api/v1/ready`.

### Option B: Docker Compose (Recommended)

```bash
git clone https://github.com/mfmiller-supply-co/sentinel.git
cd sentinel

# Optional: customize port (default 8443), timezone, or HomeKit bridge name
cp .env.example .env

docker compose up -d
```

Open `http://<your-server-ip>:<SENTINEL_PORT>` (default `8443`) — Sentinel walks you through creating your owner account, setting your household city/weather, scanning your LAN for devices, and picking a layout skin.

### Option C: Linux Single Binary + systemd

```bash
# Optional: pass SENTINEL_PORT=9000 to use a custom port
SENTINEL_PORT=8443 curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install.sh | sudo -E bash
```

### Option D: Local Development (with Dev Seed)

Prerequisites: Rust `1.88+`, Node.js `22+` & `pnpm`, plus `ffmpeg` for live camera streaming.

```bash
# 1. Install and build the embedded React dashboard
pnpm --dir dashboard install
pnpm --dir dashboard run build

# 2. Launch Sentinel with deterministic seed data
cargo run -p sentinel-server -- serve --dev-seed

# 3. Open Sentinel
#    http://127.0.0.1:8443
```

### Private Remote Access & HTTPS (Tailscale Serve)

For zero-port-forward HTTPS access from iPhone, iPad, or away from home — which also unlocks browser live microphone talkback and iOS **Add to Home Screen** — expose Sentinel privately to your tailnet with Tailscale Serve:

```bash
# Enable MagicDNS + HTTPS Certificates in your Tailscale Admin DNS settings, then run:
sudo tailscale serve --bg 8443
```

Sentinel automatically upgrades live event streams and H.264 camera feeds from `ws://` to `wss://` when opened over `https://<your-host>.ts.net`.

### Verification Suite

```bash
# Rust formatting, strict clippy, and workspace tests
cargo fmt --all -- --check
cargo clippy --workspace --all-targets -- -D warnings
cargo test --workspace

# Frontend formatting, typecheck, lint, unit tests, and production bundle
pnpm --dir dashboard run format:check
pnpm --dir dashboard run typecheck
pnpm --dir dashboard run lint
pnpm --dir dashboard run test
pnpm --dir dashboard run build
```

---

## Remote CLI, Agent Skill & MCP (Works From Any Machine!)

Your AI agent does **not** need to run on the same box as Sentinel. Connect from a MacBook, Linux desktop, Windows PC, or cloud IDE in three ways:

1. **Lightweight Standalone Remote CLI (`sentinel-cli`, ~3 MB, no sudo)** — macOS Apple Silicon/Intel, Linux `x86_64`/`aarch64`, and Windows `x86_64`:
   ```bash
   # One-line install + Agent Skill + remote server pairing on your laptop:
   curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install-cli.sh | \
     bash -s -- --url https://<your-sentinel> --token snt_tok_...

   # Or install skill directly from GitHub via the standard Skills CLI:
   npx skills add mfmiller-supply-co/sentinel
   ```
2. **Remote Streamable HTTP MCP (Zero Binary Needed)** — point Claude Code, Cursor, Antigravity, or Windsurf directly at `https://<your-sentinel>/mcp` with `Authorization: Bearer <snt_tok_...>`.
3. **Self-Hosted Skill Endpoint (`/skill.md`)** — every Sentinel server serves its own `https://<your-sentinel>/skill.md` and provides 1-click copyable setup snippets under **AI & API** in the web UI.

```bash
# Control lights, climate, cameras, doorbells, appliances, network & skins from anywhere
sentinel-cli lights on "Kitchen Island" --brightness 80
sentinel-cli climate set "Downstairs" --heat-f 70 --cool-f 74 --mode auto
sentinel-cli climate comfort "Downstairs" sleep
sentinel-cli cameras snapshot "Front Door" --out front.jpg
sentinel-cli cameras lcd "Front Door" --text "Leave packages at door" --duration-minutes 30
sentinel-cli cameras speak "Front Door" "Delivery welcome, thank you!" --volume 80
sentinel-cli house search "water heater"
sentinel-cli skins install https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/skins/index.json

# Execute any canonical command or raw API endpoint
sentinel-cli commands list
sentinel-cli commands run light.set_brightness --resource "Porch" --input '{"brightness":60}'
sentinel-cli api GET /api/v1/security/posture
```

---

## Documentation

- **[AI Agent Setup Playbook](AGENT_SETUP.md)** — Turnkey instructions for handing this repo to an AI agent to install & configure
- **[Getting Started Guide](docs/getting-started.md)** — 2-minute setup for Docker Compose, Linux/Proxmox, macOS, custom ports, Tailscale HTTPS & iOS PWA
- **[Skins & Community Layouts](skins/README.md)** — Zero-code Winamp-style layout schema, CSS slots & community skin catalog
- [AGENTS.md](AGENTS.md) — Architectural invariants, coding standards & verification workflow
- [House Operations Registry](docs/house-registry.md) — Schema, NAS media boundary, lossless import & MCP tools
- [Architecture Decision Records](docs/adr/) — Key design tradeoffs
- [UniFi Protect Parity Matrix](docs/unifi-protect-parity.md) — Supported Protect features & Apple Home boundaries
- [Network Requirements](docs/network-requirements.md) — VLANs, mDNS, RTSPS, TLS & reverse proxies
- [Operations & Deployment](docs/operations.md) — Systemd, Proxmox LXC, containers, backup & restore

---

## License

Licensed under the [Apache License, Version 2.0](LICENSE).
