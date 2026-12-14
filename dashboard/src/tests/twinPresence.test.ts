import { describe, expect, it } from "vitest";
import type { DomainEvent, Resource } from "../api/client";
import {
    buildGhostSilhouette,
    computeGhostHeadingYaw,
    type GhostPoseKeypoint,
} from "../components/house/twinMotionGhosts";
import {
    evaluateMotionRenderTier,
    mediaPipeLandmarksToGhostPose,
    type MotionResourceSnapshot,
    type RawPoseLandmark,
} from "../components/house/twinPoseEngine";
import { describeTwinLoadStage } from "../components/house/TwinLoadingSplash";
import {
    computeEventCameraPose,
    computeSantaTrackerStatus,
    sampleEventActorPose,
} from "../components/house/twinEventsRig";
import { computeLiveAtmosphere, computeLunarState, lunarPhaseName } from "../components/house/twinAtmosphere";
import {
    applyGroundHomography,
    buildMotionTrails,
    extractLiveCameraDetections,
    extractReplayDetectionTimeline,
    getDetectionsAtReplayTime,
    projectDetectionToGroundZUp,
    solveGroundHomography,
} from "../components/house/twinCameraPresence";
import { classifyNetworkRole, defaultFovForResource } from "../components/house/twinDevices";
import { projectFlightToGltf } from "../components/house/twinFlights";
import {
    BUILTIN_LIBRARY_ASSETS,
    buildBuiltinLibraryMesh,
    mergeLibraryCatalog,
    sanitizeAssetLibraryState,
} from "../components/house/twinLibrary";
import type { TwinDevicePin } from "../components/house/twinDevices";

describe("3D camera presence & 4-point ground calibration (zero AprilTags)", () => {
    it("solves an exact 4-point ground homography and projects image UV to Building XY", () => {
        const pairs = [
            { imageUv: [0.1, 0.2] as [number, number], worldZUp: [10, 2, 0] as [number, number, number] },
            { imageUv: [0.9, 0.2] as [number, number], worldZUp: [18, 2, 0] as [number, number, number] },
            { imageUv: [0.9, 0.9] as [number, number], worldZUp: [18, 12, 0] as [number, number, number] },
            { imageUv: [0.1, 0.9] as [number, number], worldZUp: [10, 12, 0] as [number, number, number] },
        ];
        const H = solveGroundHomography(pairs);
        expect(H).not.toBeNull();
        expect(H!.length).toBe(9);

        // Center of image should map to center of the calibrated ground rectangle (14, 7)
        const mid = applyGroundHomography(H!, 0.5, 0.55);
        expect(mid).not.toBeNull();
        expect(Math.abs(mid![0] - 14)).toBeLessThan(0.05);
        expect(Math.abs(mid![1] - 7)).toBeLessThan(0.05);
    });

    it("projects smart.detected bounding boxes to 3D ground points with and without calibration", () => {
        const camPin: TwinDevicePin = {
            resourceId: "cam-se",
            positionZUp: [24, 0.5, 3.2],
            floorId: "fl_exterior",
            yawDeg: 180,
            pitchDeg: -20,
            hfovDeg: 105,
            vfovDeg: 58,
            rangeM: 12,
            showFov: true,
        };
        const uncal = projectDetectionToGroundZUp(camPin, 0.5, 0.72);
        expect(uncal.calibrated).toBe(false);
        // Aiming South (yaw=180 -> -Y in Building Z-up), ground point should be in front of camera
        expect(uncal.worldZUp[1]).toBeLessThan(camPin.positionZUp[1]);

        const nowMs = Date.parse("2026-12-07T22:00:00Z");
        const ev: DomainEvent = {
            id: "ev-1",
            event_type: "smart.detected",
            source: "unifi_protect",
            resource_id: "cam-se",
            timestamp: "2026-12-07T21:59:52Z",
            persist: true,
            schema_version: 1,
            severity: "info",
            payload: {
                smart_type: "person",
                detected_boxes: [{ object_type: "person", u: 0.45, v_bottom: 0.78, confidence: 92 }],
            },
        };
        const resMap = new Map<string, Resource>([
            [
                "cam-se",
                {
                    id: "cam-se",
                    name: "SE Security Cam",
                    kind: "camera",
                } as unknown as Resource,
            ],
        ]);
        const detections = extractLiveCameraDetections({
            events: [ev],
            resourcesById: resMap,
            resolvedCameraPins: new Map([["cam-se", camPin]]),
            nowMs,
        });
        expect(detections).toHaveLength(1);
        expect(detections[0]?.kind).toBe("person");
        expect(detections[0]?.confidence).toBe(92);
        expect(detections[0]?.cameraName).toBe("SE Security Cam");
    });

    it("extracts chronological replay detection timelines and slices active detections at a cursor", () => {
        const camPin: TwinDevicePin = {
            resourceId: "cam-se",
            positionZUp: [24, 0.5, 3.2],
            floorId: "fl_exterior",
            yawDeg: 180,
            pitchDeg: -20,
            hfovDeg: 105,
            vfovDeg: 58,
            rangeM: 12,
            showFov: true,
        };
        const resMap = new Map<string, Resource>([
            ["cam-se", { id: "cam-se", name: "SE Security Cam", kind: "camera" } as unknown as Resource],
        ]);
        const t1 = Date.parse("2026-12-07T18:00:00Z");
        const t2 = Date.parse("2026-12-07T19:30:00Z");
        const events: DomainEvent[] = [
            {
                id: "ev-veh",
                event_type: "smart.detected",
                source: "unifi_protect",
                resource_id: "cam-se",
                timestamp: new Date(t2).toISOString(),
                persist: true,
                schema_version: 1,
                severity: "info",
                payload: { smart_type: "vehicle" },
            },
            {
                id: "ev-per",
                event_type: "smart.detected",
                source: "unifi_protect",
                resource_id: "cam-se",
                timestamp: new Date(t1).toISOString(),
                persist: true,
                schema_version: 1,
                severity: "info",
                payload: { smart_type: "person" },
            },
        ];

        const timeline = extractReplayDetectionTimeline({
            events,
            resourcesById: resMap,
            resolvedCameraPins: new Map([["cam-se", camPin]]),
            windowStartMs: t1 - 60_000,
            windowEndMs: t2 + 60_000,
        });
        expect(timeline).toHaveLength(2);
        expect(timeline[0]?.kind).toBe("person");
        expect(timeline[1]?.kind).toBe("vehicle");

        // At t1 + 10s, only the person event is active
        const atT1 = getDetectionsAtReplayTime(timeline, t1 + 10_000);
        expect(atT1).toHaveLength(1);
        expect(atT1[0]?.kind).toBe("person");

        // Between events (t1 + 20min), nothing is active
        const between = getDetectionsAtReplayTime(timeline, t1 + 20 * 60_000);
        expect(between).toHaveLength(0);

        // At t2 + 5s, the vehicle event is active
        const atT2 = getDetectionsAtReplayTime(timeline, t2 + 5_000);
        expect(atT2).toHaveLength(1);
        expect(atT2[0]?.kind).toBe("vehicle");
    });

    it("computes accurate lunar phases, star visibility, and cloud cover for the 3D celestial sky", () => {
        // Known Full Moon: Jan 13, 2025 22:27 UTC
        const full = computeLunarState(new Date("2025-01-13T22:27:00Z"), 40.0, -75.0, true);
        expect(full.moon.illumination).toBeGreaterThan(0.97);
        expect(full.moon.phaseName).toBe("Full Moon");

        // Known New Moon: Jan 29, 2025 12:36 UTC
        const newMoon = computeLunarState(new Date("2025-01-29T12:36:00Z"), 40.0, -75.0, true);
        expect(newMoon.moon.illumination).toBeLessThan(0.03);
        expect(newMoon.moon.phaseName).toBe("New Moon");

        // Known First Quarter: Feb 5, 2025 08:02 UTC
        const q1 = computeLunarState(new Date("2025-02-05T08:02:00Z"), 40.0, -75.0, true);
        expect(q1.moon.illumination).toBeGreaterThan(0.42);
        expect(q1.moon.illumination).toBeLessThan(0.58);
        expect(lunarPhaseName(0.25)).toBe("First Quarter");

        // Clear midnight at 40°N, 75°W (05:00 UTC) should reveal stars; sunny noon (17:00 UTC) should hide them
        const clearNight = computeLiveAtmosphere({
            now: new Date("2025-01-14T05:00:00Z"),
            latitude: 40.0,
            longitude: -75.0,
            locationConfigured: true,
            weatherCode: 0,
        });
        expect(clearNight.isNight).toBe(true);
        expect(clearNight.starVisibility).toBeGreaterThan(0.75);
        expect(clearNight.cloudCover).toBeLessThan(0.25);

        const clearNoon = computeLiveAtmosphere({
            now: new Date("2025-06-21T17:00:00Z"),
            latitude: 40.0,
            longitude: -75.0,
            locationConfigured: true,
            weatherCode: 0,
        });
        expect(clearNoon.isNight).toBe(false);
        expect(clearNoon.starVisibility).toBe(0);

        const stormyNight = computeLiveAtmosphere({
            now: new Date("2025-01-14T05:00:00Z"),
            latitude: 40.0,
            longitude: -75.0,
            locationConfigured: true,
            weatherCode: 95,
        });
        expect(stormyNight.cloudCover).toBeGreaterThan(0.9);
        expect(stormyNight.starVisibility).toBeLessThan(clearNight.starVisibility * 0.4);
        expect(stormyNight.wetness).toBe(1);
        expect(stormyNight.snowAccumulation).toBe(0);

        // Accurate snow buildup scales smoothly with real snow_depth (meters)
        const lightDusting = computeLiveAtmosphere({
            now: new Date("2025-01-14T16:00:00Z"),
            latitude: 40.0,
            longitude: -75.0,
            locationConfigured: true,
            weatherCode: 71,
            snowDepthM: 0.02,
        });
        const deepSnow = computeLiveAtmosphere({
            now: new Date("2025-01-14T16:00:00Z"),
            latitude: 40.0,
            longitude: -75.0,
            locationConfigured: true,
            weatherCode: 75,
            snowDepthM: 0.2,
        });
        expect(lightDusting.snowAccumulation).toBeGreaterThan(0.15);
        expect(lightDusting.snowAccumulation).toBeLessThan(0.5);
        expect(deepSnow.snowAccumulation).toBe(1);
        expect(deepSnow.wetness).toBe(0);
    });

    it("builds chronological breadcrumb motion trails and projects live ADS-B flights into the sky layer", () => {
        const now = Date.parse("2026-12-07T20:00:00Z");
        const timeline = [
            {
                id: "p1",
                resourceId: "cam-1",
                cameraName: "Front",
                kind: "person" as const,
                label: "Person",
                accentHex: "#f97316",
                timestampMs: now - 30_000,
                worldZUp: [10, 2, 0] as [number, number, number],
                floorId: "fl_exterior",
                calibrated: true,
            },
            {
                id: "p2",
                resourceId: "cam-1",
                cameraName: "Front",
                kind: "person" as const,
                label: "Person",
                accentHex: "#f97316",
                timestampMs: now - 15_000,
                worldZUp: [14, 3.5, 0] as [number, number, number],
                floorId: "fl_exterior",
                calibrated: true,
            },
            {
                id: "p3",
                resourceId: "cam-2",
                cameraName: "Porch",
                kind: "person" as const,
                label: "Person",
                accentHex: "#f97316",
                timestampMs: now - 5_000,
                worldZUp: [18, 4.2, 0] as [number, number, number],
                floorId: "fl_exterior",
                calibrated: true,
            },
        ];
        const trails = buildMotionTrails(timeline, now, 60_000);
        expect(trails).toHaveLength(1);
        expect(trails[0]?.pointsZUp).toHaveLength(3);

        const f0 = projectFlightToGltf(
            {
                hex: "a1b2c3",
                callsign: "DAL142",
                lat: 40.05,
                lon: -75.0,
                alt_ft: 22_000,
                ground_speed_kt: 420,
                track_deg: 90,
                vertical_rate_fpm: 0,
                distance_nm: 4.0,
                bearing_deg: 0,
            },
            0,
        );
        const f10 = projectFlightToGltf(
            {
                hex: "a1b2c3",
                callsign: "DAL142",
                lat: 40.05,
                lon: -75.0,
                alt_ft: 22_000,
                ground_speed_kt: 420,
                track_deg: 90,
                vertical_rate_fpm: 0,
                distance_nm: 4.0,
                bearing_deg: 0,
            },
            10,
        );
        // Flying due East (track=90°) should advance +X over 10 seconds and stay in the sky layer (24..78m)
        expect(f10.pos[0]).toBeGreaterThan(f0.pos[0]);
        expect(f0.pos[1]).toBeGreaterThan(40);
        expect(f0.pos[1]).toBeLessThan(80);
    });

    it("merges NAS/iOS scanned GLBs ahead of built-in starter props, sanitizes placements & swaps, and builds valid procedural meshes", () => {
        const merged = mergeLibraryCatalog([
            {
                id: "lib_scan_01",
                name: "Patio Fire Table",
                category: "yard",
                tags: ["scan", "patio"],
                source: "nas_sync",
                glb_url: "/api/v1/twin/library/lib_scan_01/model.glb?h=abc12345",
                size_bytes: 512_000,
                sha256: "abc12345",
                default_scale: 1.15,
                created_at: "2026-12-07T18:00:00Z",
            },
        ]);
        expect(merged[0]?.id).toBe("lib_scan_01");
        expect(merged[0]?.source).toBe("nas_sync");
        expect(merged[0]?.defaultScale).toBe(1.15);
        expect(merged.length).toBe(BUILTIN_LIBRARY_ASSETS.length + 1);

        const sanitized = sanitizeAssetLibraryState({
            version: 1,
            placed: [
                {
                    id: "p_1",
                    libraryAssetId: "builtin:pumpkin_cluster",
                    name: "Front Porch Pumpkins",
                    positionZUp: [12.4, 2.1, 0.5],
                    floorId: "fl_exterior",
                    yawDeg: 45,
                    scale: 1.4,
                    zOffsetM: 0.05,
                },
                { id: "bad_entry", libraryAssetId: "", positionZUp: [1, 2] },
            ],
            swaps: {
                ast_patio_grill: {
                    libraryAssetId: "lib_scan_01",
                    yawOffsetDeg: 90,
                    scale: 1.2,
                    zOffsetM: 0,
                },
                bad_swap: { libraryAssetId: "" },
            },
        });
        expect(sanitized.placed).toHaveLength(1);
        expect(sanitized.placed[0]?.name).toBe("Front Porch Pumpkins");
        expect(Object.keys(sanitized.swaps)).toEqual(["ast_patio_grill"]);

        for (const item of BUILTIN_LIBRARY_ASSETS) {
            const mesh = buildBuiltinLibraryMesh(item.id);
            expect(mesh.children.length).toBeGreaterThan(0);
        }
    });

    it("grounds high-eave exterior camera detections and clamps sky/horizon pixels instead of floating in the sky", () => {
        const highEaveCam: TwinDevicePin = {
            resourceId: "cam-eave-high",
            positionZUp: [14.0, 0.2, 5.8],
            floorId: "fl_exterior",
            yawDeg: 180,
            pitchDeg: -4,
            hfovDeg: 105,
            vfovDeg: 58,
            rangeM: 14,
            showFov: true,
        };
        // Even with a high 5.8m soffit mount and a sky-top detection box (vBottom = 0.08),
        // the projected coordinate must stay on ground level (~0m), never floating at 3m+ in the sky!
        const proj = projectDetectionToGroundZUp(highEaveCam, 0.5, 0.08);
        expect(proj.worldZUp[2]).toBeLessThanOrEqual(0.6);
        expect(proj.worldZUp[2]).toBeGreaterThanOrEqual(-1.0);
        const horizDist = Math.hypot(
            proj.worldZUp[0] - highEaveCam.positionZUp[0],
            proj.worldZUp[1] - highEaveCam.positionZUp[1],
        );
        expect(horizDist).toBeGreaterThanOrEqual(1.5);
        expect(horizDist).toBeLessThanOrEqual(20);
    });

    it("builds Assassin's Creed wireframe ghost silhouettes for all detection kinds and real COCO-17 pose keypoints", () => {
        for (const kind of ["person", "vehicle", "animal", "package", "doorbell", "motion"] as const) {
            const ghost = buildGhostSilhouette({ kind, accentHex: "#f97316", resourceId: "cam-1" });
            expect(ghost.group.children.length).toBeGreaterThan(0);
            expect(ghost.scanlineUniforms.length).toBeGreaterThan(0);
            // Verify procedural materialize + locomotion animator updates transforms cleanly
            ghost.update(1.25, 0.15);
            expect(ghost.group.scale.y).toBeGreaterThan(0.08);
            expect(ghost.group.scale.y).toBeLessThan(1.0);
            ghost.update(2.5, 0.6);
            expect(ghost.group.scale.y).toBeCloseTo(1.0, 2);
        }

        // Verify optional 17-keypoint skeletal pose rig builds directly from pose keypoints
        const pose: GhostPoseKeypoint[] = Array.from({ length: 17 }, (_, i) => ({
            x: i % 2 === 0 ? -0.15 : 0.15,
            y: Math.max(0.05, 1.65 - i * 0.09),
            z: 0,
            confidence: 0.9,
        }));
        const posedGhost = buildGhostSilhouette({
            kind: "person",
            accentHex: "#38bdf8",
            poseKeypoints: pose,
        });
        expect(posedGhost.group.children.length).toBeGreaterThan(10);

        // Heading yaw from trail points (moving East +X -> atan2(1, 0) = PI/2)
        expect(computeGhostHeadingYaw([5, 0, 0], [4, 0, 0])).toBeCloseTo(Math.PI / 2, 3);
    });

    it("enforces the 3-tier resource-aware fallback ladder (Pose -> Wireframe Ghost -> Minimal Indicator)", () => {
        const healthy: MotionResourceSnapshot = {
            mode: "auto",
            hardwareCores: 8,
            deviceMemoryGb: 8,
            prefersReducedMotion: false,
            saveData: false,
            measuredFps: 58,
            hostCpuPct: 24,
            hostRamPct: 45,
            poseCircuitTripped: false,
        };
        expect(evaluateMotionRenderTier(healthy).tier).toBe("skeleton_pose");

        // Tier 1 fallbacks (host busy, moderate FPS, mid-tier hardware, data saver, or circuit tripped)
        expect(evaluateMotionRenderTier({ ...healthy, hostCpuPct: 90 }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, hostRamPct: 92 }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, measuredFps: 24 }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, hardwareCores: 3 }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, deviceMemoryGb: 3 }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, saveData: true }).tier).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, poseCircuitTripped: true }).tier).toBe(
            "wireframe_ghost",
        );

        // Tier 0 fallbacks (very low FPS or weak client hardware)
        expect(evaluateMotionRenderTier({ ...healthy, measuredFps: 14 }).tier).toBe("minimal_indicator");
        expect(evaluateMotionRenderTier({ ...healthy, hardwareCores: 2 }).tier).toBe("minimal_indicator");
        expect(evaluateMotionRenderTier({ ...healthy, deviceMemoryGb: 1 }).tier).toBe("minimal_indicator");
        // Reduced motion keeps the sculpted wireframe ghost instead of erasing it to a flat puck
        expect(evaluateMotionRenderTier({ ...healthy, prefersReducedMotion: true }).tier).toBe(
            "wireframe_ghost",
        );

        // Manual overrides still honor safety circuit breaker & severe FPS floor
        expect(evaluateMotionRenderTier({ ...healthy, mode: "minimal_indicator" }).tier).toBe(
            "minimal_indicator",
        );
        expect(evaluateMotionRenderTier({ ...healthy, mode: "wireframe_ghost" }).tier).toBe(
            "wireframe_ghost",
        );
        expect(
            evaluateMotionRenderTier({ ...healthy, mode: "skeleton_pose", poseCircuitTripped: true }).tier,
        ).toBe("wireframe_ghost");
        expect(evaluateMotionRenderTier({ ...healthy, mode: "skeleton_pose", measuredFps: 12 }).tier).toBe(
            "minimal_indicator",
        );
    });

    it("normalizes MediaPipe 33 world & 2D landmarks into grounded COCO-17 poses and rejects low-confidence frames", () => {
        // Build a synthetic standing MediaPipe 33-landmark array (Y-down in MediaPipe coords)
        const standing33: RawPoseLandmark[] = Array.from({ length: 33 }, () => ({
            x: 0,
            y: 0,
            z: 0,
            visibility: 0.92,
        }));
        standing33[0] = { x: 0.0, y: -0.78, z: 0.05, visibility: 0.96 }; // nose
        standing33[11] = { x: -0.2, y: -0.52, z: 0.0, visibility: 0.95 }; // left shoulder
        standing33[12] = { x: 0.2, y: -0.52, z: 0.0, visibility: 0.95 }; // right shoulder
        standing33[13] = { x: -0.26, y: -0.22, z: 0.06, visibility: 0.9 }; // left elbow
        standing33[14] = { x: 0.26, y: -0.22, z: -0.06, visibility: 0.9 }; // right elbow
        standing33[15] = { x: -0.28, y: 0.02, z: 0.14, visibility: 0.88 }; // left wrist
        standing33[16] = { x: 0.28, y: 0.02, z: -0.1, visibility: 0.88 }; // right wrist
        standing33[23] = { x: -0.11, y: 0.0, z: 0.0, visibility: 0.95 }; // left hip
        standing33[24] = { x: 0.11, y: 0.0, z: 0.0, visibility: 0.95 }; // right hip
        standing33[25] = { x: -0.12, y: 0.44, z: 0.08, visibility: 0.92 }; // left knee
        standing33[26] = { x: 0.12, y: 0.44, z: -0.08, visibility: 0.92 }; // right knee
        standing33[27] = { x: -0.12, y: 0.86, z: 0.12, visibility: 0.9 }; // left ankle
        standing33[28] = { x: 0.12, y: 0.86, z: -0.12, visibility: 0.9 }; // right ankle

        const cocoWorld = mediaPipeLandmarksToGhostPose(standing33, true);
        expect(cocoWorld).not.toBeNull();
        expect(cocoWorld).toHaveLength(17);
        // Lowest ankle grounded near 0.04m, nose near 1.6m+ above ground
        const minY = Math.min(...cocoWorld!.map((k) => k.y));
        const noseY = cocoWorld![0]!.y;
        expect(minY).toBeCloseTo(0.04, 2);
        expect(noseY).toBeGreaterThan(1.45);
        expect(noseY).toBeLessThan(1.95);

        // Low-confidence frame should return null so engine cleanly falls back to Tier 1 wireframe ghost
        const weak33: RawPoseLandmark[] = Array.from({ length: 33 }, () => ({
            x: 0.5,
            y: 0.5,
            z: 0,
            visibility: 0.1,
        }));
        expect(mediaPipeLandmarksToGhostPose(weak33, false)).toBeNull();
    });

    it("reports themed 3D splash loading stages smoothly from blueprint fetch through ready", () => {
        expect(describeTwinLoadStage(null, false)).toEqual({
            pct: null,
            label: "Loading house blueprint…",
        });
        expect(describeTwinLoadStage({ loaded: 10, total: 100 }, false).pct).toBe(10);
        expect(describeTwinLoadStage({ loaded: 50, total: 100 }, false).label).toContain("Assembling");
        expect(describeTwinLoadStage({ loaded: 98, total: 100 }, false).label).toContain("Finalizing");
        expect(describeTwinLoadStage({ loaded: 100, total: 100 }, true)).toEqual({
            pct: 100,
            label: "3D Digital Twin ready",
        });
    });

    it("interpolates seasonal event actor flight keyframes with shortest-arc yaw and computes Santa Tracker countdown", () => {
        const actor = {
            actor_id: "santa_test",
            label: "Santa",
            keyframes: [
                {
                    t_s: 0,
                    pos_bldg_z_up: [10, 0, 12] as [number, number, number],
                    yaw_deg: 350,
                    pitch_deg: -6,
                    roll_deg: 0,
                    action: "approach",
                },
                {
                    t_s: 4,
                    pos_bldg_z_up: [14, 4, 10] as [number, number, number],
                    yaw_deg: 10,
                    pitch_deg: 4,
                    roll_deg: 0,
                    action: "touchdown",
                },
            ],
        };
        const mid = sampleEventActorPose(actor, 2);
        expect(mid).not.toBeNull();
        // Shortest-arc wrap from 350 -> 10 passes cleanly through 360/0 (not 180!)
        const normYaw = ((mid!.yawDeg % 360) + 360) % 360;
        expect(normYaw < 5 || normYaw > 355).toBe(true);
        expect(mid!.positionGltf[0]).toBeCloseTo(12, 1);
        expect(mid!.positionGltf[1]).toBeCloseTo(11, 1);

        const camPose = computeEventCameraPose({
            target_bldg_z_up: [13, 3, 8],
            yaw_deg: 30,
            pitch_deg: 24,
            dist_m: 30,
        });
        expect(camPose.target[0]).toBeCloseTo(13, 2);
        expect(camPose.position[1]).toBeGreaterThan(camPose.target[1]);

        const dec24 = computeSantaTrackerStatus(new Date(2026, 11, 24, 21, 30, 0));
        expect(dec24.isChristmasEve).toBe(true);
        expect(dec24.arrived).toBe(false);
        expect(dec24.countdownLabel).toBe("02:30:00");

        const dec25 = computeSantaTrackerStatus(new Date(2026, 11, 25, 7, 0, 0));
        expect(dec25.isChristmasMorning).toBe(true);
        expect(dec25.arrived).toBe(true);
    });

    it("detects network roles, multi-lens FOV, and structured detection_kind via capabilities rather than vendor model strings", () => {
        const base: Resource = {
            id: "dev-1",
            integration_instance_id: "int-1",
            external_id: "ext-1",
            kind: "network_device",
            name: "Core Rack Device",
            health: "healthy",
            trust_state: "authorized",
            apple_home_mode: "not_applicable",
            capabilities: [{ kind: "network_gateway", supported_commands: [], supported_events: [] }],
            state: { device_role: "gateway", ports_total: 8 },
            metadata: {},
            created_at: "2026-12-01T00:00:00Z",
            updated_at: "2026-12-01T00:00:00Z",
        };
        expect(classifyNetworkRole(base)).toBe("gateway");
        expect(
            classifyNetworkRole({
                ...base,
                id: "sw-1",
                capabilities: [],
                state: { poe_budget_watts: 120, ports_total: 16 },
            }),
        ).toBe("switch");
        expect(
            classifyNetworkRole({
                ...base,
                id: "ap-1",
                capabilities: [],
                state: { channel_6g: 37, wifi_clients: 12 },
            }),
        ).toBe("ap");

        const multiLensCam: Resource = {
            ...base,
            id: "cam-entry",
            kind: "camera",
            name: "Front Entry",
            model: "Generic Cam X2",
            capabilities: [{ kind: "multi_lens", supported_commands: [], supported_events: [] }],
            state: {},
        };
        expect(defaultFovForResource(multiLensCam)).toEqual({
            hfovDeg: 138,
            vfovDeg: 95,
            rangeM: 8,
            pitchDeg: -10,
        });

        const nowMs = Date.now();
        const detections = extractLiveCameraDetections({
            events: [
                {
                    id: "ev-structured",
                    resource_id: "cam-entry",
                    event_type: "smart.detected",
                    severity: "info",
                    source: "camera_provider",
                    timestamp: new Date(nowMs - 4000).toISOString(),
                    persist: true,
                    schema_version: 1,
                    payload: {
                        detection_kind: "package",
                        message: "Motion triggered",
                    },
                },
            ],
            resourcesById: new Map([[multiLensCam.id, multiLensCam]]),
            resolvedCameraPins: new Map([
                [
                    multiLensCam.id,
                    {
                        resourceId: multiLensCam.id,
                        positionZUp: [10, 4, 2.5],
                        floorId: "fl_exterior",
                        yawDeg: 0,
                        pitchDeg: -10,
                        hfovDeg: 155,
                        vfovDeg: 70,
                        rangeM: 12,
                        showFov: true,
                    },
                ],
            ]),
            nowMs,
        });
        expect(detections[0]?.kind).toBe("package");
    });
});
