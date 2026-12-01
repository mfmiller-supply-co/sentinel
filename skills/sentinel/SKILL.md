---
name: sentinel
description: Control and inspect a self-hosted Sentinel smart-home hub, lights, climate/thermostats, UniFi Protect cameras & doorbells, appliances, automations, network/Guest Wi-Fi, House Operations Registry, and Winamp-style skins using the `sentinel` CLI. Use whenever the user asks to check or control home devices, adjust lights or temperature, send doorbell LCD messages or TTS announcements, capture camera snapshots, query electrical panels/manuals, manage automations, install skins, or configure/operate a Sentinel server.
---

# Sentinel CLI Agent Skill

Use the `sentinel` CLI to observe and operate the user's local-first Sentinel household control plane. All commands output structured JSON (`--compact` for single-line JSON).

## 1. Check Connection & Authentication

Before running remote commands, verify `sentinel` is installed and connected:

```bash
sentinel status
sentinel auth status
```

`sentinel` resolves connection settings in this order:
1. `--url <URL>` / `--token <TOKEN>` CLI flags
2. `SENTINEL_URL` and `SENTINEL_TOKEN` (or `SENTINEL_AGENT_TOKEN`) environment variables
3. Saved profile in `~/.config/sentinel/cli.toml` (created via `sentinel auth login`)

If not authenticated yet:
- Ask the user for their Sentinel URL and a scoped API token (minted locally via `sentinel tokens create --name "agent" --agent-type "cli" --scopes "observe,control"` or in the web UI under **AI & API**).
- Save it once with:
  ```bash
  sentinel auth login --url http://<host>:<port> --token <token>
  ```

## 2. Discover Devices & Available Commands

Resources can be addressed by **UUID or case-insensitive display name** (e.g. `"Kitchen Island"` or `"Front Door"`):

```bash
# List all devices (optional filters: --kind light|thermostat|camera|doorbell|floodlight|outlet|appliance, --search <text>)
sentinel resources list
sentinel resources list --kind light
sentinel resources get "Front Door"

# List rooms/spaces and integrations
sentinel spaces list
sentinel integrations list
sentinel integrations discover   # trigger LAN mDNS/SSDP discovery

# List every canonical command with exact JSON input schemas & required scopes
sentinel commands list
```

## 3. Common Smart-Home Operations

### Lights & Switches
```bash
sentinel lights list
sentinel lights on "Living Room" --brightness 75
sentinel lights off "Porch Light"
sentinel lights brightness "Kitchen Island" 50
sentinel lights color-temp "Bedroom" 2700 --brightness 40
sentinel lights color "Desk Lamp" --hue 30 --saturation 85 --brightness 60
sentinel lights scene "Living Room" "<scene-id>"
```

### Climate & Thermostats (Ecobee / Matter / HVAC)
```bash
sentinel climate list
sentinel climate set "Downstairs" --heat-f 70 --cool-f 74 --mode auto
sentinel climate set "Upstairs" --temp-f 68
sentinel climate mode "Downstairs" heat
sentinel climate comfort "Downstairs" sleep   # home | away | sleep
sentinel climate resume "Downstairs"          # clear hold & resume schedule
```

### Cameras, Doorbells & Floodlights (UniFi Protect)
```bash
sentinel cameras list
sentinel cameras snapshot "Front Door" --out /tmp/front-door.jpg
sentinel cameras lcd "Front Door" --text "Leave package at door" --duration-minutes 30
sentinel cameras lcd "Front Door" --preset LEAVE_PACKAGE_AT_DOOR --duration-minutes 60
sentinel cameras speak "Front Door" "Please leave the delivery by the porch." --volume 80
sentinel cameras ir "Driveway" auto           # auto | on | off | autoFilterOnly
sentinel cameras hdr "Driveway" auto          # auto | normal | off
sentinel cameras led "Driveway" off           # on | off
sentinel cameras volume "Front Door" 75
# Privileged (requires explicit user confirmation + security scope):
sentinel cameras privacy "Indoor Cam" on --yes
```

### Appliances & Smart Outlets
```bash
sentinel appliances list
sentinel appliances control "Dehumidifier" set_humidity --humidity 45
sentinel appliances control "Air Purifier" set_percentage --percentage 60
```

### Network & Guest Wi-Fi (UniFi Network)
```bash
sentinel network list
sentinel network guest-wifi "UniFi Gateway"
sentinel network toggle-wlan "UniFi Gateway" --wlan-id "<id>" --enabled true
```

### Automations, Events & Audit
```bash
sentinel automations list
sentinel automations runs --limit 15
sentinel events list --limit 25
sentinel audit list --limit 25
sentinel runtime
```

### House Operations Registry (Panels, Breakers, Equipment & Indexed PDF Manuals)
```bash
sentinel house overview
sentinel house assets --system electrical
sentinel house circuits
sentinel house documents
sentinel house search "water heater"
```

### Full-Layout Skins (Winamp-Style UI Customization)
```bash
sentinel skins list
sentinel skins install ./my-custom.sentinel-skin.json
sentinel skins install https://raw.githubusercontent.com/thesandybridge/sentinel/main/skins/index.json
```

### Generic Command Execution & Raw API Escape Hatch
For ANY canonical command or endpoint not covered by a shortcut:
```bash
# Execute any canonical command by name
sentinel commands run <command_name> --resource "<id-or-name>" --input '{"key":"value"}'

# Raw authenticated API call (just like `gh api`)
sentinel api GET /api/v1/security/posture
sentinel api POST /api/v1/automations/dry-run --body '{"automation_id":"..."}'
```

## 4. Safety Rules

- **Confirm privileged or disruptive actions** with the user before passing `--yes` to `camera.set_privacy`, `device.reboot`, `tokens revoke`, or deleting automations/resources.
- **Never print or commit** raw bearer tokens, `master.key`, `.env`, or Wi-Fi passphrases to files or logs.
- **Read before writing**: when a user names a room or device loosely (e.g. "turn down the upstairs"), run `sentinel climate list` or `sentinel resources list` first to confirm the exact resource name and current state.
