import type { GhostPoseKeypoint } from "./twinMotionGhosts";

export type MotionRenderTier = "skeleton_pose" | "wireframe_ghost" | "minimal_indicator";
export type MotionFidelityMode = "auto" | MotionRenderTier;

export interface MotionResourceSnapshot {
    mode: MotionFidelityMode;
    hardwareCores: number;
    deviceMemoryGb: number | null;
    isMobileDevice?: boolean;
    prefersReducedMotion: boolean;
    saveData: boolean;
    measuredFps: number | null;
    hostCpuPct: number | null;
    hostRamPct: number | null;
    poseCircuitTripped: boolean;
}

export interface MotionTierDecision {
    tier: MotionRenderTier;
    reason: string;
}

/**
 * Pure 3-tier resource governor:
 * - Tier 2 (`skeleton_pose`): Real 17-joint pose extracted in-browser from Protect event thumbnail
 * - Tier 1 (`wireframe_ghost`): Sculpted Assassin's Creed wireframe ghost silhouette (fallback #1)
 * - Tier 0 (`minimal_indicator`): Lightweight ground puck + reticle only (fallback #2)
 */
export function evaluateMotionRenderTier(snap: MotionResourceSnapshot): MotionTierDecision {
    if (snap.mode === "minimal_indicator") {
        return { tier: "minimal_indicator", reason: "Manual minimal mode" };
    }
    if (snap.mode === "wireframe_ghost") {
        return { tier: "wireframe_ghost", reason: "Manual wireframe ghost mode" };
    }

    // Even in manual `skeleton_pose`, protect the machine if the circuit breaker tripped
    if (snap.mode === "skeleton_pose") {
        if (snap.poseCircuitTripped) {
            return {
                tier: "wireframe_ghost",
                reason: "Pose inference slow/unavailable — fell back to ghost",
            };
        }
        if (snap.measuredFps !== null && snap.measuredFps < 15) {
            return { tier: "minimal_indicator", reason: "Low WebGL FPS — fell back to minimal indicator" };
        }
        return { tier: "skeleton_pose", reason: "Manual real-pose skeleton mode" };
    }

    // Auto mode: strict resource checks so we NEVER brick or bog down any device or Sentinel host
    if (snap.hardwareCores <= 2 || (snap.deviceMemoryGb !== null && snap.deviceMemoryGb < 2)) {
        return { tier: "minimal_indicator", reason: "Low-memory/CPU client device" };
    }
    if (snap.measuredFps !== null && snap.measuredFps < 18) {
        return { tier: "minimal_indicator", reason: "Low 3D frame rate (<18 FPS)" };
    }

    if (snap.isMobileDevice) {
        return { tier: "wireframe_ghost", reason: "Mobile browser — wireframe ghost active" };
    }
    if (snap.prefersReducedMotion) {
        return { tier: "wireframe_ghost", reason: "Reduced motion — wireframe ghost active" };
    }

    if (snap.poseCircuitTripped) {
        return { tier: "wireframe_ghost", reason: "Pose model paused after timeout/error" };
    }
    if (snap.saveData) {
        return { tier: "wireframe_ghost", reason: "Data-saver active" };
    }
    if (snap.hardwareCores < 6 || (snap.deviceMemoryGb !== null && snap.deviceMemoryGb < 4)) {
        return { tier: "wireframe_ghost", reason: "Mid-tier client hardware" };
    }
    if (snap.measuredFps !== null && snap.measuredFps < 28) {
        return { tier: "wireframe_ghost", reason: "Moderate 3D frame rate (<28 FPS)" };
    }
    if (
        (snap.hostCpuPct !== null && snap.hostCpuPct >= 85) ||
        (snap.hostRamPct !== null && snap.hostRamPct >= 88)
    ) {
        return { tier: "wireframe_ghost", reason: "Sentinel host busy" };
    }

    return { tier: "skeleton_pose", reason: "Resources healthy — snapshot pose active" };
}

/** Reads client browser hardware capabilities safely (SSR/JSDOM safe) */
export function readClientHardwareCapabilities(): {
    hardwareCores: number;
    deviceMemoryGb: number | null;
    isMobileDevice: boolean;
    prefersReducedMotion: boolean;
    saveData: boolean;
} {
    if (typeof window === "undefined" || typeof navigator === "undefined") {
        return {
            hardwareCores: 4,
            deviceMemoryGb: null,
            isMobileDevice: false,
            prefersReducedMotion: false,
            saveData: false,
        };
    }
    const nav = navigator as Navigator & {
        deviceMemory?: number;
        connection?: { saveData?: boolean };
    };
    const ua = nav.userAgent || "";
    const isIos = /iPad|iPhone|iPod/i.test(ua) || (nav.platform === "MacIntel" && nav.maxTouchPoints > 1);
    const isMobileDevice = isIos || /Android|Mobi|Mobile/i.test(ua);
    const hardwareCores =
        typeof nav.hardwareConcurrency === "number" && nav.hardwareConcurrency > 0
            ? nav.hardwareConcurrency
            : 4;
    const deviceMemoryGb =
        typeof nav.deviceMemory === "number" && nav.deviceMemory > 0 ? nav.deviceMemory : null;
    const prefersReducedMotion = Boolean(window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches);
    const saveData = Boolean(nav.connection?.saveData);
    return { hardwareCores, deviceMemoryGb, isMobileDevice, prefersReducedMotion, saveData };
}

/**
 * MediaPipe 33-landmark indices mapped into COCO-17 order:
 * 0:nose, 1:l_eye, 2:r_eye, 3:l_ear, 4:r_ear, 5:l_shoulder, 6:r_shoulder,
 * 7:l_elbow, 8:r_elbow, 9:l_wrist, 10:r_wrist, 11:l_hip, 12:r_hip,
 * 13:l_knee, 14:r_knee, 15:l_ankle, 16:r_ankle
 */
const MEDIAPIPE_TO_COCO17_INDEX: ReadonlyArray<number> = [
    0, 2, 5, 7, 8, 11, 12, 13, 14, 15, 16, 23, 24, 25, 26, 27, 28,
];

export interface RawPoseLandmark {
    x: number;
    y: number;
    z?: number;
    visibility?: number;
}

/**
 * Converts MediaPipe 33 world (metric, Y-down) or normalized 2D landmarks into grounded 3D `GhostPoseKeypoint[]`
 * (COCO-17 order, feet anchored cleanly at `y = 0.04m`, scaled to realistic human height).
 * Returns `null` if fewer than 6 core body joints pass the confidence threshold.
 */
export function mediaPipeLandmarksToGhostPose(
    landmarks: ReadonlyArray<RawPoseLandmark>,
    isMetricWorld = true,
): GhostPoseKeypoint[] | null {
    if (!landmarks || landmarks.length < 29) return null;

    const raw17 = MEDIAPIPE_TO_COCO17_INDEX.map((idx) => {
        const lm = landmarks[idx];
        return {
            x: lm?.x ?? 0,
            y: lm?.y ?? 0,
            z: lm?.z ?? 0,
            conf: typeof lm?.visibility === "number" ? lm.visibility : 0.75,
        };
    });

    // Require at least 6 visible core torso/limb joints so partial/blurry snapshots fall back to Tier 1 ghost!
    const coreIndices = [0, 5, 6, 11, 12, 13, 14, 15, 16];
    const visibleCore = coreIndices.filter((i) => (raw17[i]?.conf ?? 0) >= 0.35).length;
    if (visibleCore < 6) return null;

    // Flip Y (MediaPipe +Y is down -> Three.js +Y is up) and ground the lowest confident joint at y = 0.04m
    let minYUp = Number.POSITIVE_INFINITY;
    let maxYUp = Number.NEGATIVE_INFINITY;
    let sumX = 0;
    let sumZ = 0;
    let count = 0;

    for (const kp of raw17) {
        if (kp.conf < 0.25) continue;
        const yUp = -kp.y;
        if (yUp < minYUp) minYUp = yUp;
        if (yUp > maxYUp) maxYUp = yUp;
        sumX += kp.x;
        sumZ += kp.z;
        count += 1;
    }
    if (count < 6 || !Number.isFinite(minYUp) || !Number.isFinite(maxYUp)) return null;

    const rawSpan = Math.max(0.15, maxYUp - minYUp);
    // For metric worldLandmarks, preserve real scale clamped to [1.15m..1.95m]; for 2D normalized, scale to 1.66m
    const targetHeight = isMetricWorld ? Math.max(1.2, Math.min(1.9, rawSpan)) : 1.66;
    const scale = targetHeight / rawSpan;
    const cx = sumX / count;
    const cz = sumZ / count;

    return raw17.map((kp) => ({
        x: Math.max(-0.9, Math.min(0.9, (kp.x - cx) * scale)),
        y: Math.max(0.03, Math.min(2.1, (-kp.y - minYUp) * scale + 0.04)),
        z: isMetricWorld ? Math.max(-0.7, Math.min(0.7, -(kp.z - cz) * scale)) : 0,
        confidence: kp.conf,
    }));
}

// ── Lazy Singleton MediaPipe Pose Landmarker + Circuit Breaker + LRU Cache ───

const MAX_CACHE_ENTRIES = 48;
const MAX_SLOW_OR_FAILED_STRIKES = 2;
const INFERENCE_BUDGET_MS = 650;
const COOLDOWN_MS = 1200;

const poseCache = new Map<string, GhostPoseKeypoint[] | null>();
let circuitStrikes = 0;
let circuitTripped = false;
let busy = false;
let lastRunFinishedMs = 0;

interface MinimalPoseLandmarker {
    detect: (image: HTMLCanvasElement | HTMLImageElement) => {
        worldLandmarks?: Array<ReadonlyArray<RawPoseLandmark>>;
        landmarks?: Array<ReadonlyArray<RawPoseLandmark>>;
    };
}

let landmarkerPromise: Promise<MinimalPoseLandmarker | null> | null = null;

export function isPoseCircuitTripped(): boolean {
    return circuitTripped;
}

export function getCachedEventPose(cacheKey: string): GhostPoseKeypoint[] | null | undefined {
    return poseCache.get(cacheKey);
}

async function getOrInitLandmarker(): Promise<MinimalPoseLandmarker | null> {
    if (circuitTripped) return null;
    if (landmarkerPromise) return landmarkerPromise;

    landmarkerPromise = (async () => {
        try {
            const vision = await import("@mediapipe/tasks-vision");
            const fileset = await vision.FilesetResolver.forVisionTasks(
                "https://cdn.jsdelivr.net/npm/@mediapipe/tasks-vision@1.3.0/wasm",
            );
            const modelAssetPath =
                "https://storage.googleapis.com/mediapipe-models/pose_landmarker/pose_landmarker_lite/float16/1/pose_landmarker_lite.task";
            // Strictly use CPU (XNNPACK WASM) so MediaPipe NEVER opens a second WebGL2 context
            // alongside Three.js — preventing GPU OOM & webglcontextlost crashes on Safari/Chromium!
            const lm = await vision.PoseLandmarker.createFromOptions(fileset, {
                baseOptions: { modelAssetPath, delegate: "CPU" },
                runningMode: "IMAGE",
                numPoses: 1,
                minPoseDetectionConfidence: 0.4,
                minPosePresenceConfidence: 0.4,
            });
            return lm as unknown as MinimalPoseLandmarker;
        } catch {
            // Offline / blocked CDN / unsupported WASM -> silently trip circuit to Tier 1 ghost!
            circuitTripped = true;
            return null;
        }
    })();

    return landmarkerPromise;
}

/**
 * Fetches an authenticated same-origin thumbnail/snapshot and downscales it onto a
 * tiny <=256px canvas (~150 KB RGBA instead of 33 MB for 4K camera frames) so pose
 * inference stays fast and never spikes browser tab memory.
 */
async function loadDownscaledCanvas(
    url: string,
    maxWidth = 256,
    timeoutMs = 2500,
): Promise<HTMLCanvasElement | null> {
    if (typeof document === "undefined" || typeof fetch === "undefined") return null;
    const ctrl = new AbortController();
    const timer = window.setTimeout(() => ctrl.abort(), timeoutMs);
    let objectUrl: string | null = null;
    try {
        const resp = await fetch(url, { credentials: "same-origin", signal: ctrl.signal });
        if (!resp.ok) return null;
        const ct = (resp.headers.get("content-type") || "").toLowerCase();
        if (!ct.startsWith("image/")) return null;
        const blob = await resp.blob();
        if (blob.size < 256) return null;

        objectUrl = URL.createObjectURL(blob);
        const img = await new Promise<HTMLImageElement | null>((resolve) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => resolve(null);
            el.src = objectUrl!;
        });
        if (!img || img.naturalWidth < 32 || img.naturalHeight < 32) return null;

        const scale = Math.min(1, maxWidth / Math.max(img.naturalWidth, img.naturalHeight));
        const w = Math.max(32, Math.round(img.naturalWidth * scale));
        const h = Math.max(32, Math.round(img.naturalHeight * scale));
        const canvas = document.createElement("canvas");
        canvas.width = w;
        canvas.height = h;
        const ctx = canvas.getContext("2d", { willReadFrequently: true });
        if (!ctx) return null;
        ctx.drawImage(img, 0, 0, w, h);
        return canvas;
    } catch {
        return null;
    } finally {
        window.clearTimeout(timer);
        if (objectUrl) URL.revokeObjectURL(objectUrl);
    }
}

function rememberPose(key: string, pose: GhostPoseKeypoint[] | null): void {
    if (poseCache.size >= MAX_CACHE_ENTRIES) {
        const oldest = poseCache.keys().next().value;
        if (oldest) poseCache.delete(oldest);
    }
    poseCache.set(key, pose);
}

/**
 * Safely runs single-flight, budget-capped, cached pose extraction on a downscaled
 * Protect event thumbnail JPEG using the CPU WASM delegate (zero WebGL conflict).
 * Returns `GhostPoseKeypoint[]` on success or `null` (cleanly falling back to Tier 1 wireframe ghost).
 */
export async function extractPoseFromEventThumbnail(
    cacheKey: string,
    thumbnailUrl: string,
): Promise<GhostPoseKeypoint[] | null> {
    if (poseCache.has(cacheKey)) {
        return poseCache.get(cacheKey) ?? null;
    }
    if (circuitTripped || busy) return null;
    if (Date.now() - lastRunFinishedMs < COOLDOWN_MS) return null;

    busy = true;
    try {
        // Fetch & downscale the tiny 256px canvas FIRST so missing thumbnails never even load WASM
        const canvas = await loadDownscaledCanvas(thumbnailUrl, 256, 2500);
        if (!canvas) {
            rememberPose(cacheKey, null);
            return null;
        }

        const landmarker = await getOrInitLandmarker();
        if (!landmarker) return null;

        const t0 = performance.now();
        const res = landmarker.detect(canvas);
        const elapsedMs = performance.now() - t0;

        if (elapsedMs > INFERENCE_BUDGET_MS) {
            circuitStrikes += 1;
            if (circuitStrikes >= MAX_SLOW_OR_FAILED_STRIKES) {
                circuitTripped = true;
            }
        }

        const world0 = res.worldLandmarks?.[0];
        const norm0 = res.landmarks?.[0];
        const pose =
            (world0 ? mediaPipeLandmarksToGhostPose(world0, true) : null) ??
            (norm0 ? mediaPipeLandmarksToGhostPose(norm0, false) : null);

        rememberPose(cacheKey, pose);
        return pose;
    } catch {
        circuitStrikes += 1;
        if (circuitStrikes >= MAX_SLOW_OR_FAILED_STRIKES) {
            circuitTripped = true;
        }
        rememberPose(cacheKey, null);
        return null;
    } finally {
        busy = false;
        lastRunFinishedMs = Date.now();
    }
}
