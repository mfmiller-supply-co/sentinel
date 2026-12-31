# Sentinel TV Deployment Guide (100% Pure Rust — Zero Python)

See [docs/sentinel-tv.md](../../docs/sentinel-tv.md) for the complete architecture diagram, DSP/failsafe design, API/Main Bus/AI tool reference, and hardware bring-up checklist.

## 1. Raspberry Pi 4 (`2GB`, `aarch64-unknown-linux-gnu`) — TV Node + 4K60 Kiosk

Cross-compile `sentinel-tv-node` cleanly (pure-Rust `ebur128` + `rustfft` NEON, zero C FFI for DSP):

```bash
# Install cross target (or use `cargo zigbuild` / `cross`)
rustup target add aarch64-unknown-linux-gnu
cargo zigbuild --release --target aarch64-unknown-linux-gnu -p sentinel-tv-node
```

Install on the Pi:

```bash
sudo install -m 0755 target/aarch64-unknown-linux-gnu/release/sentinel-tv-node /usr/local/bin/
sudo mkdir -p /etc/sentinel-tv /var/lib/sentinel-tv
sudo cp deploy/sentinel-tv/node.example.toml /etc/sentinel-tv/node.toml
# Create /etc/sentinel-tv/node.env with: SENTINEL_TV_TOKEN=<sentinel-device-bearer-token>
# Create /etc/sentinel-tv/kiosk.env with: SENTINEL_TV_CANVAS_URL=http://<sentinel-host>:8443/tv/<room-slug>
sudo apt-get update && sudo apt-get install -y cage cog wpewebkit-driver
sudo cp deploy/sentinel-tv/sentinel-tv-node.service deploy/sentinel-tv/sentinel-tv-kiosk.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sentinel-tv-node sentinel-tv-kiosk
```

Ensure `/boot/firmware/config.txt` enables `hdmi_enable_4kp60=1` and `dtoverlay=vc4-kms-v3d` so the Pi drives HDMI 2 at native 4K60 while the USB/I2S PCM audio tap monitors HDMI 1 upstream.

## 2. Dedicated High-Core LAN Host (`x86_64-unknown-linux-gnu`) — `sentinel-tv-infer`

Build with local `whisper-rs` enabled (zero audio ever leaves the LAN):

```bash
cargo build --release -p sentinel-tv-infer --features whisper
sudo install -m 0755 target/release/sentinel-tv-infer /usr/local/bin/
sudo cp deploy/sentinel-tv/sentinel-tv-infer.service /etc/systemd/system/
sudo systemctl daemon-reload
sudo systemctl enable --now sentinel-tv-infer
```
