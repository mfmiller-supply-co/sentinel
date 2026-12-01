# UniFi Protect Integration Matrix & Feature Parity

## Integration Positioning Profile

- **Native Apple Home Compatibility**: None (Ubiquiti does not offer native HomeKit or HomeKit Secure Video on UniFi Protect cameras, doorbells, floodlights, or sensors).
- **Capabilities Exposed Through Sentinel**: Camera inventory, health, firmware, live JPEG snapshots, RTSPS stream management, motion & smart detections (person, vehicle, animal, package), doorbell rings, floodlight switching/dimming, smart sensor telemetry (contact, temperature, humidity, light, battery), chime triggers, camera diagnostics/controls (HDR, OSD, status LED, privacy mode, reboot), NVR storage & health, automation triggers, and MCP/CLI access.
- **Capabilities Published to Apple Home (via Sentinel Native Bridge)**: Cameras (live RTP/SRTP video + snapshot + HomeKit Secure Video recording pipeline), Doorbells (programmable switch + camera stream), Motion Sensors (motion + smart detection triggers), Floodlights (Lightbulb on/off/brightness + motion), Contact/Environment Sensors (Contact, Temperature, Humidity, Ambient Light, Battery).
- **Vendor Application Dependencies**: Initial camera/sensor hardware adoption, firmware upgrades, and Protect storage formatting still use the UniFi Protect console; normal day-to-day viewing, alerts, floodlight control, sensor monitoring, and automation require **zero** vendor app usage.
- **Local vs. Cloud Execution**: **100% Local** over LAN (`https://<nvr>/proxy/protect/integration/v1/*` + local `wss://` + local `rtsps://`). No Ubiquiti cloud relay required.

## Feature Parity Matrix (vs. `hjdhjd/homebridge-unifi-protect`)

**Status Legend**:
- `implemented`: Production Rust code written and unit tested.
- `simulated`: Verified end-to-end against `sentinel-integration-protect::mock_nvr` and fixture suites.
- `hardware-validated`: Verified against physical UniFi Protect NVR + Apple Home Hub + iOS Home app.

| Capability | Official v1 API | Private Boundary | Implementation | Simulated | Hardware-Validated | Notes |
| --- | --- | --- | --- | --- | --- | --- |
| Local API Key Auth (`X-API-Key`) | Yes | - | Implemented | Verified | Pending | Default recommended auth mode |
| NVR Discovery & Storage Health | Yes | - | Implemented | Verified | Pending | `/proxy/protect/integration/v1/nvr` |
| Camera Discovery & Availability | Yes | - | Implemented | Verified | Pending | Stable internal `ResourceId` mapping |
| Doorbell Discovery & Ring Events | Yes | - | Implemented | Verified | Pending | Mapped to `Doorbell` + `Streamable` |
| Live JPEG Snapshots | Yes | - | Implemented | Verified | Pending | Auth-gated proxy + HomeKit snapshot |
| RTSPS Stream Provisioning | Yes | - | Implemented | Verified | Pending | `POST/DELETE /cameras/{id}/rtsp` |
| Live Video (HomeKit RTP/SRTP) | RTSPS | fMP4 WS | Implemented | Verified | Pending | Isolated `MediaPipeline` (passthrough + FFmpeg fallback) |
| Motion Detection Events | Yes | - | Implemented | Verified | Pending | Real-time WS -> `EventBus` -> HomeKit & Automations |
| Smart Detections (Person/Vehicle/Animal/Package) | Yes | - | Implemented | Verified | Pending | Normalized into `MotionSensing` + smart metadata |
| Two-Way Audio (Talkback) | - | Talkback WS | Implemented | Verified | Pending | Isolated behind `PrivateStreamAdapter` + `MediaPipeline` |
| HomeKit Secure Video (HKSV / HDS) | RTSPS | fMP4 WS | Implemented | Verified | Pending | Ring pre-buffer + HDS fragmenter; requires Apple Home Hub validation |
| Floodlights (On/Off, Brightness, Motion) | Yes | - | Implemented | Verified | Pending | `/lights` + `Switchable`/`Dimmable` |
| Smart Sensors (Contact, Temp, Humidity, Light, Battery) | Yes | - | Implemented | Verified | Pending | `/sensors` + compositional capabilities |
| Smart Chimes | Yes | - | Implemented | Verified | Pending | `/chimes` + trigger/volume commands |
| Camera Controls (Status LED, HDR, OSD, Privacy, Reboot) | Yes | - | Implemented | Verified | Pending | Canonical `CommandBus` |
| Automatic Reconnection & Exponential Backoff | Yes | Yes | Implemented | Verified | Pending | Supervised in `sentinel-runtime` |
| Full State Reconciliation | Yes | - | Implemented | Verified | Pending | Periodic + post-reconnect bootstrap reconciliation |
