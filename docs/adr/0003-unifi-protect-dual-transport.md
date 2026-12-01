# ADR 0003: UniFi Protect Dual-Transport Adapter Strategy

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

Ubiquiti now provides an official local **UniFi Protect Integration API v1** (`/proxy/protect/integration/v1/*` with `X-API-Key` auth and WebSocket event/device subscriptions) alongside legacy/private controller endpoints (used by `hjdhjd/unifi-protect` for binary fMP4 livestreams and certain device controls like doorbell LCD messages and talkback audio).

## Decision

1. Default to the **official UniFi Protect Integration API v1** for NVR discovery, cameras, sensors, floodlights, chimes, snapshots, RTSPS stream management, device patches, and WebSocket event/device updates.
2. Isolate any undocumented/private UniFi Protect protocol functionality (such as direct binary fMP4 WebSocket livestreaming and two-way talkback) behind an explicit `PrivateStreamAdapter` submodule inside `hcc-integration-protect`, never leaking Protect DTOs into `hcc-core`.
3. Handle self-signed controller TLS certificates via explicit per-integration TLS verification policy (pinned fingerprint / custom CA / explicit local insecure opt-in with UI warning).
4. Ship a deterministic **Mock UniFi Protect NVR** HTTP + WebSocket server inside `hcc-integration-protect::mock_nvr` so full discovery, event streaming, commands, reconnection, and HomeKit camera pipelines can be tested without live hardware.

## Consequences

- High resilience against UniFi OS firmware updates by relying primarily on official v1 contracts.
- Practical feature parity path with `homebridge-unifi-protect` while keeping undocumented surface area strictly quarantined and auditable.
