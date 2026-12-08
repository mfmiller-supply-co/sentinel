#!/usr/bin/env bash
set -euo pipefail

# Sentinel Linux Installer (Debian, Ubuntu, Arch, Fedora, Raspberry Pi OS, Proxmox LXC)
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install.sh | sudo bash
#
# Optional environment overrides:
#   SENTINEL_PORT=9000             (defaults to 8443)
#   SENTINEL_BIND_HOST=0.0.0.0     (defaults to 0.0.0.0)
#   SENTINEL_BIND=0.0.0.0:9000     (optional full host:port override)
#   SENTINEL_HOMEKIT_PORT=51827    (defaults to 51827)
#   SENTINEL_VERSION=v0.1.0        (defaults to latest GitHub release)
#   SENTINEL_DATA_DIR=/var/lib/sentinel

REPO="${SENTINEL_REPO:-mfmiller-supply-co/sentinel}"
VERSION="${SENTINEL_VERSION:-latest}"
BIND_HOST="${SENTINEL_BIND_HOST:-0.0.0.0}"
PORT="${SENTINEL_PORT:-8443}"
BIND_ADDR="${SENTINEL_BIND:-${BIND_HOST}:${PORT}}"
HOMEKIT_PORT="${SENTINEL_HOMEKIT_PORT:-51827}"
DATA_DIR="${SENTINEL_DATA_DIR:-/var/lib/sentinel}"
CONFIG_DIR="/etc/sentinel"
BIN_PATH="/usr/local/bin/sentinel"

if [[ "$(uname -s)" != "Linux" ]]; then
    echo "This installer targets Linux with systemd. On macOS, use Docker Compose or build locally with Cargo." >&2
    exit 1
fi

SUDO=""
if [[ "$(id -u)" -ne 0 ]]; then
    if command -v sudo >/dev/null 2>&1; then
        SUDO="sudo"
    else
        echo "Please run as root or install sudo." >&2
        exit 1
    fi
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
    x86_64|amd64)  ARCH="x86_64" ;;
    aarch64|arm64) ARCH="aarch64" ;;
    *)
        echo "Unsupported CPU architecture: $ARCH_RAW (supported: x86_64, aarch64)" >&2
        exit 1
        ;;
esac

echo "==> Installing Sentinel ($ARCH) ..."

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TARBALL="sentinel-linux-${ARCH}.tar.gz"
if [[ "$VERSION" == "latest" ]]; then
    DOWNLOAD_URL="https://github.com/${REPO}/releases/latest/download/${TARBALL}"
else
    DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${VERSION}/${TARBALL}"
fi

DOWNLOADED=false
if command -v curl >/dev/null 2>&1; then
    echo "==> Checking prebuilt release: $DOWNLOAD_URL"
    if curl -fsSL "$DOWNLOAD_URL" -o "$TMP_DIR/$TARBALL" 2>/dev/null; then
        tar -xzf "$TMP_DIR/$TARBALL" -C "$TMP_DIR"
        if [[ -f "$TMP_DIR/sentinel" ]]; then
            $SUDO install -m 0755 "$TMP_DIR/sentinel" "$BIN_PATH"
            DOWNLOADED=true
            echo "==> Installed prebuilt binary to $BIN_PATH"
        fi
    fi
fi

if [[ "$DOWNLOADED" != "true" ]]; then
    echo "==> Prebuilt release archive not available yet; checking local Rust + Node toolchain to build from source..."
    if ! command -v cargo >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1 || ! command -v git >/dev/null 2>&1; then
        echo "" >&2
        echo "No prebuilt release tarball was found at $DOWNLOAD_URL and source build tools (git, cargo, pnpm) are not all installed." >&2
        echo "Recommended options:" >&2
        echo "  1. Run with Docker Compose:  git clone https://github.com/${REPO}.git && cd sentinel && docker compose up -d --build" >&2
        echo "  2. Or install Rust (rustup.rs) + Node 22 + pnpm, then re-run this script." >&2
        exit 1
    fi
    git clone --depth 1 "https://github.com/${REPO}.git" "$TMP_DIR/src"
    pnpm --dir "$TMP_DIR/src/dashboard" install --frozen-lockfile || pnpm --dir "$TMP_DIR/src/dashboard" install
    pnpm --dir "$TMP_DIR/src/dashboard" run build
    (cd "$TMP_DIR/src" && cargo build --release -p sentinel-server)
    $SUDO install -m 0755 "$TMP_DIR/src/target/release/sentinel" "$BIN_PATH"
fi

if ! id -u sentinel >/dev/null 2>&1; then
    $SUDO useradd --system --home-dir "$DATA_DIR" --create-home --shell /usr/sbin/nologin sentinel
fi

$SUDO mkdir -p "$CONFIG_DIR" "$DATA_DIR/backups" "$DATA_DIR/skins"
$SUDO chown -R sentinel:sentinel "$DATA_DIR"
$SUDO chmod 0700 "$DATA_DIR"

if [[ ! -f "$CONFIG_DIR/config.toml" ]]; then
    cat <<EOF | $SUDO tee "$CONFIG_DIR/config.toml" >/dev/null
# Sentinel Household Control Plane Configuration

[server]
bind_addr = "${BIND_ADDR}"
port = ${BIND_ADDR##*:}
data_dir = "${DATA_DIR}"
log_format = "human"
log_level = "info"

[storage]
database_path = "${DATA_DIR}/sentinel.sqlite"
max_pool_size = 8
busy_timeout_ms = 5000
event_retention_days = 30
audit_retention_days = 180

[security]
master_key_file = "${DATA_DIR}/master.key"
session_ttl_hours = 720
max_concurrent_requests = 128

[homekit]
enabled = true
bridge_name = "Sentinel Bridge"
port = ${HOMEKIT_PORT}
mdns_enabled = true
ffmpeg_path = "ffmpeg"

[mcp]
streamable_http_enabled = true
EOF
    $SUDO chown root:sentinel "$CONFIG_DIR/config.toml"
    $SUDO chmod 0640 "$CONFIG_DIR/config.toml"
fi

cat <<EOF | $SUDO tee /etc/systemd/system/sentinel.service >/dev/null
[Unit]
Description=Sentinel Household Control Plane
Documentation=https://github.com/${REPO}
After=network-online.target
Wants=network-online.target

[Service]
Type=simple
User=sentinel
Group=sentinel
ExecStart=${BIN_PATH} serve --config ${CONFIG_DIR}/config.toml
Restart=on-failure
RestartSec=5s
TimeoutStopSec=30s

NoNewPrivileges=true
ProtectSystem=strict
ProtectHome=true
PrivateTmp=true
ReadWritePaths=${DATA_DIR}
CapabilityBoundingSet=
AmbientCapabilities=
MemoryMax=512M

[Install]
WantedBy=multi-user.target
EOF

$SUDO systemctl daemon-reload
$SUDO systemctl enable --now sentinel.service
$SUDO systemctl restart sentinel.service

PORT="${BIND_ADDR##*:}"
LAN_IP="$(hostname -I 2>/dev/null | awk '{print $1}' || true)"
LAN_IP="${LAN_IP:-127.0.0.1}"

echo ""
echo "======================================================================"
echo " Sentinel is installed and running!"
echo "======================================================================"
echo " Open in your browser to finish setup:"
echo "   http://${LAN_IP}:${PORT}"
echo ""
if ! command -v ffmpeg >/dev/null 2>&1; then
    echo " Note: 'ffmpeg' was not found. Install ffmpeg to enable live camera"
    echo "       streaming and two-way doorbell audio (e.g. apt install ffmpeg)."
    echo ""
fi
echo " Optional: for HTTPS + iPhone Face ID + Push Notifications via Tailscale:"
echo "   tailscale serve --bg ${PORT}"
echo "======================================================================"
