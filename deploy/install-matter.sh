#!/usr/bin/env bash
set -euo pipefail

# Installs & starts Sentinel's local Matter 1.4 Controller sidecar (`sentinel-matter.service`)
# as a systemd user service on Linux hosts (matching `sentinel.service`).

REPO_URL="${SENTINEL_REPO_URL:-https://github.com/mfmiller-supply-co/sentinel.git}"
INSTALL_DIR="${SENTINEL_MATTER_DIR:-$HOME/.local/share/sentinel/sentinel-matter}"
STORAGE_DIR="${SENTINEL_MATTER_STORAGE_DIR:-$HOME/.local/share/sentinel/matter}"
UNIT_DIR="$HOME/.config/systemd/user"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 20+ is required for sentinel-matter. Install Node.js 20+ and re-run." >&2
  exit 1
fi

NODE_MAJOR=$(node -p 'Number(process.versions.node.split(".")[0])')
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js 20+ is required (found v$(node -v))." >&2
  exit 1
fi

mkdir -p "$(dirname "$INSTALL_DIR")" "$STORAGE_DIR" "$UNIT_DIR"

# If running inside a local checkout of sentinel, copy services/sentinel-matter directly;
# otherwise fetch only services/sentinel-matter from GitHub.
SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [ -n "$SCRIPT_SOURCE" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
fi
if [ -n "$SCRIPT_DIR" ] && [ -d "$SCRIPT_DIR/../services/sentinel-matter" ]; then
  echo "Copying services/sentinel-matter from local checkout -> $INSTALL_DIR"
  rm -rf "$INSTALL_DIR/src" "$INSTALL_DIR/dist"
  mkdir -p "$INSTALL_DIR"
  cp -R "$SCRIPT_DIR/../services/sentinel-matter/package.json" \
        "$SCRIPT_DIR/../services/sentinel-matter/tsconfig.json" \
        "$SCRIPT_DIR/../services/sentinel-matter/src" \
        "$INSTALL_DIR/"
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  echo "Fetching services/sentinel-matter from $REPO_URL…"
  git clone --depth 1 --filter=blob:none --sparse "$REPO_URL" "$TMP_DIR/repo"
  git -C "$TMP_DIR/repo" sparse-checkout set services/sentinel-matter deploy/sentinel-matter.service
  rm -rf "$INSTALL_DIR/src" "$INSTALL_DIR/dist"
  mkdir -p "$INSTALL_DIR"
  cp -R "$TMP_DIR/repo/services/sentinel-matter/package.json" \
        "$TMP_DIR/repo/services/sentinel-matter/tsconfig.json" \
        "$TMP_DIR/repo/services/sentinel-matter/src" \
        "$INSTALL_DIR/"
fi

echo "Installing dependencies & building sentinel-matter…"
cd "$INSTALL_DIR"
if command -v pnpm >/dev/null 2>&1; then
  pnpm install --prod=false
  pnpm run build
else
  npm install
  npm run build
fi

cat >"$UNIT_DIR/sentinel-matter.service" <<EOF
[Unit]
Description=Sentinel Local Matter 1.4 Controller & BLE WebSocket Bridge
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
Environment=SENTINEL_MATTER_HOST=127.0.0.1
Environment=SENTINEL_MATTER_PORT=5580
Environment=SENTINEL_MATTER_STORAGE_DIR=$STORAGE_DIR
ExecStart=$(command -v node) $INSTALL_DIR/dist/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now sentinel-matter.service
sleep 2
curl -fsS http://127.0.0.1:5580/health && echo ""
echo "✓ sentinel-matter.service is live on 127.0.0.1:5580"
