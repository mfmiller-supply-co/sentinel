# ADR 0004: MCP First-Class Security and Canonical Command Alignment

- **Status**: Accepted
- **Date**: 2026-11-27

## Context

AI agents interacting with household infrastructure present high blast-radius risks (unlocking doors, disarming alarms, disabling cameras, modifying integrations).

## Decision

1. Build `hcc-mcp` on the official Rust MCP SDK (`rmcp` v3) supporting both **local `stdio`** and **authenticated Streamable HTTP** (`/mcp`).
2. Route every MCP tool directly through `hcc-application`'s `CommandRegistry`, `CommandBus`, and `QueryService`—zero duplicated business logic.
3. Enforce explicit permission scopes on revocable per-agent tokens:
   - `observe`: read resources, state, relationships, health, history, diagnostics.
   - `control`: execute standard reversible resource commands (switches, lights, floodlights).
   - `security`: inspect security feeds/snapshots and invoke security-sensitive commands.
   - `admin`: manage integrations, automations, HomeKit pairing, tokens, and system config.
4. Require explicit confirmation tokens (`confirmation_token` / two-phase confirmation) for commands marked `requires_confirmation = true` (destructive or physical-security operations).
5. Redact all credentials, keys, and raw tokens before returning any MCP payload or resource.

## Consequences

- Local agents are never blindly trusted.
- Every agent invocation produces the same correlation ID and audit record as dashboard or CLI actions.
