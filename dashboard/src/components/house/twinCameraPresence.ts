import type { DomainEvent, Resource } from "../../api/client";
import type { TwinDevicePin } from "./twinDevices";
import type { GhostPoseKeypoint } from "./twinMotionGhosts";

export type TwinDetectionKind = "person" | "vehicle" | "animal" | "package" | "doorbell" | "motion";

export interface TwinCameraCalibrationPair {
    /** Normalized [u, v] in [0..1] on the camera snapshot (0,0 = top-left, 1,1 = bottom-right) */
    imageUv: [number, number];
    /** Matching 3D ground coordinate in Building Z-up meters [x=East, y=North, z=Up] */
    worldZUp: [number, number, number];
}

export interface TwinCameraGroundCalibration {
    pairs: TwinCameraCalibrationPair[];
    /** 9-element row-major 3x3 projective homography mapping (u, v, 1) -> (worldX, worldY, w) */
    homography: number[];
}

export interface TwinLiveCameraDetection {
    id: string;
    resourceId: string;
    cameraName: string;
    kind: TwinDetectionKind;
    label: string;
    accentHex: string;
    timestampMs: number;
    confidence?: number;
    /** Optional camera provider event ID for thumbnail preview */
    protectEventId?: string;
    /** Optional real COCO-17 pose keypoints extracted in-browser from the event thumbnail (Tier 2) */
    poseKeypoints?: GhostPoseKeypoint[];
    /** Normalized bottom-center image point (feet/tires) if available from Protect metadata */
    imageUv?: [number, number];
    /** Projected Building Z-up ground coordinate [x, y, z] */
    worldZUp: [number, number, number];
    floorId: string;
    calibrated: boolean;
    simulated?: boolean;
}

export interface TwinMotionTrail {
    id: string;
    kind: TwinDetectionKind;
    accentHex: string;
    /** Chronological Building Z-up ground coordinates [x, y, z] (oldest -> newest) */
    pointsZUp: Array<[number, number, number]>;
}

export const DETECTION_STYLE: Record<TwinDetectionKind, { label: string; accentHex: string }> = {
    person: { label: "Person", accentHex: "#f97316" },
    vehicle: { label: "Vehicle", accentHex: "#38bdf8" },
    animal: { label: "Animal", accentHex: "#a855f7" },
    package: { label: "Package", accentHex: "#10b981" },
    doorbell: { label: "Doorbell", accentHex: "#ef4444" },
    motion: { label: "Motion", accentHex: "#f59e0b" },
};

export const ACTIVE_DETECTION_TTL_MS = 60_000;

/**
 * Solves an 8-DOF 2D projective homography (3x3 matrix) from 4+ landmark pairs
 * mapping camera snapshot normalized UV (u, v) -> Building ground (X, Y).
 * Enables sub-meter 3D ground placement with zero AprilTags!
 */
export function solveGroundHomography(pairs: ReadonlyArray<TwinCameraCalibrationPair>): number[] | null {
    if (pairs.length < 4) return null;
    const pts = pairs.slice(0, 4);

    // Build 8x9 augmented linear system A * h = b (fixing h[8] = 1)
    const M: number[][] = [];
    for (const p of pts) {
        const [u, v] = p.imageUv;
        const [x, y] = p.worldZUp;
        M.push([u, v, 1, 0, 0, 0, -x * u, -x * v, x]);
        M.push([0, 0, 0, u, v, 1, -y * u, -y * v, y]);
    }

    // Gaussian elimination with partial pivoting
    const n = 8;
    for (let col = 0; col < n; col += 1) {
        let pivotRow = col;
        let maxAbs = Math.abs(M[col]?.[col] ?? 0);
        for (let r = col + 1; r < n; r += 1) {
            const val = Math.abs(M[r]?.[col] ?? 0);
            if (val > maxAbs) {
                maxAbs = val;
                pivotRow = r;
            }
        }
        if (maxAbs < 1e-9) return null;
        if (pivotRow !== col) {
            const tmp = M[col]!;
            M[col] = M[pivotRow]!;
            M[pivotRow] = tmp;
        }
        const pivotVal = M[col]![col]!;
        for (let c = col; c <= n; c += 1) {
            M[col]![c] = M[col]![c]! / pivotVal;
        }
        for (let r = 0; r < n; r += 1) {
            if (r === col) continue;
            const factor = M[r]![col]!;
            if (Math.abs(factor) < 1e-12) continue;
            for (let c = col; c <= n; c += 1) {
                M[r]![c] = M[r]![c]! - factor * M[col]![c]!;
            }
        }
    }

    const h = [M[0]![n]!, M[1]![n]!, M[2]![n]!, M[3]![n]!, M[4]![n]!, M[5]![n]!, M[6]![n]!, M[7]![n]!, 1];
    if (h.some((v) => !Number.isFinite(v))) return null;
    return h;
}

export function applyGroundHomography(
    homography: ReadonlyArray<number>,
    u: number,
    v: number,
): [number, number] | null {
    if (homography.length !== 9) return null;
    const w = homography[6]! * u + homography[7]! * v + homography[8]!;
    // Require positive projective depth so above-horizon pixels never flip behind the camera or shoot to infinity
    if (!Number.isFinite(w) || w <= 0.05) return null;
    const x = (homography[0]! * u + homography[1]! * v + homography[2]!) / w;
    const y = (homography[3]! * u + homography[4]! * v + homography[5]!) / w;
    if (!Number.isFinite(x) || !Number.isFinite(y)) return null;
    return [x, y];
}

function estimateGroundZForPin(pin: TwinDevicePin): number {
    const camZ = pin.positionZUp[2];
    if (pin.floorId === "fl_exterior" || pin.floorId === "fl_site" || pin.floorId === "fl_lower") {
        // Exterior & lower-level ground sits near z = 0m regardless of soffit/gable camera mounting height!
        return Math.max(-1.0, Math.min(0.6, camZ < 1.2 ? camZ - 0.8 : 0.0));
    }
    if (pin.floorId === "fl_main") {
        return Math.max(2.9, Math.min(3.3, camZ - 2.3));
    }
    return Math.max(0, camZ - 2.6);
}

/**
 * Projects a camera image point (u, v_bottom) in [0..1] to Building Z-up meters [x, y, z].
 * Uses 4-point landmark homography when calibrated, or camera pose + lens FOV raycast otherwise.
 */
export function projectDetectionToGroundZUp(
    pin: TwinDevicePin,
    u = 0.5,
    vBottom = 0.72,
): { worldZUp: [number, number, number]; calibrated: boolean } {
    const [camX, camY, camZ] = pin.positionZUp;
    // Clamp normalized image coordinates so sky/tree-canopy detections near the top of frame never project into the sky
    const safeU = Math.max(0.05, Math.min(0.95, Number.isFinite(u) ? u : 0.5));
    const safeV = Math.max(0.42, Math.min(0.98, Number.isFinite(vBottom) ? vBottom : 0.74));
    const estGroundZ = estimateGroundZForPin(pin);

    const cal = pin.groundCalibration;
    if (cal && cal.homography.length === 9 && cal.pairs.length >= 4) {
        const projected = applyGroundHomography(cal.homography, safeU, safeV);
        if (projected) {
            const avgZ = cal.pairs.reduce((acc, p) => acc + p.worldZUp[2], 0) / Math.max(1, cal.pairs.length);
            const clampedAvgZ =
                pin.floorId === "fl_exterior" || pin.floorId === "fl_site"
                    ? Math.max(-2.5, Math.min(2.5, avgZ))
                    : avgZ;
            // Sanity-clamp within 28m of the camera so extreme horizon pixels don't shoot into empty sky
            const dx = projected[0] - camX;
            const dy = projected[1] - camY;
            const dist = Math.hypot(dx, dy);
            if (dist >= 0.4 && dist <= 28) {
                return {
                    worldZUp: [
                        Number(projected[0].toFixed(3)),
                        Number(projected[1].toFixed(3)),
                        Number(clampedAvgZ.toFixed(3)),
                    ],
                    calibrated: true,
                };
            }
        }
    }

    // Fallback: project through camera's 3D pose & lens intrinsics onto the ground plane
    const hfovRad = (Math.max(25, Math.min(168, pin.hfovDeg || 105)) * Math.PI) / 180;
    const vfovRad = (Math.max(18, Math.min(130, pin.vfovDeg || 58)) * Math.PI) / 180;
    const nx = (safeU - 0.5) * 2; // -1 left .. +1 right
    const ny = (0.5 - safeV) * 2; // +1 top .. -1 bottom

    // Local camera space: forward = -Z, right = +X, up = +Y (matches buildCameraFovFrustum!)
    const lx = nx * Math.tan(hfovRad / 2);
    const ly = ny * Math.tan(vfovRad / 2);
    const lz = -1;
    const len = Math.hypot(lx, ly, lz) || 1;
    let dx = lx / len;
    let dy = ly / len;
    let dz = lz / len;

    // Apply camera pitch around X, then yaw around Y (glTF Y-up convention matching twinEngine)
    const pitchRad = ((pin.pitchDeg ?? -18) * Math.PI) / 180;
    const cosP = Math.cos(pitchRad);
    const sinP = Math.sin(pitchRad);
    const py = dy * cosP - dz * sinP;
    const pz = dy * sinP + dz * cosP;
    dy = py;
    dz = pz;

    const yawRad = (-(pin.yawDeg ?? 180) * Math.PI) / 180;
    const cosY = Math.cos(yawRad);
    const sinY = Math.sin(yawRad);
    const wxGltf = dx * cosY + dz * sinY;
    const wyGltf = dy;
    const wzGltf = -dx * sinY + dz * cosY;

    // Convert direction back to Building Z-up (x = gx, y = -gz, z = gy)
    const dirX = wxGltf;
    const dirY = -wzGltf;
    const dirZ = wyGltf;

    // Guarantee downward intersection onto ground even if camera is mounted level or target is near horizon
    const maxDist = Math.max(3.5, Math.min(20, (pin.rangeM || 11) * 0.8));
    const horizLen = Math.hypot(dirX, dirY) || 1;
    const effDirZ = camZ > estGroundZ + 0.4 ? Math.min(dirZ, -0.16) : dirZ;
    let t = maxDist * 0.48;
    if (effDirZ < -0.05) {
        const hitT = (estGroundZ - camZ) / effDirZ;
        t = Math.max(1.5, Math.min(maxDist, hitT));
    }
    const horizDist = Math.min(maxDist, t * horizLen);
    const groundX = camX + (dirX / horizLen) * horizDist;
    const groundY = camY + (dirY / horizLen) * horizDist;

    return {
        worldZUp: [Number(groundX.toFixed(3)), Number(groundY.toFixed(3)), Number(estGroundZ.toFixed(3))],
        calibrated: false,
    };
}

function normalizeDetectionKind(raw: string): TwinDetectionKind {
    const s = raw.toLowerCase();
    if (s.includes("person") || s.includes("face") || s.includes("human")) return "person";
    if (s.includes("vehicle") || s.includes("car") || s.includes("plate") || s.includes("truck")) {
        return "vehicle";
    }
    if (s.includes("animal") || s.includes("pet") || s.includes("dog") || s.includes("cat")) return "animal";
    if (s.includes("package") || s.includes("parcel") || s.includes("box")) return "package";
    if (s.includes("ring") || s.includes("doorbell")) return "doorbell";
    return "motion";
}

function extractSmartKindFromPayload(payload: Record<string, unknown>): TwinDetectionKind {
    const rawObj =
        payload.raw && typeof payload.raw === "object" && !Array.isArray(payload.raw)
            ? (payload.raw as Record<string, unknown>)
            : null;
    const candidates: string[] = [];
    for (const src of [payload, rawObj]) {
        if (!src) continue;
        if (typeof src.detection_kind === "string" && src.detection_kind.trim()) {
            candidates.push(src.detection_kind.trim());
        }
        if (Array.isArray(src.detection_kinds)) {
            for (const entry of src.detection_kinds) {
                if (typeof entry === "string" && entry.trim()) {
                    candidates.push(entry.trim());
                }
            }
        }
        if (typeof src.smart_type === "string" && src.smart_type.trim()) {
            candidates.push(src.smart_type.trim());
        }
        if (Array.isArray(src.smart_detect_types)) {
            for (const entry of src.smart_detect_types) {
                if (typeof entry === "string" && entry.trim()) {
                    candidates.push(entry.trim());
                }
            }
        }
        if (typeof src.object_type === "string" && src.object_type.trim()) {
            candidates.push(src.object_type.trim());
        }
    }
    for (const c of candidates) {
        const norm = normalizeDetectionKind(c);
        if (norm !== "motion") return norm;
    }
    return "person";
}

interface RawDetectedBox {
    object_type?: string;
    u?: number;
    v_bottom?: number;
    confidence?: number;
}

export function extractLiveCameraDetections(opts: {
    events: ReadonlyArray<DomainEvent>;
    resourcesById: ReadonlyMap<string, Resource>;
    resolvedCameraPins: ReadonlyMap<string, TwinDevicePin>;
    nowMs: number;
    simulated?: ReadonlyArray<{
        id: string;
        resourceId: string;
        kind: TwinDetectionKind;
        imageUv?: [number, number];
        timestampMs: number;
    }>;
}): TwinLiveCameraDetection[] {
    const { events, resourcesById, resolvedCameraPins, nowMs, simulated = [] } = opts;
    const out: TwinLiveCameraDetection[] = [];
    const seenCamKind = new Set<string>();
    const cutoffMs = nowMs - ACTIVE_DETECTION_TTL_MS;

    // 1. User-triggered test/simulated detections (expire cleanly after 25s)
    for (const sim of simulated) {
        if (sim.timestampMs < nowMs - 25_000) continue;
        const pin = resolvedCameraPins.get(sim.resourceId);
        const res = resourcesById.get(sim.resourceId);
        if (!pin || !res) continue;
        const uv = sim.imageUv ?? [0.5, 0.72];
        const proj = projectDetectionToGroundZUp(pin, uv[0], uv[1]);
        const style = DETECTION_STYLE[sim.kind];
        seenCamKind.add(`${sim.resourceId}:${sim.kind}`);
        out.push({
            id: sim.id,
            resourceId: sim.resourceId,
            cameraName: res.name,
            kind: sim.kind,
            label: style.label,
            accentHex: style.accentHex,
            timestampMs: sim.timestampMs,
            imageUv: uv,
            worldZUp: proj.worldZUp,
            floorId: pin.floorId,
            calibrated: proj.calibrated,
            simulated: true,
        });
    }

    // 2. Real-time WebSocket events (smart.detected, doorbell.ring, motion.detected)
    for (const ev of events) {
        if (!ev.resource_id) continue;
        const pin = resolvedCameraPins.get(ev.resource_id);
        const res = resourcesById.get(ev.resource_id);
        if (!pin || !res) continue;

        if (
            ev.event_type !== "smart.detected" &&
            ev.event_type !== "doorbell.ring" &&
            ev.event_type !== "motion.detected"
        ) {
            continue;
        }
        const tsMs = Date.parse(ev.timestamp);
        if (!Number.isFinite(tsMs) || tsMs < cutoffMs) continue;

        const payload = (ev.payload ?? {}) as Record<string, unknown>;
        if (ev.event_type === "motion.detected" && payload.motion === false) {
            continue;
        }

        const rawBoxes = Array.isArray(payload.detected_boxes)
            ? (payload.detected_boxes as RawDetectedBox[])
            : [];

        if (rawBoxes.length > 0) {
            rawBoxes.slice(0, 4).forEach((box, idx) => {
                const kind = normalizeDetectionKind(
                    typeof box.object_type === "string"
                        ? box.object_type
                        : String(payload.detection_kind ?? payload.smart_type ?? "person"),
                );
                const key = `${ev.resource_id}:${kind}:${idx}`;
                if (seenCamKind.has(key)) return;
                seenCamKind.add(key);
                seenCamKind.add(`${ev.resource_id}:${kind}`);
                const u = typeof box.u === "number" ? Math.max(0, Math.min(1, box.u)) : 0.5;
                const v = typeof box.v_bottom === "number" ? Math.max(0, Math.min(1, box.v_bottom)) : 0.72;
                const proj = projectDetectionToGroundZUp(pin, u, v);
                const style = DETECTION_STYLE[kind];
                out.push({
                    id: `${ev.id}:${idx}`,
                    resourceId: ev.resource_id!,
                    cameraName: res.name,
                    kind,
                    label: style.label,
                    accentHex: style.accentHex,
                    timestampMs: tsMs,
                    confidence: typeof box.confidence === "number" ? box.confidence : undefined,
                    imageUv: [u, v],
                    worldZUp: proj.worldZUp,
                    floorId: pin.floorId,
                    calibrated: proj.calibrated,
                });
            });
            continue;
        }

        const kind: TwinDetectionKind =
            ev.event_type === "doorbell.ring"
                ? "doorbell"
                : ev.event_type === "smart.detected"
                  ? extractSmartKindFromPayload(payload)
                  : "motion";

        // Skip generic motion if we already have a richer smart detection on this camera
        if (kind === "motion" && out.some((d) => d.resourceId === ev.resource_id && d.kind !== "motion")) {
            continue;
        }
        const key = `${ev.resource_id}:${kind}`;
        if (seenCamKind.has(key)) continue;
        seenCamKind.add(key);

        const defaultUv: [number, number] =
            kind === "package" ? [0.5, 0.86] : kind === "doorbell" ? [0.5, 0.78] : [0.5, 0.72];
        const proj = projectDetectionToGroundZUp(pin, defaultUv[0], defaultUv[1]);
        const style = DETECTION_STYLE[kind];
        out.push({
            id: ev.id,
            resourceId: ev.resource_id,
            cameraName: res.name,
            kind,
            label: style.label,
            accentHex: style.accentHex,
            timestampMs: tsMs,
            imageUv: defaultUv,
            worldZUp: proj.worldZUp,
            floorId: pin.floorId,
            calibrated: proj.calibrated,
        });
    }

    // 3. Fallback: live resource.state.motion_detected === true when no recent event row exists yet
    for (const [resId, pin] of resolvedCameraPins) {
        if (out.some((d) => d.resourceId === resId)) continue;
        const res = resourcesById.get(resId);
        if (!res) continue;
        const st = (res.state ?? {}) as Record<string, unknown>;
        if (st.motion_detected !== true) continue;
        const lastTypes = Array.isArray(st.last_smart_detect) ? st.last_smart_detect : [];
        const kind: TwinDetectionKind =
            lastTypes.length > 0 ? normalizeDetectionKind(String(lastTypes[0])) : "motion";
        const proj = projectDetectionToGroundZUp(pin, 0.5, 0.72);
        const style = DETECTION_STYLE[kind];
        out.push({
            id: `live-motion:${resId}`,
            resourceId: resId,
            cameraName: res.name,
            kind,
            label: style.label,
            accentHex: style.accentHex,
            timestampMs: nowMs,
            imageUv: [0.5, 0.72],
            worldZUp: proj.worldZUp,
            floorId: pin.floorId,
            calibrated: proj.calibrated,
        });
    }

    return out.sort((a, b) => b.timestampMs - a.timestampMs);
}

/**
 * Extracts a chronological timeline of historical camera detection events for 3D Motion Replay
 * across the chosen lookback window (e.g., 1h, 6h, 24h).
 */
export function extractReplayDetectionTimeline(opts: {
    events: ReadonlyArray<DomainEvent>;
    resourcesById: ReadonlyMap<string, Resource>;
    resolvedCameraPins: ReadonlyMap<string, TwinDevicePin>;
    windowStartMs: number;
    windowEndMs: number;
    simulated?: ReadonlyArray<{
        id: string;
        resourceId: string;
        kind: TwinDetectionKind;
        imageUv?: [number, number];
        timestampMs: number;
    }>;
}): TwinLiveCameraDetection[] {
    const { events, resourcesById, resolvedCameraPins, windowStartMs, windowEndMs, simulated = [] } = opts;
    const out: TwinLiveCameraDetection[] = [];

    for (const sim of simulated) {
        if (sim.timestampMs < windowStartMs || sim.timestampMs > windowEndMs) continue;
        const pin = resolvedCameraPins.get(sim.resourceId);
        const res = resourcesById.get(sim.resourceId);
        if (!pin || !res) continue;
        const uv = sim.imageUv ?? [0.5, 0.72];
        const proj = projectDetectionToGroundZUp(pin, uv[0], uv[1]);
        const style = DETECTION_STYLE[sim.kind];
        out.push({
            id: `replay:${sim.id}`,
            resourceId: sim.resourceId,
            cameraName: res.name,
            kind: sim.kind,
            label: style.label,
            accentHex: style.accentHex,
            timestampMs: sim.timestampMs,
            confidence: 98,
            imageUv: uv,
            worldZUp: proj.worldZUp,
            floorId: pin.floorId,
            calibrated: proj.calibrated,
        });
    }

    for (const ev of events) {
        if (!ev.resource_id) continue;
        const pin = resolvedCameraPins.get(ev.resource_id);
        const res = resourcesById.get(ev.resource_id);
        if (!pin || !res) continue;
        if (
            ev.event_type !== "smart.detected" &&
            ev.event_type !== "doorbell.ring" &&
            ev.event_type !== "motion.detected"
        ) {
            continue;
        }
        const tsMs = Date.parse(ev.timestamp);
        if (!Number.isFinite(tsMs) || tsMs < windowStartMs || tsMs > windowEndMs) continue;

        const payload = (ev.payload ?? {}) as Record<string, unknown>;
        if (ev.event_type === "motion.detected" && payload.motion === false) continue;
        const protectEventId =
            typeof payload.protect_event_id === "string"
                ? payload.protect_event_id
                : typeof payload.event_id === "string"
                  ? payload.event_id
                  : undefined;

        const rawBoxes = Array.isArray(payload.detected_boxes)
            ? (payload.detected_boxes as RawDetectedBox[])
            : [];

        if (rawBoxes.length > 0) {
            rawBoxes.slice(0, 4).forEach((box, idx) => {
                const kind = normalizeDetectionKind(
                    typeof box.object_type === "string"
                        ? box.object_type
                        : String(payload.detection_kind ?? payload.smart_type ?? "person"),
                );
                const u = typeof box.u === "number" ? Math.max(0, Math.min(1, box.u)) : 0.5;
                const v = typeof box.v_bottom === "number" ? Math.max(0, Math.min(1, box.v_bottom)) : 0.72;
                const proj = projectDetectionToGroundZUp(pin, u, v);
                const style = DETECTION_STYLE[kind];
                out.push({
                    id: `replay:${ev.id}:${idx}`,
                    resourceId: ev.resource_id!,
                    cameraName: res.name,
                    kind,
                    label: style.label,
                    accentHex: style.accentHex,
                    timestampMs: tsMs,
                    confidence: typeof box.confidence === "number" ? box.confidence : undefined,
                    protectEventId,
                    imageUv: [u, v],
                    worldZUp: proj.worldZUp,
                    floorId: pin.floorId,
                    calibrated: proj.calibrated,
                });
            });
            continue;
        }

        const kind: TwinDetectionKind =
            ev.event_type === "doorbell.ring"
                ? "doorbell"
                : ev.event_type === "smart.detected"
                  ? extractSmartKindFromPayload(payload)
                  : "motion";

        const defaultUv: [number, number] =
            kind === "package" ? [0.5, 0.86] : kind === "doorbell" ? [0.5, 0.78] : [0.5, 0.72];
        const proj = projectDetectionToGroundZUp(pin, defaultUv[0], defaultUv[1]);
        const style = DETECTION_STYLE[kind];
        out.push({
            id: `replay:${ev.id}`,
            resourceId: ev.resource_id,
            cameraName: res.name,
            kind,
            label: style.label,
            accentHex: style.accentHex,
            timestampMs: tsMs,
            protectEventId,
            imageUv: defaultUv,
            worldZUp: proj.worldZUp,
            floorId: pin.floorId,
            calibrated: proj.calibrated,
        });
    }

    return out.sort((a, b) => a.timestampMs - b.timestampMs);
}

/**
 * Returns the camera detections active around `cursorMs` during 3D Motion Replay.
 * Keeps detections visible for `holdMs` (default 25s) after their timestamp so scrubbing & high-speed
 * playback cleanly display every passing person, vehicle, animal, or package.
 */
export function getDetectionsAtReplayTime(
    timeline: ReadonlyArray<TwinLiveCameraDetection>,
    cursorMs: number,
    holdMs = 25_000,
): TwinLiveCameraDetection[] {
    const out: TwinLiveCameraDetection[] = [];
    const seenCamKind = new Set<string>();
    const smartCams = new Set<string>();
    // Walk newest-first within [cursorMs - holdMs, cursorMs + 4_000]
    for (let i = timeline.length - 1; i >= 0; i -= 1) {
        const item = timeline[i]!;
        if (item.timestampMs > cursorMs + 4_000) continue;
        if (item.timestampMs < cursorMs - holdMs) break;
        const key = `${item.resourceId}:${item.kind}`;
        if (seenCamKind.has(key)) continue;
        seenCamKind.add(key);
        if (item.kind !== "motion") smartCams.add(item.resourceId);
        out.push(item);
    }
    // Suppress generic "motion" on cameras that already have a richer smart detection active in the same window
    return out.filter((d) => d.kind !== "motion" || !smartCams.has(d.resourceId));
}

/**
 * Links consecutive detections of the same object class (person/vehicle/animal) across one or more
 * cameras within `lookbackMs` (default 90s) into smooth 3D breadcrumb ground trails!
 */
export function buildMotionTrails(
    timeline: ReadonlyArray<TwinLiveCameraDetection>,
    cursorMs: number,
    lookbackMs = 90_000,
): TwinMotionTrail[] {
    const byKind = new Map<TwinDetectionKind, TwinLiveCameraDetection[]>();
    for (const det of timeline) {
        if (det.kind === "package" || det.kind === "doorbell") continue;
        if (det.timestampMs > cursorMs + 4_000) continue;
        if (det.timestampMs < cursorMs - lookbackMs) continue;
        const bucket = byKind.get(det.kind) ?? [];
        bucket.push(det);
        byKind.set(det.kind, bucket);
    }

    const trails: TwinMotionTrail[] = [];
    for (const [kind, items] of byKind) {
        items.sort((a, b) => a.timestampMs - b.timestampMs);
        const pts: Array<[number, number, number]> = [];
        for (const it of items) {
            const prev = pts[pts.length - 1];
            if (prev) {
                const dist = Math.hypot(it.worldZUp[0] - prev[0], it.worldZUp[1] - prev[1]);
                // Ignore identical duplicate points (<0.35m) or implausible teleports (>32m)
                if (dist < 0.35 || dist > 32) continue;
            }
            pts.push(it.worldZUp);
        }
        if (pts.length >= 2) {
            const style = DETECTION_STYLE[kind];
            trails.push({
                id: `trail:${kind}`,
                kind,
                accentHex: style.accentHex,
                pointsZUp: pts.slice(-16),
            });
        }
    }
    return trails;
}
