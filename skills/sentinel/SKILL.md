---
name: sentinel
description: Control and inspect a local or remote self-hosted Sentinel smart-home hub (lights, climate/thermostats, UniFi Protect cameras & doorbells, appliances, automations, network/Guest Wi-Fi, House Operations Registry, and Winamp-style skins) from ANY machine — even when the agent is running on a separate laptop, desktop, or cloud environment. Use whenever the user asks to check or control home devices, adjust lights or temperature, send doorbell LCD messages or TTS announcements, capture camera snapshots, query electrical panels/manuals, manage automations, install skins, or configure Sentinel.
---

# Sentinel Remote & Local Agent Skill

Sentinel runs on the user's home server, NAS, Raspberry Pi, or Docker host — **you do NOT need to be running on the same machine as Sentinel.**

Choose whichever transport is available in your environment:
1. **Remote CLI (`sentinel-cli` or `sentinel`)** — fastest, ergonomic, resolves devices by display name or UUID, saves auth in `~/.config/sentinel/cli.toml`.
2. **Streamable HTTP MCP (`$SENTINEL_URL/mcp`)** — native remote MCP over HTTP/HTTPS with `Authorization: Bearer <TOKEN>` (zero local binary needed).
3. **Zero-Install HTTP REST (`curl`)** — works from any remote laptop, container, or sandbox with zero installation.

---

## 1. Check Connection & Install Remote CLI (If Needed)

Check whether `sentinel-cli` or `sentinel` is installed locally:

```bash
CLI="$(command -v sentinel-cli || command -v sentinel || true)"
```

If neither is installed and the user is on macOS or Linux, you can install the lightweight standalone remote client (`~3 MB`, no sudo, no server components) in one command:

```bash
curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install-cli.sh | bash
```

Authenticate once against the remote Sentinel server (LAN IP like `http://192.168.1.20:8443` or Tailscale HTTPS like `https://sentinel.my-tailnet.ts.net`):

```bash
# Users can mint a scoped token in the Sentinel Web UI -> AI & API (no SSH needed!)
sentinel-cli auth login --url https://<your-sentinel> --token <snt_tok_...>
sentinel-cli status
```

`sentinel-cli` / `sentinel` resolves credentials in order:
1. `--url <URL>` / `--token <TOKEN>` flags
2. `SENTINEL_URL` and `SENTINEL_TOKEN` (or `SENTINEL_AGENT_TOKEN`) env vars
3. `~/.config/sentinel/cli.toml` (mode `0600`)

---

## 2. Operating Sentinel via `sentinel-cli` / `sentinel`

All commands output structured JSON (`--compact` for single-line JSON) and accept **UUIDs or case-insensitive display names** (e.g. `"Kitchen Island"` or `"Front Door"`). Substitute `sentinel-cli` or `sentinel` interchangeably:

### Discover Devices, Rooms & Commands
```bash
sentinel-cli resources list
sentinel-cli resources list --kind light
sentinel-cli resources get "Front Door"
sentinel-cli spaces list
sentinel-cli integrations list
sentinel-cli integrations discover
sentinel-cli commands list
```

### Lights & Switches
```bash
sentinel-cli lights list
sentinel-cli lights on "Living Room" --brightness 75
sentinel-cli lights off "Porch Light"
sentinel-cli lights brightness "Kitchen Island" 50
sentinel-cli lights color-temp "Bedroom" 2700 --brightness 40
sentinel-cli lights color "Desk Lamp" --hue 30 --saturation 85 --brightness 60
sentinel-cli lights scene "Living Room" "<scene-id>"
```

### Climate & Thermostats (Ecobee / Matter / HVAC)
```bash
sentinel-cli climate list
sentinel-cli climate set "Downstairs" --heat-f 70 --cool-f 74 --mode auto
sentinel-cli climate set "Upstairs" --temp-f 68
sentinel-cli climate mode "Downstairs" heat
sentinel-cli climate comfort "Downstairs" sleep   # home | away | sleep
sentinel-cli climate resume "Downstairs"          # clear manual hold
```

### Cameras, Doorbells & Floodlights (UniFi Protect)
```bash
sentinel-cli cameras list
sentinel-cli cameras snapshot "Front Door" --out /tmp/front-door.jpg
sentinel-cli cameras lcd "Front Door" --text "Leave package at door" --duration-minutes 30
sentinel-cli cameras lcd "Front Door" --preset LEAVE_PACKAGE_AT_DOOR --duration-minutes 60
sentinel-cli cameras speak "Front Door" "Please leave the delivery by the porch." --volume 80
sentinel-cli cameras ir "Driveway" auto           # auto | on | off | autoFilterOnly
sentinel-cli cameras hdr "Driveway" auto          # auto | normal | off
sentinel-cli cameras led "Driveway" off           # on | off
sentinel-cli cameras volume "Front Door" 75
# Privileged (confirm with user first; requires `security` scope):
sentinel-cli cameras privacy "Indoor Cam" on --yes
```

### Appliances, Network, Automations, House Registry & Skins
```bash
sentinel-cli appliances list
sentinel-cli appliances control "Dehumidifier" set_humidity --humidity 45
sentinel-cli network guest-wifi "UniFi Gateway"
sentinel-cli automations list
sentinel-cli events list --limit 25
sentinel-cli house overview
sentinel-cli house search "water heater"
sentinel-cli skins list
sentinel-cli skins install https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/skins/index.json
```

### Any Canonical Command or Raw API Endpoint
```bash
sentinel-cli commands run <command_name> --resource "<id-or-name>" --input '{"key":"value"}'
sentinel-cli api GET /api/v1/security/posture
```

---

## 3. Zero-Install Remote Fallback (Direct HTTPS / `curl` or Streamable HTTP MCP)

If you cannot install binaries in your environment, talk directly to the remote Sentinel server over HTTP/HTTPS using `SENTINEL_URL` and `SENTINEL_TOKEN`:

```bash
# List devices and available canonical commands
curl -fsS -H "Authorization: Bearer $SENTINEL_TOKEN" "$SENTINEL_URL/api/v1/resources"
curl -fsS -H "Authorization: Bearer $SENTINEL_TOKEN" "$SENTINEL_URL/api/v1/commands"

# Execute any canonical command
curl -fsS -X POST \
  -H "Authorization: Bearer $SENTINEL_TOKEN" \
  -H "Content-Type: application/json" \
  -d '{"command_name":"light.set_brightness","resource_id":"<UUID>","input":{"brightness":75}}' \
  "$SENTINEL_URL/api/v1/commands/execute"

# Download a live camera snapshot
curl -fsS -H "Authorization: Bearer $SENTINEL_TOKEN" \
  "$SENTINEL_URL/api/v1/resources/<UUID>/snapshot" -o /tmp/snap.jpg
```

For native remote MCP clients (Claude Code, Cursor, Antigravity, Windsurf), point directly at Sentinel's **Streamable HTTP MCP endpoint**:
```json
{
  "mcpServers": {
    "sentinel": {
      "url": "https://<your-sentinel>/mcp",
      "headers": {
        "Authorization": "Bearer <snt_tok_...>"
      }
    }
  }
}
```

---

## 4. Safety Rules

- **Confirm privileged or disruptive actions** with the user before passing `--yes` to `camera.set_privacy`, `device.reboot`, `tokens revoke`, or deleting automations.
- **Never print or commit** raw bearer tokens, `master.key`, `.env`, `~/.config/sentinel/cli.toml`, or Wi-Fi passphrases.
- **Read before writing**: when a user names a room or device loosely, list resources first to verify the exact device name and current state.
