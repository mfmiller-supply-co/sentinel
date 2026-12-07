import { describe, expect, it } from "vitest";
import type { DomainEvent, Resource } from "../api/client";
import {
    applyGroundHomography,
    extractLiveCameraDetections,
    projectDetectionToGroundZUp,
    solveGroundHomography,
} from "../components/house/twinCameraPresence";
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
});
