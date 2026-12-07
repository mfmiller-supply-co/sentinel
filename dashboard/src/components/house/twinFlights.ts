import * as THREE from "three";
import type { TwinFlight } from "./twinTypes";

const HOUSE_CENTER_X = 13.1;
const HOUSE_CENTER_Z = -4.5;
const DEG2RAD = Math.PI / 180;
const NM_TO_SCENE_M = 8.4;

/**
 * Projects a nearby ADS-B aircraft (bearing, distance in nm, altitude in ft, track & ground speed)
 * into the 3D House sky airspace layer (glTF Y-up: +X = East, +Y = Up, -Z = North).
 */
export function projectFlightToGltf(
    flight: TwinFlight,
    elapsedSec = 0,
): { pos: [number, number, number]; headingRad: number } {
    const bearRad = flight.bearing_deg * DEG2RAD;
    const trackRad = flight.track_deg * DEG2RAD;
    const baseDistNm = Math.max(0.4, flight.distance_nm);

    // Base East/North offset in nautical miles + smooth dead-reckoning drift since poll
    const driftNm = (Math.max(0, flight.ground_speed_kt) / 3600) * Math.max(0, Math.min(30, elapsedSec));
    const eastNm = baseDistNm * Math.sin(bearRad) + driftNm * Math.sin(trackRad);
    const northNm = baseDistNm * Math.cos(bearRad) + driftNm * Math.cos(trackRad);

    // Compress far distances gently onto the 18..156m sky dome ring so nearby & regional flights both look great
    const rawDistNm = Math.hypot(eastNm, northNm);
    const clampedSceneDist = Math.min(156, Math.max(16, rawDistNm * NM_TO_SCENE_M));
    const dirScale = rawDistNm > 1e-4 ? clampedSceneDist / rawDistNm : 0;

    const gx = HOUSE_CENTER_X + eastNm * dirScale;
    const gz = HOUSE_CENTER_Z - northNm * dirScale;
    const clampedAlt = Math.max(400, Math.min(44_000, flight.alt_ft));
    const gy = 24 + (clampedAlt / 44_000) * 54;

    return {
        pos: [gx, gy, gz],
        headingRad: trackRad,
    };
}

function buildMiniatureAircraftMesh(
    hex: string,
    selected: boolean,
): {
    holder: THREE.Group;
    strobeMat: THREE.MeshBasicMaterial;
} {
    const holder = new THREE.Group();
    holder.userData.twinFlightHex = hex;

    const bodyMat = new THREE.MeshStandardMaterial({
        color: selected ? 0xfbbf24 : 0xf8fafc,
        emissive: selected ? 0xf59e0b : 0xe2e8f0,
        emissiveIntensity: selected ? 0.65 : 0.28,
        roughness: 0.35,
        metalness: 0.25,
    });

    // Fuselage pointing along -Z (North when rotation.y = 0)
    const fuselageGeom = new THREE.CylinderGeometry(0.18, 0.24, 2.7, 10);
    fuselageGeom.rotateX(Math.PI / 2);
    const fuselage = new THREE.Mesh(fuselageGeom, bodyMat);
    fuselage.userData.twinFlightHex = hex;
    holder.add(fuselage);

    // Swept main wings
    const wingShape = new THREE.Shape();
    wingShape.moveTo(0, -0.35);
    wingShape.lineTo(1.75, 0.45);
    wingShape.lineTo(1.75, 0.72);
    wingShape.lineTo(0, 0.28);
    wingShape.lineTo(-1.75, 0.72);
    wingShape.lineTo(-1.75, 0.45);
    wingShape.closePath();
    const wingGeom = new THREE.ShapeGeometry(wingShape);
    wingGeom.rotateX(Math.PI / 2);
    const wings = new THREE.Mesh(wingGeom, bodyMat);
    wings.position.y = 0.02;
    wings.userData.twinFlightHex = hex;
    holder.add(wings);

    // Vertical tail stabilizer
    const tailGeom = new THREE.BoxGeometry(0.08, 0.65, 0.55);
    const tail = new THREE.Mesh(tailGeom, bodyMat);
    tail.position.set(0, 0.35, 1.05);
    tail.userData.twinFlightHex = hex;
    holder.add(tail);

    // Aviation nav lights: red port (-X), green starboard (+X), blinking white tail strobe
    const navGeom = new THREE.SphereGeometry(0.14, 8, 8);
    const redMat = new THREE.MeshBasicMaterial({ color: 0xf43f5e, fog: false });
    const greenMat = new THREE.MeshBasicMaterial({ color: 0x22c55e, fog: false });
    const strobeMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9,
        fog: false,
    });

    const portLight = new THREE.Mesh(navGeom, redMat);
    portLight.position.set(-1.72, 0.05, 0.56);
    holder.add(portLight);

    const stbdLight = new THREE.Mesh(navGeom, greenMat);
    stbdLight.position.set(1.72, 0.05, 0.56);
    holder.add(stbdLight);

    const strobe = new THREE.Mesh(navGeom, strobeMat);
    strobe.position.set(0, 0.68, 1.12);
    holder.add(strobe);

    // Soft fading contrail ribbon behind aircraft (+Z in local plane frame)
    const trailLen = 18;
    const trailVerts = new Float32Array([
        -0.38,
        0,
        1.4,
        -0.55,
        0,
        1.4 + trailLen,
        0.38,
        0,
        1.4,
        0.55,
        0,
        1.4 + trailLen,
    ]);
    const trailGeom = new THREE.BufferGeometry();
    trailGeom.setAttribute("position", new THREE.BufferAttribute(trailVerts, 3));
    const trailMat = new THREE.LineBasicMaterial({
        color: selected ? 0xfde68a : 0xe2e8f0,
        transparent: true,
        opacity: selected ? 0.55 : 0.28,
        depthWrite: false,
        fog: false,
    });
    const trail = new THREE.LineSegments(trailGeom, trailMat);
    holder.add(trail);

    return { holder, strobeMat };
}

interface ActiveFlightNode {
    flight: TwinFlight;
    holder: THREE.Group;
    strobeMat: THREE.MeshBasicMaterial;
    phaseOffset: number;
}

/**
 * Renders live nearby ADS-B aircraft gliding smoothly across the 3D House sky airspace
 * with blinking aviation nav strobes & contrails.
 */
export class TwinFlightsRig {
    public readonly group = new THREE.Group();
    private nodes: ActiveFlightNode[] = [];
    private fetchedAtMs = Date.now();

    constructor() {
        this.group.name = "twin:live_flights";
        this.group.visible = false;
    }

    public get hasFlights(): boolean {
        return this.group.visible && this.nodes.length > 0;
    }

    public syncFlights(
        flights: ReadonlyArray<TwinFlight>,
        fetchedAtMs: number,
        selectedHex: string | null,
        visible: boolean,
    ): void {
        this.clearNodes();
        this.group.visible = visible;
        this.fetchedAtMs = fetchedAtMs || Date.now();
        if (!visible || flights.length === 0) return;

        flights.slice(0, 18).forEach((flight, idx) => {
            const { holder, strobeMat } = buildMiniatureAircraftMesh(flight.hex, flight.hex === selectedHex);
            const { pos, headingRad } = projectFlightToGltf(flight, 0);
            holder.position.set(pos[0], pos[1], pos[2]);
            // Local aircraft nose points along -Z (North); clockwise compass heading rotates by -headingRad around Y
            holder.rotation.y = -headingRad;
            // Subtle climb/descent pitch attitude
            const pitchRad = Math.max(-0.18, Math.min(0.18, (flight.vertical_rate_fpm / 3000) * 0.14));
            holder.rotation.x = pitchRad;
            this.group.add(holder);
            this.nodes.push({
                flight,
                holder,
                strobeMat,
                phaseOffset: (idx * 0.37) % 1,
            });
        });
    }

    public updateFrame(nowMs: number, wallNowMs = Date.now()): void {
        if (!this.group.visible || this.nodes.length === 0) return;
        const elapsedSec = Math.max(0, Math.min(30, (wallNowMs - this.fetchedAtMs) * 0.001));
        for (const node of this.nodes) {
            const { pos } = projectFlightToGltf(node.flight, elapsedSec);
            node.holder.position.set(pos[0], pos[1], pos[2]);
            // Crisp aviation strobe blink (~1.2s cadence)
            const cycle = (nowMs / 1200 + node.phaseOffset) % 1;
            node.strobeMat.opacity = cycle < 0.14 ? 1.0 : 0.12;
        }
    }

    private clearNodes(): void {
        while (this.group.children.length > 0) {
            const child = this.group.children[0];
            if (!child) break;
            this.group.remove(child);
            child.traverse((obj) => {
                if (obj instanceof THREE.Mesh || obj instanceof THREE.LineSegments) {
                    obj.geometry?.dispose();
                    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                    for (const m of mats) m?.dispose();
                }
            });
        }
        this.nodes = [];
    }

    public dispose(): void {
        this.clearNodes();
    }
}
