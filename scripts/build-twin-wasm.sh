#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
OUT_DIR="${ROOT_DIR}/dashboard/public/wasm"
mkdir -p "${OUT_DIR}"

cargo build \
    --manifest-path "${ROOT_DIR}/crates/twin-wasm/Cargo.toml" \
    --target wasm32-unknown-unknown \
    --release

WASM_SRC="${ROOT_DIR}/crates/twin-wasm/target/wasm32-unknown-unknown/release/sentinel_twin_wasm.wasm"
cp "${WASM_SRC}" "${OUT_DIR}/sentinel_twin_wasm.wasm"

ls -lh "${OUT_DIR}/sentinel_twin_wasm.wasm"
