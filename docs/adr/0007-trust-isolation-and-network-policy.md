# ADR 0007: Default-Deny Trust Model, Policy Engine, and Process Isolation Boundary

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

Household infrastructure combines sensitive security cameras, physical locks/doors, compute nodes, and autonomous AI agents on segmented LANs/VLANs. Authentication alone is insufficient; network discovery must never imply authorization.

## Decision

1. **Explicit Resource Trust Lifecycle**: Every resource carries a persisted `TrustState` (`discovered`, `identified`, `enrolled`, `authorized`, `restricted`, `quarantined`, `revoked`). Newly discovered devices are never automatically authorized for unrestricted control.
2. **Centralized Application Policy Engine**: `sentinel-application::policy::PolicyEngine` governs every transport (HTTP API, WebSocket snapshots & incremental updates, CLI, MCP stdio/HTTP, HomeKit, Automations) with default-deny least-privilege scope checks, resource trust enforcement, confirmation gates for privileged commands, and live policy-violation logging.
3. **Explicit Network Connectivity Declarations**: Every integration descriptor declares `network_requirements` (direction, protocol, port, multicast, destination, purpose) to inform VLAN segmentation and future UniFi Network policy proposals (which require explicit approval and rollback, never silent mutation).
4. **Honest Isolation Boundaries**: In-process Tokio supervision isolates availability faults (panics, hangs, reconnect storms, bounded backpressure), NOT adversarial code execution. Integrations requiring OS-level security sandboxing will run as separate unprivileged worker processes communicating over restricted local IPC under systemd/Linux namespace isolation without introducing distributed brokers.

## Consequences

- Security invariants are enforced identically across REST, WebSockets, CLI, MCP, and Automations.
- Every unauthorized attempt or policy violation produces a structured security event observable in real time in the Trust & Security dashboard surface.
