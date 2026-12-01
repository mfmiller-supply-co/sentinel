# Sentinel Threat Model & Recovery Playbook

Sentinel operates as the trusted household application control plane. This document defines the threat model, trust boundaries, mitigations, and recovery procedures.

## 1. Trusted Computing Base (TCB)

- **Core TCB**: `sentinel` binary (`sentinel-core`, `sentinel-application`, `sentinel-storage`, `sentinel-api`, `sentinel-homekit`, `sentinel-mcp`, `sentinel-runtime`), the SQLite database file, and the separately protected 32-byte ChaCha20-Poly1305 master key (`master.key` / `SENTINEL_MASTER_KEY`).
- **Explicitly Untrusted Inputs**: Device names, firmware strings, integration HTTP/WebSocket payloads, mDNS/SSDP discovery announcements, external API callers, and local or remote AI agents (MCP).

## 2. Threat Scenarios & Mitigations

| Threat | Impact | Architectural Mitigation |
| --- | --- | --- |
| **Compromised IoT Device** | Spoofed events, lateral LAN movement, command loop storms | VLAN segmentation (router/firewall enforced), `TrustState::Quarantined` / `Revoked` blocks control & HomeKit publication, automation `max_chain_depth` + cooldown + debounce prevent loops, bounded event channels isolate floods. |
| **Malicious / Corrupted Integration Response** | Credential theft, crash/OOM, unauthorized cross-integration control | Integration-scoped encrypted credentials; bounded queues & supervision prevent crashes; strict inward dependency boundary prevents vendor DTO leakage; future untrusted integrations execute in separate OS-sandboxed worker processes (systemd/seccomp/namespaces) rather than relying solely on Rust modules. |
| **Stolen Database Backup** | Exposure of UniFi Protect API keys or HomeKit Ed25519 identity seeds | All secrets encrypted at rest with ChaCha20-Poly1305 using an externally stored master key; raw secrets are never serialized to API, WS, MCP, logs, or UI. |
| **Compromised / Prompt-Injected AI Agent** | Unlocking doors, disabling cameras, wiping automations | Default-deny scoped revocable tokens (`observe`, `control`, `security`, `admin`); two-phase single-use confirmation tokens for privileged commands (`camera.set_privacy`, `device.reboot`); every invocation audited with correlation ID and agent identity. |
| **Unauthorized Stream Consumer** | Eavesdropping on security events or restricted devices via WebSocket | `PolicyEngine` enforces scope & resource trust filtering on both initial snapshots and every incremental WebSocket message; slow/abusive clients face bounded per-client queues (`128` frames). |
| **Silent Firewall / Network Misconfiguration** | Lockout or accidental cross-VLAN exposure | Router/firewall remains network enforcement authority. Sentinel inspects UniFi Network topology and proposes policies only—never silently mutating critical firewall rules without explicit approval, validation, and rollback. |
| **Compromise of Sentinel Host** | Full control-plane takeover | Run unprivileged (`User=sentinel`, `NoNewPrivileges=true`, `ProtectSystem=strict`, `CapabilityBoundingSet=`); localhost-only bind by default; independent Apple Home / Matter operation preserved so core household devices keep functioning even when Sentinel is shut down. |

## 3. Incident Response & Recovery

1. **Immediate Containment**:
   - Quarantine a misbehaving resource (`POST /api/v1/resources/{id}/trust` -> `quarantined`) or disable an integration (`POST /api/v1/integrations/{id}/toggle`).
   - Revoke compromised agent/API tokens immediately (`DELETE /api/v1/tokens/{id}`).
2. **Credential Rotation**:
   - Rotate UniFi Protect local API keys in UniFi OS and update the integration config; re-encrypt under a rotated master key when host compromise is suspected.
3. **Controlled Restoration**:
   - Stop `sentinel.service`, restore a verified online SQLite backup (`sentinel backup restore --input ...`), verify `PRAGMA integrity_check`, and restart.
   - Because Apple Home native/Matter devices operate independently (`AppleHomeMode::NativeDirect`), household lighting, climate, and native accessories remain operational throughout Sentinel maintenance or recovery.
