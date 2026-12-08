# AGENT_SETUP.md — AI Agent Installation & Configuration Playbook

> **Audience**: AI coding / ops agents (Claude Code, Antigravity, Cursor, Codex, Gemini CLI, etc.) handed this repository by a user who wants Sentinel installed, configured, or connected from their laptop.

First determine which scenario applies (or ask in one sentence if unclear):
- **Scenario A — Install & Run the Sentinel Server** (on this machine, or onto a remote Linux server over SSH): start at **Step 1**.
- **Scenario B — Connect This Laptop / Agent to an Already-Running Remote Sentinel Server** (Sentinel lives on another box like a NAS, Raspberry Pi, Proxmox host, or Docker server): jump straight to **Remote Agent Connection (No Server Box Access Needed)** below!

---

## Remote Agent Connection (When Sentinel Runs on Another Box)

If the user already has Sentinel running at `<SENTINEL_URL>` (e.g. `http://192.168.1.20:8443` or `https://sentinel.my-tailnet.ts.net`), you do **not** need SSH or access to the server machine:

1. Ask the user to mint a scoped token in Sentinel's web UI (**AI & API → Mint Scoped Token**, e.g. `observe,control`) and provide the URL + token.
2. Choose the best transport for this machine:
   - **Option 1 — Lightweight Remote CLI + Agent Skill (macOS / Linux, ~3 MB, no sudo)**:
     ```bash
     curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install-cli.sh | \
       bash -s -- --url "<SENTINEL_URL>" --token "<TOKEN>"
     ```
     This installs `sentinel-cli`, installs `SKILL.md` into `~/.agents/skills/sentinel` (plus Claude/Cursor if present), saves credentials to `~/.config/sentinel/cli.toml` (`0600`), and verifies connectivity.
   - **Option 2 — Remote Streamable HTTP MCP (Zero Local Binary)**:
     Add this to the user's MCP config (Claude Code, Cursor, Antigravity, Windsurf):
     ```json
     {
       "mcpServers": {
         "sentinel": {
           "url": "<SENTINEL_URL>/mcp",
           "headers": { "Authorization": "Bearer <TOKEN>" }
         }
       }
     }
     ```
   - **Option 3 — Zero-Install HTTP REST**:
     Read `<SENTINEL_URL>/skill.md` (served directly by Sentinel) and call `<SENTINEL_URL>/api/v1/...` with `Authorization: Bearer <TOKEN>`.
3. Verify with `sentinel-cli status` and `sentinel-cli resources list` (or `curl -fsS -H "Authorization: Bearer <TOKEN>" "<SENTINEL_URL>/api/v1/resources"`).

---

## Step 1: Detect Host Environment & Check Ports (Server Setup)

Run a quick read-only inspection first:

```bash
uname -s -m
command -v docker && docker compose version || true
command -v systemctl || true
command -v ffmpeg || true
command -v tailscale || true
# Check whether default ports 8443 (HTTP/UI) and 51827 (HomeKit) are already in use:
(ss -tlnp 2>/dev/null || lsof -nP -iTCP -sTCP:LISTEN 2>/dev/null || true) | grep -E ':(8443|51827)\b' || echo "DEFAULT_PORTS_FREE"
```

---

## Step 2: Confirm Only What Is Unspecified

If the user has not already specified them, ask concisely (in one short message) for:
1. **Deployment method** (recommend **Docker Compose** if Docker is available on Linux/NAS/macOS, or **Native Linux systemd** if on a Linux box / Proxmox LXC / Raspberry Pi without Docker).
2. **HTTP / UI port** (default `8443`, or pick another free port like `9000` if `8443` is already in use).
3. **Optional**: whether they want **Tailscale Serve HTTPS** enabled right away (needed for iPhone Face ID passkeys, Web Push notifications, and live mic doorbell talkback).

---

## Step 3: Install & Configure Sentinel

### Path A — Docker Compose (Recommended)

1. Create `.env` from `.env.example` (never commit `.env`):
   ```bash
   cp .env.example .env
   ```
2. Set the user's chosen port, timezone, and optional HomeKit settings in `.env`:
   ```dotenv
   SENTINEL_PORT=8443
   SENTINEL_BIND_HOST=0.0.0.0
   SENTINEL_HOMEKIT_ENABLED=true
   SENTINEL_HOMEKIT_BRIDGE_NAME="Sentinel Bridge"
   SENTINEL_HOMEKIT_PORT=51827
   TZ=America/New_York
   ```
3. **macOS / Windows Docker Desktop check**:
   - `compose.yaml` defaults to `network_mode: host` (ideal for Linux/Proxmox/Pi/Synology so mDNS LAN discovery and Apple HomeKit work).
   - If `uname -s` is `Darwin` (macOS) or Docker Desktop on Windows, comment out `network_mode: host` in `compose.yaml` (or create a `compose.override.yaml`) and expose `"${SENTINEL_PORT:-8443}:${SENTINEL_PORT:-8443}"` and `"${SENTINEL_HOMEKIT_PORT:-51827}:${SENTINEL_HOMEKIT_PORT:-51827}"`.
4. Start Sentinel (pulls prebuilt multi-arch `ghcr.io/mfmiller-supply-co/sentinel:latest`, or falls back to local build):
   ```bash
   docker compose pull || true
   docker compose up -d
   ```
   If the GHCR pull fails or the user wants a local source build, run `docker compose up -d --build`.

---

### Path B — Native Linux Single Binary + systemd

1. Run the installer with the user's chosen port (`SENTINEL_PORT`) and optional `SENTINEL_DATA_DIR`:
   ```bash
   SENTINEL_PORT=8443 \
   SENTINEL_HOMEKIT_PORT=51827 \
   sudo -E bash scripts/install.sh
   ```
   *(Or remotely: `SENTINEL_PORT=8443 curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install.sh | sudo -E bash`)*
2. If `ffmpeg` is missing and the user plans to connect cameras/doorbells, install it (with user approval):
   - Debian / Ubuntu / Raspberry Pi OS: `sudo apt-get update && sudo apt-get install -y ffmpeg`
   - Arch Linux: `sudo pacman -S --noconfirm ffmpeg`

---

### Path C — Local Native Run (macOS or Custom Linux Directory)

1. Build the embedded frontend + Rust binary:
   ```bash
   pnpm --dir dashboard install
   pnpm --dir dashboard run build
   cargo build --release -p sentinel-server
   ```
2. Generate a clean config file with `sentinel init`:
   ```bash
   ./target/release/sentinel init \
     --output ./sentinel.local.toml \
     --bind-host 0.0.0.0 \
     --port 8443 \
     --data-dir ./data
   ```
3. Validate and launch:
   ```bash
   ./target/release/sentinel config validate --config ./sentinel.local.toml
   ./target/release/sentinel serve --config ./sentinel.local.toml
   ```
   *(You can also override the port at runtime anytime with `--port 9000` or `SENTINEL_PORT=9000`.)*

---

## Step 4: Verify Health & Report Exact Access URLs

Replace `<PORT>` with the configured `SENTINEL_PORT`:

```bash
curl -fsS "http://127.0.0.1:<PORT>/api/v1/ready"
curl -fsS "http://127.0.0.1:<PORT>/api/v1/auth/status"
```

Expected:
- `/api/v1/ready` returns `{"status":"ready",...}`
- `/api/v1/auth/status` returns `{"setup_required":true,...}` on a fresh install.

Find the host's LAN IP (`hostname -I | awk '{print $1}'` on Linux, `ipconfig getifaddr en0` on macOS) and give the user:
1. Their exact browser URL (`http://<LAN_IP>:<PORT>`) to create their owner account and walk through the 4-step **Welcome to Sentinel** onboarding wizard.
2. Optional 1-command HTTPS setup if Tailscale is installed:
   ```bash
   tailscale serve --bg <PORT>
   ```

---

## Step 5: Optional Post-Setup Tasks an Agent Can Do on Request

- **Change the port later**:
  - Docker: edit `SENTINEL_PORT` in `.env` and run `docker compose up -d`.
  - Linux systemd: edit `bind_addr` / `port` in `/etc/sentinel/config.toml` and run `sudo systemctl restart sentinel`.
  - CLI override: `sentinel serve --port 9000` or `SENTINEL_PORT=9000 sentinel serve`.
- **Install the Sentinel Agent Skill (so ANY AI agent can immediately control the home via CLI)**:
  ```bash
  # Installs SKILL.md into ~/.agents/skills/sentinel (and Claude/Cursor if detected)
  sentinel skill install

  # Or install directly from GitHub via the standard Skills CLI:
  npx skills add mfmiller-supply-co/sentinel
  ```
- **Authenticate the CLI once for agent & terminal use**:
  ```bash
  sentinel tokens create --name "agent-cli" --agent-type "cli" --scopes "observe,control"
  sentinel auth login --url http://127.0.0.1:<PORT> --token <token>
  sentinel resources list
  ```
- **Connect Sentinel's MCP Server to the User's AI Assistant**:
  ```bash
  sentinel tokens create --name "my-agent" --agent-type "mcp" --scopes "observe,control"
  ```
  Then configure the user's MCP client to run `SENTINEL_AGENT_TOKEN=<token> sentinel mcp stdio` (or point at Streamable HTTP `/mcp`).
- **Install or Author a Custom Winamp-Style Layout Skin (Zero Code Changes)**:
  - Drop any valid `.sentinel-skin.json` file (see [skins/README.md](skins/README.md)) into `<SENTINEL_DATA_DIR>/skins/` (e.g. `/var/lib/sentinel/skins/` or a mounted `./skins:/data/skins:ro` volume). Refresh Sentinel and it appears immediately under **Appearance → Layout Skins & Community**.

---

## Hard Safety Rules for Agents

- **Never** commit `.env`, `sentinel.local.toml`, `master.key`, `*.sqlite*`, or user credentials to git.
- **Never** hardcode passwords or create an admin account without the user's explicit instruction (let the user create their own owner account in the browser UI).
- **Never** modify firewall/router rules silently; only bind to `0.0.0.0` on a trusted home LAN or `127.0.0.1` behind a reverse proxy / Tailscale Serve.
