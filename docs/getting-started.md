# Getting Started with Sentinel

Sentinel is a private, single-binary household control plane that runs on your own hardware — a Linux mini-PC, Raspberry Pi, Proxmox LXC/VM, Synology NAS, or Mac — with zero mandatory cloud accounts.

---

## Fastest Option: Hand Off to an AI Agent

If you use Claude Code, Antigravity, Cursor, Codex, or Gemini CLI, you can just paste:

> *"Clone https://github.com/mfmiller-supply-co/sentinel and set it up on my machine following AGENT_SETUP.md. Use port 9000 (or another free port) and verify it's running."*

See **[AGENT_SETUP.md](../AGENT_SETUP.md)** for the full agent playbook.

---

## Option 1: Docker Compose (Recommended — 2 Minutes)

Works on any Linux server, Raspberry Pi, Proxmox VM, or Synology NAS with Docker installed.

```bash
git clone https://github.com/mfmiller-supply-co/sentinel.git
cd sentinel

# Optional: set a custom port (e.g. SENTINEL_PORT=9000) and timezone
cp .env.example .env

# Start Sentinel (uses host networking so LAN discovery & Apple HomeKit work out of the box)
docker compose up -d
```

> **Note for macOS / Windows Docker Desktop users:** `network_mode: host` does not forward ports to the host on Docker Desktop. Open `compose.yaml`, comment out `network_mode: host`, and uncomment the `ports:` section (`"${SENTINEL_PORT:-8443}:${SENTINEL_PORT:-8443}"` and `"${SENTINEL_HOMEKIT_PORT:-51827}:${SENTINEL_HOMEKIT_PORT:-51827}"`).

Once started, open:
```
http://<your-server-ip>:<SENTINEL_PORT>   # default 8443
```

---

## Option 2: Native Linux Single Binary + systemd

Ideal for Debian, Ubuntu, Arch, Raspberry Pi OS, or a lightweight Proxmox LXC container:

```bash
# Default port 8443 (or set SENTINEL_PORT=9000 for a custom port)
SENTINEL_PORT=8443 curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install.sh | sudo -E bash
```

Install `ffmpeg` so live camera streams and doorbell two-way audio work:
```bash
# Debian / Ubuntu / Raspberry Pi OS
sudo apt-get update && sudo apt-get install -y ffmpeg

# Arch Linux
sudo pacman -S ffmpeg
```

Useful service commands:
```bash
sudo systemctl status sentinel
sudo journalctl -u sentinel -f
```

---

## Option 3: Run Directly on macOS / Local Dev

```bash
# Requires Rust 1.88+, Node 22+, pnpm, and ffmpeg (brew install ffmpeg)
pnpm --dir dashboard install
pnpm --dir dashboard run build
cargo run --release -p sentinel-server -- serve --bind 0.0.0.0:8443 --data-dir ./sentinel-data
```

---

## First-Run Setup (In Your Browser)

1. Open `http://<your-server-ip>:8443`.
2. **Create your Owner Account** (username & password — stored locally with Argon2id hashing).
3. The **Welcome to Sentinel** wizard will guide you through:
   - **Naming your household** and picking your **city & °F/°C** (powers local weather forecasts and offline sunrise/sunset automations).
   - **Scanning your local network** (mDNS/SSDP) for UniFi Protect, Philips Hue Bridges, Ecobee thermostats, and smart outlets.
   - **Choosing your Layout Skin** (Sentinel Studio, Winamp Classic 2.9, Command Deck HUD, Floating Dock, Field Instrument OP-1, or Cyberdeck CRT).

---

## Enable HTTPS, Remote Access, Face ID & Push Notifications

Sentinel works immediately over plain HTTP on your home LAN. To enable **Face ID / Touch ID passkeys**, **Web Push doorbell alerts**, **live microphone doorbell talkback**, and **private remote access away from home**, put Sentinel behind HTTPS.

### Easiest Setup: Tailscale Serve (1 Command, Free, Zero Port Forwarding)

On the machine running Sentinel:
```bash
tailscale serve --bg 8443
```
Tailscale automatically provisions a valid Let's Encrypt HTTPS certificate at `https://<your-machine>.<your-tailnet>.ts.net`!

### Install as an iPhone / iPad / Android App
1. Open your HTTPS Sentinel URL in Safari (iOS/iPadOS) or Chrome (Android).
2. Tap **Share → Add to Home Screen** (or **Install** in Sentinel's top bar).
3. Open your Profile → **Face ID & Push** to enroll Face ID and enable doorbell/motion notifications.

---

## Customizing Layouts & Community Skins (Zero Code!)

Open **Appearance → Layout Skins & Community** to:
- Switch between 6 built-in full-layout skins (changing sidebar, top bar, bottom dock, Winamp LCD marquee, and 3D hardware bevels).
- Click **Create Skin** to design your own layout visually and export a `.sentinel-skin.json` or share code (`sentinel-skin:v1:...`).
- Click **Install Community Skin** to load any `.sentinel-skin.json` or community catalog from an `https://` URL (like a GitHub Gist) — or drop `.json` files straight into `<SENTINEL_DATA_DIR>/skins/`.

See [skins/README.md](../skins/README.md) for the full skin schema and CSS slot reference.

---

## Environment Variables Reference

All core settings can be configured via environment variables (great for Docker & systemd) without hand-editing a TOML file:

| Variable | Default | Description |
| :--- | :--- | :--- |
| `SENTINEL_PORT` | `8443` | HTTP/WebSocket & UI port (also `--port` on `sentinel serve` / `sentinel init`, or `port` in `config.toml`) |
| `SENTINEL_GUEST_PORT` | *(disabled)* | Optional isolated Guest Portal port serving ONLY `/guest` & `/api/v1/guest/*` (404 for admin/auth/MCP) |
| `SENTINEL_BIND_HOST` | `127.0.0.1` (`0.0.0.0` in Docker) | Bind IP address (combined with `SENTINEL_PORT`) |
| `SENTINEL_BIND` / `SENTINEL_BIND_ADDR` | `127.0.0.1:8443` | Full `host:port` override (overrides `SENTINEL_BIND_HOST`) |
| `SENTINEL_DATA_DIR` | `./data` (`/data` in Docker) | Directory for SQLite DB, master key, backups, and drop-in `skins/` |
| `SENTINEL_HOMEKIT_ENABLED` | `true` | Enable built-in Apple HomeKit HAP-IP bridge |
| `SENTINEL_HOMEKIT_BRIDGE_NAME` | `Sentinel Bridge` | Name displayed in Apple Home |
| `SENTINEL_HOMEKIT_PORT` | `51827` | HomeKit HAP-IP TCP port |
| `SENTINEL_LOG_LEVEL` | `info` | `trace`, `debug`, `info`, `warn`, `error` |
| `SENTINEL_VAPID_SUBJECT` | `mailto:sentinel@localhost.invalid` | Contact URI for Web Push VAPID headers |
| `SENTINEL_HOUSE_NAS_PHOTO_ROOT` | *(unset)* | Optional read-only path to mounted NAS equipment photos |
