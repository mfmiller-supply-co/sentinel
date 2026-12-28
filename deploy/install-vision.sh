#!/usr/bin/env bash
set -euo pipefail

# Installs & starts Sentinel's ultra-lean local ONNX vision embedder (`sentinel-vision.service`)
# as a systemd user service on Linux hosts (matching `sentinel.service` & `sentinel-matter.service`).

REPO_URL="${SENTINEL_REPO_URL:-https://github.com/mfmiller-supply-co/sentinel.git}"
INSTALL_DIR="${SENTINEL_VISION_DIR:-$HOME/.local/share/sentinel/sentinel-vision}"
CACHE_DIR="${SENTINEL_VISION_CACHE_DIR:-$HOME/.local/share/sentinel/vision/models}"
UNIT_DIR="$HOME/.config/systemd/user"

if ! command -v node >/dev/null 2>&1; then
  echo "Error: Node.js 20+ is required for sentinel-vision. Install Node.js 20+ and re-run." >&2
  exit 1
fi

NODE_MAJOR=$(node -p 'Number(process.versions.node.split(".")[0])')
if [ "$NODE_MAJOR" -lt 20 ]; then
  echo "Error: Node.js 20+ is required (found $(node -v))." >&2
  exit 1
fi

mkdir -p "$(dirname "$INSTALL_DIR")" "$CACHE_DIR" "$UNIT_DIR"

SCRIPT_SOURCE="${BASH_SOURCE[0]:-}"
SCRIPT_DIR=""
if [ -n "$SCRIPT_SOURCE" ]; then
  SCRIPT_DIR="$(cd "$(dirname "$SCRIPT_SOURCE")" && pwd)"
fi
if [ -n "$SCRIPT_DIR" ] && [ -d "$SCRIPT_DIR/../services/sentinel-vision" ]; then
  echo "Copying services/sentinel-vision from local checkout -> $INSTALL_DIR"
  rm -rf "$INSTALL_DIR/src" "$INSTALL_DIR/dist"
  mkdir -p "$INSTALL_DIR"
  cp -R "$SCRIPT_DIR/../services/sentinel-vision/package.json" \
        "$SCRIPT_DIR/../services/sentinel-vision/tsconfig.json" \
        "$SCRIPT_DIR/../services/sentinel-vision/src" \
        "$INSTALL_DIR/"
else
  TMP_DIR="$(mktemp -d)"
  trap 'rm -rf "$TMP_DIR"' EXIT
  echo "Fetching services/sentinel-vision from $REPO_URL…"
  git clone --depth 1 --filter=blob:none --sparse "$REPO_URL" "$TMP_DIR/repo"
  git -C "$TMP_DIR/repo" sparse-checkout set services/sentinel-vision
  rm -rf "$INSTALL_DIR/src" "$INSTALL_DIR/dist"
  mkdir -p "$INSTALL_DIR"
  cp -R "$TMP_DIR/repo/services/sentinel-vision/package.json" \
        "$TMP_DIR/repo/services/sentinel-vision/pnpm-workspace.yaml" \
        "$TMP_DIR/repo/services/sentinel-vision/tsconfig.json" \
        "$TMP_DIR/repo/services/sentinel-vision/src" \
        "$INSTALL_DIR/"
fi

echo "Installing dependencies & building sentinel-vision…"
cd "$INSTALL_DIR"
npm install --no-audit --no-fund
npm run build

cat >"$UNIT_DIR/sentinel-vision.service" <<EOF
[Unit]
Description=Sentinel Local ONNX Visual Recognition Embedder
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
WorkingDirectory=$INSTALL_DIR
Environment=SENTINEL_VISION_HOST=127.0.0.1
Environment=SENTINEL_VISION_PORT=5582
Environment=SENTINEL_VISION_CACHE_DIR=$CACHE_DIR
ExecStart=$(command -v node) $INSTALL_DIR/dist/index.js
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now sentinel-vision.service
sleep 3
curl -fsS http://127.0.0.1:5582/health && echo ""
echo "✓ sentinel-vision.service is live on 127.0.0.1:5582 (first model download ~23 MB runs in background)"
