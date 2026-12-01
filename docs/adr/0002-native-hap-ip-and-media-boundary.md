# ADR 0002: Native Rust HAP-IP Core with Isolated Media Boundary

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

Apple HomeKit requires mDNS discovery (`_hap._tcp.local.`), TLV8 encoding, SRP-6a-3072 Pair-Setup, X25519/Ed25519 Pair-Verify, ChaCha20-Poly1305 encrypted HTTP session framing, accessory/service/characteristic GATT-like JSON APIs, camera RTP/SRTP stream negotiation, two-way audio, and HomeKit Secure Video (HDS + fMP4).

Existing Rust crates (`hap-rs`) lack maintained support for camera RTP/SRTP negotiation and HomeKit Secure Video (HDS), and lag behind current Tokio/RustCrypto versions.

## Decision

1. Implement the **HAP-IP protocol natively in `hcc-homekit`** using audited pure-Rust cryptography (`ed25519-dalek`, `x25519-dalek`, `chacha20poly1305`, `hkdf`, `sha2`, `num-bigint`) and `mdns-sd` for Bonjour advertisement.
2. Persist bridge identity keys, pairing controllers, setup code/PIN, configuration number (`c#`), and stable AID/IID allocations in SQLite via `hcc-storage`.
3. Isolate media transport and codec handling behind `hcc_homekit::media::MediaPipeline`:
   - Prefer direct H.264/AAC passthrough and native Rust SRTP/fMP4 framing where stream parameters are already HomeKit-compatible.
   - Delegate codec transcoding (e.g., HEVC/AV1 to H.264, Opus/AAC-ELD audio for two-way talkback) to an isolated, supervised `ffmpeg` process adapter when required, rather than linking C codec libraries into the core daemon.
4. Apple Home is strictly an external consumer: selective publication maps `hcc-core` resources to HomeKit accessories without letting HAP semantics dictate the domain model.

## Consequences

- Zero Node.js or Python runtime dependencies.
- Full control over HAP pairing state, characteristic ID stability, camera streaming negotiation, and HDS fragment delivery.
- Requires real Apple Home Hub (HomePod / Apple TV) + iOS Home app hardware acceptance testing before marking camera streaming and HKSV as `hardware-validated`.
