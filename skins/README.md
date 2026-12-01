# Sentinel Skins & Layouts

Sentinel brings back classic Winamp-era UI customization: anyone can transform the entire application shell, surface material, chrome, backdrop texture, palette, and layout geometry **without touching the codebase or pushing to git**.

## 3 Zero-Code Ways to Install a Skin

1. **In-App Skin Studio & Share Codes**
   - Open **Appearance → Layout Skins** in Sentinel.
   - Click **Create Skin** (or **Remix** any built-in skin) to customize layout topology, surface chrome, headers, backdrop patterns, and optional sandboxed CSS.
   - Click **Copy Share Code** (`sentinel-skin:v1:...`) or **Download `.sentinel-skin.json`** to send your layout to friends or family.
2. **Install from Any HTTPS URL (GitHub Gist / Raw Repo / Personal Site)**
   - Host your `.sentinel-skin.json` (or a multi-skin catalog `{ "skins": [...] }`) anywhere over HTTPS (e.g. a GitHub Gist raw URL).
   - Open **Appearance → Install Community Skin**, paste the URL, and click **Fetch**.
3. **Server Drop-In Folder**
   - Drop any `.json` skin file into `<SENTINEL_DATA_DIR>/skins/` (e.g. `/var/lib/sentinel/skins/` or `/data/skins/` in Docker).
   - Refresh Sentinel — it loads automatically with zero restart or rebuild.

## Skin Schema (`schema_version: 1`)

```json
{
  "schema_version": 1,
  "id": "my-custom-skin",
  "name": "My Custom Skin",
  "author": "Your Name",
  "version": "1.0.0",
  "description": "Short summary of your layout.",
  "tags": ["dock", "retro"],
  "baseMode": "dark",
  "layout": {
    "shell": "sidebar | sidebar-right | topbar | dock-bottom | compact-strip",
    "header": "floating-pill | full-bar | lcd-marquee | minimal",
    "surface": "glass | bevel | brutalist | flat-paper | neon-crt",
    "contentWidth": "compact | wide | full",
    "pattern": "dot-matrix | grid | blueprint | scanlines | aura | none",
    "radiusScale": "none | xs | sm | md | lg",
    "density": "compact | comfortable | spacious",
    "showTicker": false
  },
  "palette": {
    "bgCanvas": "#191c22",
    "bgSurface": "#262b35",
    "accent": "#00e65b"
  },
  "customCss": "[data-skin-slot=\"dock\"] { border-width: 2px; }"
}
```

### Documented CSS Skin Slots

Community `customCss` is automatically sanitized (`@import`, external `url(http...)`, and script expressions are stripped) and can target any stable Sentinel slot:

- `[data-skin-slot="shell"]` — Root app flex container
- `[data-skin-slot="sidebar"]` — Left or right navigation sidebar
- `[data-skin-slot="topbar"]` — Horizontal top navigation bar
- `[data-skin-slot="dock"]` — Centered floating desktop bottom dock
- `[data-skin-slot="lcd"]` — Recessed digital telemetry marquee
- `[data-skin-slot="main"]` & `[data-skin-slot="main-inner"]` — Main scrollable workspace area
- `.sentinel-surface-card` & `.sentinel-glass-bar` — Cards and elevated chrome surfaces
