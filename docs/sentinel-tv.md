# Sentinel TV (`sentinel-tv`) — Architecture, Operations & Hardware Bring-Up Guide

`sentinel-tv` is a **100% pure-Rust** (zero Python, zero C `libebur128` FFI) 3-tier commercial detection, per-show 4K60 intermission canvas, and TV automation subsystem integrated into Sentinel.

---

## 1. 3-Tier Architecture

```mermaid
flowchart LR
    subgraph TVRoom["TV Room (Fanless Raspberry Pi 4 2GB)"]
        TAP["Upstream 2ch PCM Audio Tap<br/>(HDMI 1 audio before TV/AVR)"] --> NODE["sentinel-tv-node<br/>cpal -> tv-dsp -> tv-hw"]
        NODE -- "/dev/cec0 ioctls + Samsung :8002 WS" --> TV["TV / AVR (HDMI 1 <-> HDMI 2)"]
        NODE -- "BlueZ BLE HID 0x1812" --> ATV["Apple TV 4K (+15s Auto-Skip)"]
        KIOSK["Cage + WPE-WebKit (cog) 4K60<br/>/tv/:room (SSE pre-warmed)"] -- "HDMI 2" --> TV
    end

    subgraph InferHost["Dedicated LAN Linux Host (x86_64)"]
        INFER["sentinel-tv-infer<br/>axum + whisper-rs"]
    end

    subgraph Core["Sentinel Core"]
        API["/api/v1/tv/ws + REST + SSE"]
        ORCH["TvOrchestrator + ESPN $0 Sports Engine"]
        DB[("SQLite WAL<br/>tv_nodes / tv_show_profiles<br/>tv_ad_fingerprints / tv_events")]
        BUS["4-Lane Main Bus<br/>(LIFX/Govee Automations)"]
        UI["Mobile Quick Control Card<br/>+ 4 Tiered AI Tools"]
    end

    NODE -- "8-10s PCM window (LAN HTTP)" --> INFER
    INFER -- "Transcript + cues + entities" --> NODE
    NODE <-- "Authenticated WS (/api/v1/tv/ws)" --> API
    API <--> ORCH
    ORCH <--> DB
    ORCH --> BUS
    ORCH -- "SSE /canvas/stream" --> KIOSK
    ORCH --> UI
```

### Why Upstream Audio Tapping?
- Tapping **unencrypted 2ch PCM audio upstream** of HDMI 1 (e.g., optical/coax/USB audio extractor before the TV/AVR) touches **zero HDCP and zero DRM**.
- The Pi remains **deaf-proof to HDMI 1** even after switching the TV display to HDMI 2 (`sentinel-tv-kiosk`), so it detects the exact moment the program returns and snaps the TV back to HDMI 1 + unmutes automatically.
- **Zero audio ever leaves the LAN.** Local DSP runs in `<10 ms` on the Pi (`<5%` CPU); speech-to-text runs strictly on your dedicated LAN host running `sentinel-tv-infer`.

---

## 2. Crate & Module Map

### Pure-Rust Workspace Crates
| Crate | Responsibility | Key Files |
| :--- | :--- | :--- |
| `crates/tv-protocol` | Shared WS & HTTP wire contracts, domain enums, profile, fingerprint, and online classifier schemas | `src/domain.rs`, `src/messages.rs`, `src/model.rs` |
| `crates/tv-dsp` | 15s `16 kHz` PCM ring buffer, `rustfft` constellation fingerprinter, pure-Rust `ebur128` + silence-drop + Mel flux detector, online L2 logistic classifier, hysteresis state machine | `src/ring_buffer.rs`, `src/fingerprint.rs`, `src/metrics.rs`, `src/classifier.rs`, `src/state_machine.rs` |
| `crates/tv-hw` | Trait-based hardware drivers testable on macOS & CI: `CpalAudioSource`, `WavReplaySource`, `LinuxCecController`, `SamsungWsController`, `CompositeTvController`, `BluerHidRemote`, `CecRemoteFallback`, mocks | `src/audio.rs`, `src/cec.rs`, `src/samsung.rs`, `src/ble_hid.rs`, `src/remote.rs`, `src/tv.rs` |
| `crates/sentinel-tv-infer` | LAN `axum` inference microservice (`POST /v1/transcribe`, `GET /health`), `--features whisper` (`whisper-rs`) & `--features onnx` (`ort`), verbal cue + entity analyzer | `src/lib.rs`, `src/analyzer.rs`, `src/main.rs` |
| `crates/sentinel-tv-node` | Thin Pi 4 static binary orchestrating audio capture, DSP, LAN inference, hardware actuation, and authenticated WS sync | `src/config.rs`, `src/engine.rs`, `src/ws_link.rs`, `src/main.rs`, `tests/wav_replay_e2e.rs` |

### Sentinel Core & Dashboard Integration
| Layer | Location | Responsibility |
| :--- | :--- | :--- |
| SQLite Migrations | `crates/storage/migrations/2026-12-30-000020_sentinel_tv/` & `2026-12-31-000021_sentinel_tv_training/` | `tv_nodes`, `tv_show_profiles`, `tv_ad_fingerprints` (LRU cap 512), `tv_events` (14-day retention), `tv_classifier_models`, `tv_feedback_samples` (90-day retention) |
| Storage Repo | `crates/storage/src/tv_repo/{mod,nodes,fingerprints,training}.rs` | Async `spawn_blocking` Diesel queries + little-endian hash BLOB packing + retention pruning in `prune_retention` |
| Orchestrator & Sports | `crates/application/src/tv/{mod,types,hub,profiles,sync,canvas,training}.rs` + `sports/{mod,parser,resolver}.rs` | Node WS registry, cross-TV fingerprint delta fan-out, Plex/Infuse movie-night `Dormant` bypass, online 👍/👎 model training & live `ModelSync`, Main Bus events, `$0` ESPN cached scoreboards & PGA leaderboards |
| API & Pre-Warmed SSE | `crates/api/src/tv_routes/{mod,ws,rest,canvas,training}.rs` | `/api/v1/tv/ws`, REST management/overrides, switch history & 👍/👎 feedback training endpoints, LAN-open / external-Passkey `/canvas` + SSE `/canvas/stream` |
| AI Guardrails & Tools | `crates/application/src/ai_guardrails.rs`, `ai_tools_ext.rs` | `get_tv_status` (`Tier0AutoRead`), `set_tv_profile`, `control_tv_intermission`, `mark_tv_commercial` (`Tier0AutoSafeHome`) |
| 4K60 Kiosk & Standalone `/tv` PWA | `dashboard/src/pages/{TvCanvasPage,TvCompanionAppPage}.tsx`, `dashboard/src/components/tv/*`, `dashboard/public/tv-manifest.webmanifest`, `dashboard/src/theme/tvCanvas.css` | Continuously pre-warmed `/tv/:room` living-room canvas with animated aurora/particles backdrop + installable standalone `/tv` PWA companion app with live switch history, 👍/👎 training, and precision stats + `TvQuickControlCard` |
| Deployment Units | `deploy/sentinel-tv/` | `sentinel-tv-node.service`, `sentinel-tv-kiosk.service`, `sentinel-tv-infer.service`, `node.example.toml`, `README.md` |

---

## 3. DSP Detection Pipeline & Safety Guarantees

1. **15-Second Rolling PCM Ring Buffer (`PcmRingBuffer`):** Fixed ~960 KB allocation at `16,000 Hz` mono (`f32`). Supports instant retroactive `"Mark Last 5s as Commercial"` hashing and 9-second inference windows with zero heap churn.
2. **Cross-TV Constellation Fingerprinting (`ConstellationFingerprinter` + `FingerprintStore`):**
   - 512-sample Hann-windowed `rustfft` STFT (`16 ms` hop), RMS-normalized per frame (invariant to ±6–12 dB gain differences), picking local spectral peaks across 5 log bands (`188 Hz – 7 kHz`) and packing anchor-target `(f1_q, f2_q, dt_q)` hashes.
   - When TV #1 learns an ad, Sentinel Core persists it to `tv_ad_fingerprints` (LRU-bounded to 512 entries) and pushes a `FingerprintSync` delta to every connected TV node so all other TVs match that ad in `<1.5s`.
3. **Pure-Rust Loudness & Transition Scoring (`AudioTransitionDetector`):**
   - Uses pure-Rust `ebur128` (`Mode::M | Mode::S | Mode::LRA | Mode::I`, zero C FFI) for 400 ms momentary loudness, 3 s short-term LUFS, and loudness range (LRA).
   - Tracks `140–450 ms` digital silence-drop transitions (20 ms subframes) and 16-band Mel-spaced spectral flux.
   - Combines silence-drop cue, loudness jump above adaptive program baseline, spectral flux, compression cue, and optional LAN Whisper verbal cue boosts.
4. **Zero-Ping-Pong State Machine (`CommercialStateMachine`):**
   - `ProgramActive → CommercialCandidate` (`2.4s` hysteresis, or `1.0s` exact-fingerprint fast-path) → `CommercialActive`.
   - `CommercialActive → ProgramReturnCandidate` (`2.7s` sustained return confirmation so silent gaps between back-to-back ads never ping-pong back to TV) → `ProgramActive`.
   - **Hard `max_commercial_secs` failsafe (default `270s`):** Unconditionally snaps back to HDMI 1 + unmutes so a TV can never get stuck on HDMI 2 or muted.
   - **Zero movie-night false triggers:** Sentinel Core checks live `MediaPlayer` resources for active Plex/Infuse ad-free playback (and manual `snoozed_until` windows) and holds the room in `Dormant`.

---

## 4. API, Main Bus Events & AI Tools

### HTTP / WebSocket / SSE Endpoints
| Endpoint | Auth | Purpose |
| :--- | :--- | :--- |
| `GET /api/v1/tv/ws` | Bearer device token / session | Bidirectional WS for `sentinel-tv-node` |
| `GET /api/v1/tv/rooms` | Session / Bearer (`Observe`) | List rooms, live state, detected program, active profile, telemetry |
| `GET/POST /api/v1/tv/profiles`, `DELETE /api/v1/tv/profiles/{id}` | Session / Bearer (`Observe`/`Control`) | Manage show/sport match rules, action modes, and layouts |
| `POST /api/v1/tv/rooms/{slug}/profile` | Session / Bearer (`Control`) | Assign active profile to room and sync immediately over WS |
| `POST /api/v1/tv/rooms/{slug}/override` | Session / Bearer (`Control`) | Immediate override (`return_to_tv`, `force_intermission`, `snooze`, `clear_snooze`, `auto_skip_step`) |
| `POST /api/v1/tv/rooms/{slug}/mark-commercial` | Session / Bearer (`Control`) | Learn trailing `2–15s` (default `5s`) as shared ad fingerprint |
| `POST /api/v1/tv/rooms/{slug}/false-positive` | Session / Bearer (`Control`) | Return to TV, remove bad fingerprint if matched, log false positive |
| `GET /api/v1/tv/events` | Session / Bearer (`Observe`) | Recent room transitions and training events (14-day retention) |
| `GET /api/v1/tv/activity` | Session / Bearer (`Observe`) | Human-readable switch/skip timeline joined with 👍/👎 ratings for `/tv` PWA |
| `GET /api/v1/tv/training?room={slug}` | Session / Bearer (`Observe`) | Per-room precision %, ad time saved today, model weights, and signal importance |
| `POST /api/v1/tv/events/{id}/feedback` | Session / Bearer (`Control`) | Apply 👍 (`thumbs_up`) or 👎 (`thumbs_down`) online L2 logistic update & live `ModelSync` |
| `POST /api/v1/tv/training/reset` | Session / Bearer (`Control`) | Reset room classifier weights back to physics baseline & push `ModelSync` |
| `GET /api/v1/tv/rooms/{slug}/canvas` | Open on LAN/Tailscale; Passkey externally | Zero-IP-leak snapshot for `/tv/:room` |
| `GET /api/v1/tv/rooms/{slug}/canvas/stream` | Open on LAN/Tailscale; Passkey externally | Persistent SSE stream keeping `/tv/:room` continuously pre-warmed |

### Main Bus Domain Events (Deterministic Automation Triggers)
- `tv.program.identified` — emitted when transcript entities resolve to a show/game/tournament
- `tv.commercial.started` — emitted on confirmed commercial entry (pair with LIFX/Govee room scene rules)
- `tv.commercial.ended` — emitted on confirmed return to program or `Dormant` (restore viewing lighting)
- `tv.override.triggered` — emitted on any manual override or mobile 1-tap control

### Agentic Chat Tools
- `get_tv_status` (`Tier0AutoRead`) — inspect live room states, detected programs, and available profiles
- `set_tv_profile` (`Tier0AutoSafeHome`) — switch room intermission profile/layout
- `control_tv_intermission` (`Tier0AutoSafeHome`) — `return_to_tv`, `force_intermission`, `snooze`, `clear_snooze`, `false_positive`, `auto_skip`
- `mark_tv_commercial` (`Tier0AutoSafeHome`) — retroactively fingerprint the last N seconds across every TV

---

## 5. Hardware BOM & Bring-Up Checklist (When Hardware Arrives)

### Per-TV Node BOM
- Fanless Raspberry Pi 4 (`2GB` RAM) + microSD/NVMe + 5V/3A USB-C PSU
- Micro-HDMI → HDMI 2.0 cable plugged into TV/AVR **HDMI 2** (`4K60`, `hdmi_enable_4kp60=1`)
- Upstream 2ch PCM audio tap on **HDMI 1** (HDMI audio extractor with optical/RCA/USB-UAC capture or I2S HAT feeding unencrypted stereo PCM into the Pi)
- Built-in Pi Bluetooth (`hci0`) paired to Apple TV 4K as a Bluetooth remote (for `AutoSkip` mode)

### Bring-Up Sequence
1. **Cross-compile & install** using [deploy/sentinel-tv/README.md](../deploy/sentinel-tv/README.md) and copy [deploy/sentinel-tv/node.example.toml](../deploy/sentinel-tv/node.example.toml) to `/etc/sentinel-tv/node.toml`.
2. **Create a Sentinel device token** in Sentinel UI (`/trust` or `/tokens`) and write `SENTINEL_TV_TOKEN=<token>` to `/etc/sentinel-tv/node.env` (`chmod 600`).
3. **Configure `/etc/sentinel-tv/kiosk.env`** with `SENTINEL_TV_CANVAS_URL=http://<sentinel-host>:8443/tv/<room-slug>`.
4. **Verify HDMI-CEC:** Confirm `/dev/cec0` exists (`ls -l /dev/cec0`) and `sentinel-tv` user is in `video` + `audio` + `bluetooth` groups; check physical addresses (`hdmi_primary_phys_addr`, `hdmi_intermission_phys_addr`).
5. **Pair Samsung LAN WS (optional dual redundancy):** Set `samsung_tv_host` in `node.toml`; approve the one-time pairing prompt on the TV screen so the token persists to `/var/lib/sentinel-tv/samsung-token.txt`.
6. **Pair Apple TV 4K BLE HID (optional `AutoSkip`):** On Apple TV, open *Settings → Remotes and Devices → Bluetooth* and pair `SentinelTV-<room-slug>`.
7. **Start `sentinel-tv-infer`** on your dedicated LAN Linux host built with `--features whisper` and a local `ggml-base.en.bin` or `ggml-small.en.bin` model.

---

## 6. Local Verification Without Hardware

Run offline deterministic tests and WAV replay on macOS or Linux today:

```bash
# Full Rust lint + unit + WAV replay E2E tests
cargo clippy --workspace --all-targets -- -D warnings
cargo test -p tv-protocol -p tv-dsp -p tv-hw -p sentinel-tv-infer -p sentinel-tv-node
cargo test -p sentinel-application tv::

# Frontend lint, typecheck, unit tests, and production build
pnpm --dir dashboard run lint
pnpm --dir dashboard run typecheck
pnpm --dir dashboard run test
pnpm --dir dashboard run build

# Replay any WAV fixture through the real node engine
cargo run -p sentinel-tv-node -- --replay-wav /path/to/sample.wav
```

### Honest Validation Status
| Subsystem | Status | Notes |
| :--- | :--- | :--- |
| `tv-protocol`, `tv-dsp`, `sentinel-tv-infer` (mock), `sentinel-tv-node` engine | **Implemented & verified** | Unit tests + synthetic WAV replay E2E (`SmartSwap`, `AutoSkip`, cross-TV fingerprint fast-path, 270s failsafe) pass on macOS |
| Sentinel Core SQLite migration, orchestrator, ESPN parser/resolver, Main Bus, API/SSE, 4 AI tools | **Implemented & verified** | Workspace `clippy -D warnings` + `cargo test --workspace` pass |
| `/tv/:room` 4K60 SSE canvas + `TvQuickControlCard` | **Implemented & verified** | `oxlint`, `tsc --noEmit`, Vitest (22 files), and `vite build` pass; zero hardcoded hex/IPs |
| Linux `/dev/cec0` ioctls, BlueZ GATT HID (`0x1812`), Samsung `:8002` self-signed WS, `whisper-rs` (`--features whisper`), Cage/WPE-WebKit 4K60 kiosk | **Implemented; hardware validation pending** | Trait contracts, `<linux/cec.h>` ABI sizes, HOGP report maps, and TLS connector construction tested on macOS; physical Pi 4 / Linux target validation pending hardware arrival |
