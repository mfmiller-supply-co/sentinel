#!/usr/bin/env bash
set -euo pipefail

# One-time setup for Sentinel hands-free rolling auto-updates on Linux (user systemd).
#
# Run once on your Sentinel host:
#   curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/setup-auto-update.sh | bash
#
# What it installs:
#   - ~/.local/bin/sentinel-update
#   - ~/.config/systemd/user/sentinel-update.service
#   - ~/.config/systemd/user/sentinel-update.timer (checks every 60s via fast ETag 304)

REPO="${SENTINEL_REPO:-mfmiller-supply-co/sentinel}"
INTERVAL="${SENTINEL_UPDATE_INTERVAL:-60s}"
BIN_DIR="${HOME}/.local/bin"
UNIT_DIR="${HOME}/.config/systemd/user"

mkdir -p "$BIN_DIR" "$UNIT_DIR"

echo "==> Installing sentinel-update to ${BIN_DIR}/sentinel-update ..."
curl -fsSL "https://raw.githubusercontent.com/${REPO}/main/scripts/sentinel-update.sh" \
    -o "${BIN_DIR}/sentinel-update.new"
chmod 0755 "${BIN_DIR}/sentinel-update.new"
mv -f "${BIN_DIR}/sentinel-update.new" "${BIN_DIR}/sentinel-update"

cat > "${UNIT_DIR}/sentinel-update.service" <<EOF
[Unit]
Description=Sentinel Rolling Binary Auto-Updater
After=network-online.target

[Service]
Type=oneshot
ExecStart=${BIN_DIR}/sentinel-update
Environment=PATH=${BIN_DIR}:/usr/local/bin:/usr/bin:/bin
EOF

cat > "${UNIT_DIR}/sentinel-update.timer" <<EOF
[Unit]
Description=Check for Sentinel updates every ${INTERVAL}

[Timer]
OnBootSec=30s
OnUnitActiveSec=${INTERVAL}
RandomizedDelaySec=10s
Persistent=true

[Install]
WantedBy=timers.target
EOF

systemctl --user daemon-reload
systemctl --user enable --now sentinel-update.timer

echo "==> Auto-updater installed and timer enabled (${INTERVAL} cadence)!"
echo "==> Running initial update check now..."
"${BIN_DIR}/sentinel-update" || true
echo ""
echo "Done! From now on:"
echo "  - Every 'git push origin main' auto-builds on GitHub Actions (~2 min)"
echo "  - This host pulls & restarts automatically within ${INTERVAL} (with SHA256 check + rollback)"
echo "  - Run 'sentinel-update --force' anytime, or click Update in Settings -> System"
