# Archived 3D Twin Features

## 3D Motion Detection & Presence Ghosts (Archived)

The 3D live camera motion detection, holographic wireframe ghosts, MediaPipe pose extraction, and 3D motion replay timeline have been disconnected from the active 3D House viewport (`HouseTwinPage.tsx`, `TwinViewport3D.tsx`, `twinEngine.ts`) to eliminate continuous 60fps idle GPU usage, DOM alert clutter, and browser-side pose inference overhead.

The underlying implementation modules and unit tests remain preserved in the repository (not deleted) for reference or future reactivation:

- `../twinCameraPresence.ts` — Homography ground-plane solver (still used for optional 4-point camera FOV calibration) + archived live/replay detection extractors & motion trails.
- `../twinMotionGhosts.ts` — Archived Three.js wireframe silhouette & skeletal pose ghost builders.
- `../twinPoseEngine.ts` — Archived adaptive motion fidelity tiering & browser MediaPipe pose extractor.
- `../TwinPlaybackBar.tsx` — Archived 3D motion replay scrubber bar UI.
- `../../../tests/twinPresence.test.ts` — Unit tests covering the archived presence/homography logic.
