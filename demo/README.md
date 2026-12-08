# Sentinel Public Demo Mode — Alder Ridge House

This directory contains the self-contained, zero-PII public sandbox assets for **Alder Ridge House**, an original fictional Pacific Northwest residence built in Sentinel Studio.

## What's Included

- **`alder_ridge_demo.stwin/`** — Verified `.stwin` v1.2.0 digital twin bundle (`4.6 MB`, 5 floors, 17 rooms, 70 clickable equipment assets, 22 3D MEP routes, and 4 animated seasonal events including *Santa's Roof Landing*).
- **`cameras/`** — 4 static synthetic exterior stills rendered from the Alder Ridge 3D model (`cam_doorbell.jpg`, `cam_driveway.jpg`, `cam_deck.jpg`, `cam_yard.jpg`).
- **`screenshots/`** — Verified zero-PII desktop (`1440×900`) and mobile PWA (`390×844`) screenshots captured against a live Demo Mode instance.

## Safety & Sandbox Guarantees

When `SENTINEL_DEMO_MODE=1` (or `--demo-mode`) is active:

- **Zero external network or LAN side effects**: Host LAN mDNS/UDP discovery, real camera RTSP polling, HomeKit advertising, and external MCP HTTP endpoints are disabled.
- **Zero credentials or PII**: Auto-authenticates visitors into an isolated `Alder Ridge Visitor` sandbox session with synthetic device telemetry (`alder_ridge_demo` provider).
- **Safe interactive state**: Visitors can toggle simulated Hue lights, adjust the Ecobee thermostat setpoint and mode, adjust EV charge limits, switch skins (`Sentinel Studio`, `Winamp Classic 2.9`, `Cyberdeck Terminal`, etc.), orbit the 3D Digital Twin, isolate floors, toggle 3D MEP wire runs / Wi-Fi RF heatmap / camera FOVs, open Equipment Service Pages, and play back seasonal events.
- **Read-safe guardrails**: Destructive, administrative, backup, upload, and external-integration mutations are blocked with `403 demo_mode_restricted`.

## Running Locally

### Option 1: Direct Binary (`SENTINEL_DEMO_MODE=1`)

```bash
# Build frontend & backend once
cd dashboard && pnpm install && pnpm build && cd ..
cargo build --release -p sentinel-server

# Boot the self-contained Alder Ridge House sandbox
SENTINEL_DEMO_MODE=1 ./target/release/sentinel serve \
  --bind 127.0.0.1:8443 \
  --data-dir ./tmp-demo-data
```

Open `http://127.0.0.1:8443` — no login or onboarding required.

### Option 2: Pre-Seed a Data Directory via CLI

```bash
./target/release/sentinel demo seed \
  --data-dir ./tmp-demo-data \
  --stwin-dir ./demo/alder_ridge_demo.stwin
```

### Option 3: Docker Compose

```bash
docker compose -f compose.demo.yaml up --build
```

The demo container listens on `http://localhost:8443` with `/opt/sentinel/demo` baked into the image.

### Option 4: Deploy to Railway

Deploy directly from this repository using `Dockerfile` (which bakes `/opt/sentinel/demo` into the image):

1. Create a Railway service pointing at this repository (Dockerfile builder).
2. Set service variables:
   - `SENTINEL_DEMO_MODE=1`
   - `SENTINEL_DATA_DIR=/var/lib/sentinel`
   - `SENTINEL_BIND=0.0.0.0:8443`
3. Set the service healthcheck path to `/api/v1/health` and target port `8443`.
4. Every fresh deploy boots deterministically with **Alder Ridge House** loaded.
