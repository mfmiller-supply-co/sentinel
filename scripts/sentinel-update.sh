#!/usr/bin/env bash
set -euo pipefail

# Sentinel Auto-Updater
# Downloads the latest prebuilt Linux binary from GitHub Releases (default: rolling-main),
# verifies its SHA256 checksum, atomically swaps the binary, restarts systemd, and
# automatically rolls back to the previous binary if /api/v1/health fails.
#
# Usage:
#   sentinel-update [--force] [--check]
#
# Environment overrides:
#   SENTINEL_REPO           (default: mfmiller-supply-co/sentinel)
#   SENTINEL_CHANNEL        (default: rolling-main)
#   SENTINEL_BIN            (auto-detected: ~/.local/bin/sentinel or /usr/local/bin/sentinel)
#   SENTINEL_SERVICE        (default: sentinel)
#   SENTINEL_SYSTEMD_SCOPE  (auto-detected: user or system)
#   SENTINEL_HEALTH_URL     (default: http://127.0.0.1:8443/api/v1/health)

REPO="${SENTINEL_REPO:-mfmiller-supply-co/sentinel}"
CHANNEL="${SENTINEL_CHANNEL:-rolling-main}"
SERVICE="${SENTINEL_SERVICE:-sentinel}"
HEALTH_URL="${SENTINEL_HEALTH_URL:-http://127.0.0.1:8443/api/v1/health}"

FORCE=false
CHECK_ONLY=false
for arg in "$@"; do
    case "$arg" in
        --force|-f) FORCE=true ;;
        --check|-c) CHECK_ONLY=true ;;
        --help|-h)
            echo "Usage: sentinel-update [--force] [--check]"
            exit 0
            ;;
        *)
            echo "Unknown argument: $arg" >&2
            exit 2
            ;;
    esac
done

# Auto-detect systemd scope and binary path
if [[ -n "${SENTINEL_SYSTEMD_SCOPE:-}" ]]; then
    SCOPE="$SENTINEL_SYSTEMD_SCOPE"
elif [[ "$(id -u)" -eq 0 ]]; then
    SCOPE="system"
else
    SCOPE="user"
fi

if [[ -n "${SENTINEL_BIN:-}" ]]; then
    BIN_PATH="$SENTINEL_BIN"
elif [[ "$SCOPE" == "user" ]]; then
    BIN_PATH="${HOME}/.local/bin/sentinel"
else
    BIN_PATH="/usr/local/bin/sentinel"
fi

STATE_DIR="${XDG_STATE_HOME:-${HOME}/.local/state}/sentinel"
if [[ "$SCOPE" == "system" ]]; then
    STATE_DIR="/var/lib/sentinel/updater"
fi
mkdir -p "$STATE_DIR" "$(dirname "$BIN_PATH")"

LOCK_FILE="${STATE_DIR}/update.lock"
exec 9>"$LOCK_FILE"
if ! flock -n 9; then
    echo "Another sentinel-update run is already in progress."
    exit 0
fi

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
    x86_64|amd64)  ARCH="x86_64" ;;
    aarch64|arm64) ARCH="aarch64" ;;
    *)
        echo "Unsupported architecture: $ARCH_RAW" >&2
        exit 1
        ;;
esac

BASE_URL="https://github.com/${REPO}/releases/download/${CHANNEL}"
MANIFEST_URL="${BASE_URL}/latest.json"
TARBALL_NAME="sentinel-linux-${ARCH}.tar.gz"
TARBALL_URL="${BASE_URL}/${TARBALL_NAME}"
SHA_URL="${TARBALL_URL}.sha256"

TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

ETAG_FILE="${STATE_DIR}/latest.etag"
if [[ "$FORCE" != "true" && "$CHECK_ONLY" != "true" && -f "$ETAG_FILE" && -f "${STATE_DIR}/installed.sha" ]]; then
    HTTP_CODE="$(curl -sSL --connect-timeout 8 --max-time 15 \
        -H "Cache-Control: no-cache" \
        --etag-compare "$ETAG_FILE" \
        --etag-save "$TMP_DIR/latest.etag" \
        -o "$TMP_DIR/latest.json" \
        -w '%{http_code}' \
        "$MANIFEST_URL" || echo "000")"
    if [[ "$HTTP_CODE" == "304" ]]; then
        exit 0
    fi
    if [[ "$HTTP_CODE" != "200" ]]; then
        echo "Could not fetch update manifest from ${MANIFEST_URL} (HTTP ${HTTP_CODE})" >&2
        exit 1
    fi
else
    if ! curl -fsSL --connect-timeout 8 --max-time 20 \
        -H "Cache-Control: no-cache" \
        --etag-save "$TMP_DIR/latest.etag" \
        "$MANIFEST_URL" -o "$TMP_DIR/latest.json"; then
        echo "Could not fetch update manifest from ${MANIFEST_URL}" >&2
        exit 1
    fi
fi

read_json_field() {
    local field="$1"
    if command -v python3 >/dev/null 2>&1; then
        python3 -c "import json,sys; print(json.load(open(sys.argv[1])).get(sys.argv[2], ''))" "$TMP_DIR/latest.json" "$field"
    elif command -v jq >/dev/null 2>&1; then
        jq -r ".${field} // empty" "$TMP_DIR/latest.json"
    else
        sed -n "s/.*\"${field}\"[[:space:]]*:[[:space:]]*\"\([^\"]*\)\".*/\1/p" "$TMP_DIR/latest.json" | head -n 1
    fi
}

LATEST_SHA="$(read_json_field sha)"
LATEST_SHORT="$(read_json_field short_sha)"
LATEST_BUILT_AT="$(read_json_field built_at)"
LATEST_MSG="$(read_json_field commit_message)"

if [[ -z "$LATEST_SHA" ]]; then
    echo "Invalid manifest: missing sha" >&2
    exit 1
fi

INSTALLED_SHA=""
if [[ -f "${STATE_DIR}/installed.sha" ]]; then
    INSTALLED_SHA="$(tr -d '[:space:]' < "${STATE_DIR}/installed.sha")"
fi

if [[ "$CHECK_ONLY" == "true" ]]; then
    echo "channel=${CHANNEL}"
    echo "installed_sha=${INSTALLED_SHA:-unknown}"
    echo "latest_sha=${LATEST_SHA}"
    echo "latest_short=${LATEST_SHORT}"
    echo "built_at=${LATEST_BUILT_AT}"
    echo "message=${LATEST_MSG}"
    if [[ "$INSTALLED_SHA" == "$LATEST_SHA" ]]; then
        echo "status=up_to_date"
    else
        echo "status=update_available"
    fi
    exit 0
fi

if [[ "$FORCE" != "true" && -n "$INSTALLED_SHA" && "$INSTALLED_SHA" == "$LATEST_SHA" ]]; then
    if [[ -s "$TMP_DIR/latest.etag" ]]; then
        cp -f "$TMP_DIR/latest.etag" "$ETAG_FILE"
    fi
    echo "Sentinel is already up to date (${LATEST_SHORT})."
    exit 0
fi

echo "==> Updating Sentinel (${INSTALLED_SHA:0:7} -> ${LATEST_SHORT}: ${LATEST_MSG}) ..."
curl -fsSL --connect-timeout 10 --max-time 120 "$TARBALL_URL" -o "$TMP_DIR/$TARBALL_NAME"
curl -fsSL --connect-timeout 10 --max-time 20 "$SHA_URL" -o "$TMP_DIR/${TARBALL_NAME}.sha256"

(
    cd "$TMP_DIR"
    sha256sum -c "${TARBALL_NAME}.sha256"
)

tar -xzf "$TMP_DIR/$TARBALL_NAME" -C "$TMP_DIR"
if [[ ! -f "$TMP_DIR/sentinel" ]]; then
    echo "Archive did not contain expected 'sentinel' binary." >&2
    exit 1
fi

chmod 0755 "$TMP_DIR/sentinel"
if ! "$TMP_DIR/sentinel" --version >/dev/null 2>&1; then
    echo "Downloaded binary failed '--version' smoke check; aborting." >&2
    exit 1
fi

restart_service() {
    if [[ "$SCOPE" == "user" ]]; then
        systemctl --user restart "$SERVICE"
    else
        systemctl restart "$SERVICE"
    fi
}

wait_for_health() {
    for _ in $(seq 1 40); do
        if curl -fsS --max-time 2 "$HEALTH_URL" >/dev/null 2>&1; then
            return 0
        fi
        sleep 0.25
    done
    return 1
}

BACKUP_BIN="${BIN_PATH}.prev"
if [[ -f "$BIN_PATH" ]]; then
    cp -f "$BIN_PATH" "$BACKUP_BIN"
fi

install -m 0755 "$TMP_DIR/sentinel" "${BIN_PATH}.new"
mv -f "${BIN_PATH}.new" "$BIN_PATH"

echo "==> Restarting ${SERVICE} (${SCOPE}) ..."
if ! restart_service || ! wait_for_health; then
    echo "ERROR: Sentinel failed health check after update! Rolling back to previous binary..." >&2
    if [[ -f "$BACKUP_BIN" ]]; then
        mv -f "$BACKUP_BIN" "$BIN_PATH"
        restart_service || true
    fi
    exit 1
fi

printf '%s\n' "$LATEST_SHA" > "${STATE_DIR}/installed.sha"
printf '%s\n' "$LATEST_BUILT_AT" > "${STATE_DIR}/installed.built_at"
if [[ -s "$TMP_DIR/latest.etag" ]]; then
    cp -f "$TMP_DIR/latest.etag" "$ETAG_FILE"
fi
echo "==> Sentinel updated successfully to ${LATEST_SHORT} and passed health check!"
