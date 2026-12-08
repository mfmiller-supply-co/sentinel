#!/usr/bin/env bash
set -euo pipefail

# Sentinel Remote CLI + Agent Skill Installer (macOS Apple Silicon/Intel & Linux x86_64/aarch64)
# Runs on your laptop/desktop — does NOT require Sentinel server to be on this machine, and needs NO sudo!
#
# Usage:
#   curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install-cli.sh | bash
#
# Optional: pair immediately with your remote Sentinel server in the same command:
#   curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/install-cli.sh | \
#     bash -s -- --url https://sentinel.my-tailnet.ts.net --token snt_tok_...

REPO="${SENTINEL_REPO:-mfmiller-supply-co/sentinel}"
VERSION="${SENTINEL_VERSION:-latest}"
INSTALL_DIR="${SENTINEL_CLI_DIR:-$HOME/.local/bin}"
PAIR_URL=""
PAIR_TOKEN=""
SKIP_SKILL=false

while [[ $# -gt 0 ]]; do
    case "$1" in
        --url) PAIR_URL="${2:-}"; shift 2 ;;
        --token) PAIR_TOKEN="${2:-}"; shift 2 ;;
        --dir) INSTALL_DIR="${2:-}"; shift 2 ;;
        --skip-skill) SKIP_SKILL=true; shift ;;
        *) echo "Unknown argument: $1" >&2; exit 1 ;;
    esac
done

OS_RAW="$(uname -s)"
case "$OS_RAW" in
    Darwin) OS="macos" ;;
    Linux)  OS="linux" ;;
    *)
        echo "Unsupported OS '$OS_RAW'. On Windows, download sentinel-cli-windows-x86_64.zip from GitHub Releases." >&2
        exit 1
        ;;
esac

ARCH_RAW="$(uname -m)"
case "$ARCH_RAW" in
    arm64|aarch64) ARCH="aarch64" ;;
    x86_64|amd64)  ARCH="x86_64" ;;
    *)
        echo "Unsupported CPU architecture '$ARCH_RAW'." >&2
        exit 1
        ;;
esac

mkdir -p "$INSTALL_DIR"
TMP_DIR="$(mktemp -d)"
trap 'rm -rf "$TMP_DIR"' EXIT

TARBALL="sentinel-cli-${OS}-${ARCH}.tar.gz"
if [[ "$VERSION" == "latest" ]]; then
    DOWNLOAD_URL="https://github.com/${REPO}/releases/latest/download/${TARBALL}"
else
    DOWNLOAD_URL="https://github.com/${REPO}/releases/download/${VERSION}/${TARBALL}"
fi

INSTALLED=false
echo "==> Installing sentinel-cli (${OS}-${ARCH}) into ${INSTALL_DIR} ..."
if command -v curl >/dev/null 2>&1 && curl -fsSL "$DOWNLOAD_URL" -o "$TMP_DIR/$TARBALL" 2>/dev/null; then
    tar -xzf "$TMP_DIR/$TARBALL" -C "$TMP_DIR"
    if [[ -f "$TMP_DIR/sentinel-cli" ]]; then
        install -m 0755 "$TMP_DIR/sentinel-cli" "${INSTALL_DIR}/sentinel-cli"
        INSTALLED=true
    fi
fi

if [[ "$INSTALLED" != "true" ]]; then
    echo "==> Prebuilt archive not found at ${DOWNLOAD_URL}; checking local Rust toolchain to build lightweight sentinel-cli (~10s)..."
    if ! command -v cargo >/dev/null 2>&1 || ! command -v git >/dev/null 2>&1; then
        echo "ERROR: Prebuilt release archive not available yet and cargo/git are not installed." >&2
        echo "Tip: You can still connect any remote AI agent directly via Streamable HTTP MCP at <YOUR_SENTINEL_URL>/mcp or REST API!" >&2
        exit 1
    fi
    git clone --depth 1 "https://github.com/${REPO}.git" "$TMP_DIR/src"
    (cd "$TMP_DIR/src" && cargo build --release -p sentinel-cli --bin sentinel-cli)
    install -m 0755 "$TMP_DIR/src/target/release/sentinel-cli" "${INSTALL_DIR}/sentinel-cli"
fi

# Convenience symlink `sentinel` -> `sentinel-cli` if no local server binary occupies that name
if [[ ! -e "${INSTALL_DIR}/sentinel" ]]; then
    ln -sf "${INSTALL_DIR}/sentinel-cli" "${INSTALL_DIR}/sentinel"
fi

if [[ "$SKIP_SKILL" != "true" ]]; then
    echo "==> Installing Sentinel Agent Skill (SKILL.md)..."
    "${INSTALL_DIR}/sentinel-cli" skill install
fi

if [[ -n "$PAIR_URL" && -n "$PAIR_TOKEN" ]]; then
    echo "==> Pairing with remote Sentinel server at ${PAIR_URL}..."
    "${INSTALL_DIR}/sentinel-cli" auth login --url "$PAIR_URL" --token "$PAIR_TOKEN"
fi

echo ""
echo "======================================================================"
echo " sentinel-cli installed cleanly to ${INSTALL_DIR}/sentinel-cli"
echo "======================================================================"
if [[ ":$PATH:" != *":${INSTALL_DIR}:"* ]]; then
    echo " Add to your PATH (e.g. ~/.zshrc or ~/.bashrc):"
    echo "   export PATH=\"${INSTALL_DIR}:\$PATH\""
    echo ""
fi
if [[ -z "$PAIR_URL" ]]; then
    echo " Pair with your remote Sentinel server:"
    echo "   sentinel-cli auth login --url https://<your-sentinel> --token <snt_tok_...>"
    echo "   sentinel-cli resources list"
fi
echo "======================================================================"
