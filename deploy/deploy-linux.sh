#!/usr/bin/env bash
set -euo pipefail

# Deploy Sentinel (single native Rust binary + embedded dashboard) to a remote Linux host over SSH.
# Usage:
#   ./deploy/deploy-linux.sh <user@host> [bind_addr]
# Example:
#   ./deploy/deploy-linux.sh root@192.168.1.20 0.0.0.0:8443

TARGET="${1:-}"
BIND_ADDR="${2:-0.0.0.0:8443}"

if [[ -z "$TARGET" ]]; then
    echo "Usage: $0 <user@host> [bind_addr]" >&2
    exit 1
fi

REPO_ROOT="$(cd "$(dirname "$0")/.." && pwd)"
REMOTE_BUILD_DIR="/tmp/sentinel-build"

echo "==> [1/4] Building embedded production dashboard locally (no Node.js needed on target)..."
pnpm --dir "$REPO_ROOT/dashboard" install --frozen-lockfile || pnpm --dir "$REPO_ROOT/dashboard" install
pnpm --dir "$REPO_ROOT/dashboard" run build

echo "==> [2/4] Syncing source + embedded dashboard/dist to $TARGET:$REMOTE_BUILD_DIR..."
rsync -az --delete \
    --exclude '/target' \
    --exclude '/data' \
    --exclude '/dashboard/node_modules' \
    --exclude '/.git' \
    "$REPO_ROOT/" "$TARGET:$REMOTE_BUILD_DIR/"

echo "==> [3/4] Compiling release binary and installing systemd service on $TARGET..."
ssh "$TARGET" bash -s -- "$REMOTE_BUILD_DIR" "$BIND_ADDR" <<'REMOTE_EOF'
set -euo pipefail
BUILD_DIR="$1"
BIND_ADDR="$2"

if ! command -v cargo >/dev/null 2>&1; then
    export PATH="$HOME/.cargo/bin:$PATH"
fi
if ! command -v cargo >/dev/null 2>&1; then
    echo "ERROR: Rust/Cargo not found on target host. Install rustup or use Docker / scripts/install.sh." >&2
    exit 1
fi

cd "$BUILD_DIR"
cargo build --release -p sentinel-server

SUDO=""
if [[ "$(id -u)" -ne 0 ]]; then
    SUDO="sudo"
fi

if ! id -u sentinel >/dev/null 2>&1; then
    $SUDO useradd --system --home-dir /var/lib/sentinel --create-home --shell /usr/sbin/nologin sentinel
fi

$SUDO mkdir -p /etc/sentinel /var/lib/sentinel/backups /var/lib/sentinel/skins
$SUDO chown -R sentinel:sentinel /var/lib/sentinel
$SUDO chmod 0700 /var/lib/sentinel

if [[ ! -f /etc/sentinel/config.toml ]]; then
    $SUDO cp "$BUILD_DIR/deploy/config.example.toml" /etc/sentinel/config.toml
    $SUDO sed -i "s|bind_addr = .*|bind_addr = \"$BIND_ADDR\"|" /etc/sentinel/config.toml
    $SUDO chown root:sentinel /etc/sentinel/config.toml
    $SUDO chmod 0640 /etc/sentinel/config.toml
fi

$SUDO install -m 0755 "$BUILD_DIR/target/release/sentinel" /usr/local/bin/sentinel
$SUDO cp "$BUILD_DIR/deploy/sentinel.service" /etc/systemd/system/sentinel.service
$SUDO systemctl daemon-reload
$SUDO systemctl enable --now sentinel.service
$SUDO systemctl restart sentinel.service
REMOTE_EOF

echo "==> [4/4] Verifying Sentinel health on $TARGET..."
PORT="${BIND_ADDR##*:}"
ssh "$TARGET" "systemctl is-active sentinel.service && curl -sf http://127.0.0.1:${PORT}/api/v1/health; echo ''"
echo "Sentinel deployed cleanly to $TARGET (port ${PORT})."
