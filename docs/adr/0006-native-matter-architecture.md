# ADR 0006: Native Matter Controller & Bridge Architecture (`rs-matter` Evaluation)

- **Status**: Accepted (Architectural Foundation; Implementation Scheduled Post-UniFi Protect & HomeKit Milestones)
- **Date**: 2026-11-27

## Context

Sentinel positions **Apple Home** as the primary everyday household interface while acting as the self-hosted household control plane. Native Matter support enables Sentinel to:
1. Commission, observe, and control Matter devices directly over Ethernet, Wi-Fi, and Thread (via existing Apple HomePods / Apple TV / OpenThread Border Routers).
2. Preserve independent Apple Home connectivity via **Matter Multi-Admin** (`OpenCommissioningWindow`) without ever proxying native Matter devices (`AppleHomeMode::NativeDirect`).
3. Optionally act as a **Matter Bridge** to expose non-Matter household resources to Matter ecosystems alongside Sentinel's native HAP-IP HomeKit bridge.

## Evaluation of `project-chip/rs-matter`

- **Maturity & Memory Footprint**: Pure-Rust CSA-backed Matter stack running under ~15 MB RAM (no C++ ConnectedHomeIP / Node.js `matter.js` / Python `python-matter-server` sidecars required).
- **Controller & Multi-Admin Coverage**: Supports IP/BLE commissioning, CASE/PASE sessions, cluster attribute reads/writes/subscriptions, and multi-admin commissioning windows (`OpenCommissioningWindow`) so devices paired to Apple Home can be independently commissioned into Sentinel's fabric without losing native Apple Home operation.
- **Thread Support**: IPv6 communication to Thread end devices works transparently over LAN once a Thread Border Router (e.g., Apple TV 4K, HomePod, or OTBR) advertises routes on the same IPv6 L2/prefix; initial BLE commissioning passes Thread operational datasets.
- **Caveats & Risks**:
  - `rs-matter` controller APIs are still evolving rapidly across minor versions; isolating Matter behind `crates/integration-matter` prevents churn from leaking into `sentinel-core` or `sentinel-application`.
  - Production commissioning must enforce Device Attestation Certificate (DAC) verification against the Distributed Compliance Ledger (DCL) rather than accepting unverified attestation.

## Architectural Compatibility Established Now

1. **Domain Model (`sentinel-core`)**:
   - `NativeAppleHomeSupport::MatterNative` and `AppleHomeMode::NativeDirect` explicitly model Matter devices that speak directly to Apple Home while Sentinel integrates independently for diagnostics, telemetry, automation, and MCP/CLI access.
   - Compositional `CapabilityKind` values (`Switchable`, `Dimmable`, `TemperatureSensing`, `HumiditySensing`, `ContactSensing`, `OccupancySensing`, `EnergyMonitoring`, `BatteryMonitoring`) map directly to Matter clusters (`OnOff 0x0006`, `LevelControl 0x0008`, `TemperatureMeasurement 0x0402`, `RelativeHumidityMeasurement 0x0405`, `BooleanState 0x0045`, `OccupancySensing 0x0406`, `ElectricalPowerMeasurement 0x0090`, `PowerSource 0x002F`).
2. **Persistence (`sentinel-storage`)**:
   - Encrypted at-rest `SecretBox` (ChaCha20-Poly1305) and Diesel versioned migrations cleanly accommodate future `matter_fabrics`, `matter_nodes`, and `matter_acl` tables without altering existing schemas.
3. **Unified Transports**:
   - Matter controller and bridge operations will register canonical commands in `sentinel-application`'s `CommandRegistry` (e.g. `matter.commission`, `matter.open_commissioning_window`, `matter.bridge_resource`) and automatically surface across the Dashboard, CLI, HTTP API, and MCP server.

## Milestone Plan

1. **Current Milestone**: Deliver full UniFi Protect, native HomeKit HAP-IP bridge, camera streaming/HKSV boundary, automation engine, MCP server, and Sentinel dashboard.
2. **Subsequent Milestone (`crates/integration-matter`)**: Integrate `rs-matter` behind `IntegrationProvider`, add Diesel migration for encrypted fabric NOC/ICAC/RCAC credentials, expose Multi-Admin & Thread Border Router diagnostics, and perform physical Apple Home + Thread hardware validation.
