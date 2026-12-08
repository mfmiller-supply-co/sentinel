import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import {
    buildingZUpToGltf,
    resolveTwinAssetUrl,
    type TwinEventActor,
    type TwinEventCameraPreset,
    type TwinEventEffect,
    type TwinSeasonalEvent,
} from "./twinTypes";

export interface SampledActorPose {
    positionGltf: [number, number, number];
    yawDeg: number;
    pitchDeg: number;
    rollDeg: number;
    action: string;
}

function lerpAngleDeg(a: number, b: number, t: number): number {
    const delta = ((((b - a) % 360) + 540) % 360) - 180;
    return a + delta * t;
}

function smoothstep01(t: number): number {
    const c = Math.max(0, Math.min(1, t));
    return c * c * (3 - 2 * c);
}

/**
 * Smoothly samples a choreographed `.stwin` event actor's 3D pose at playback time `tSec`
 * using Catmull-Rom spatial interpolation and shortest-arc Euler angle interpolation.
 */
export function sampleEventActorPose(actor: TwinEventActor, tSec: number): SampledActorPose | null {
    const kfs = actor.keyframes;
    if (!kfs || kfs.length === 0) return null;
    if (kfs.length === 1) {
        const k0 = kfs[0]!;
        return {
            positionGltf: buildingZUpToGltf(k0.pos_bldg_z_up[0], k0.pos_bldg_z_up[1], k0.pos_bldg_z_up[2]),
            yawDeg: k0.yaw_deg,
            pitchDeg: k0.pitch_deg,
            rollDeg: k0.roll_deg,
            action: k0.action ?? "active",
        };
    }

    const clamped = Math.max(kfs[0]!.t_s, Math.min(kfs[kfs.length - 1]!.t_s, tSec));
    let segIdx = 0;
    for (let i = 0; i < kfs.length - 1; i += 1) {
        if (clamped >= kfs[i]!.t_s && clamped <= kfs[i + 1]!.t_s) {
            segIdx = i;
            break;
        }
    }

    const k0 = kfs[Math.max(0, segIdx - 1)]!;
    const k1 = kfs[segIdx]!;
    const k2 = kfs[Math.min(kfs.length - 1, segIdx + 1)]!;
    const k3 = kfs[Math.min(kfs.length - 1, segIdx + 2)]!;

    const span = Math.max(1e-4, k2.t_s - k1.t_s);
    const u = Math.max(0, Math.min(1, (clamped - k1.t_s) / span));
    const u2 = u * u;
    const u3 = u2 * u;

    // Centripetal-like Catmull-Rom blend for butter-smooth curved sleigh flights & ghost orbits
    const cr = (p0: number, p1: number, p2: number, p3: number) =>
        0.5 *
        (2 * p1 + (-p0 + p2) * u + (2 * p0 - 5 * p1 + 4 * p2 - p3) * u2 + (-p0 + 3 * p1 - 3 * p2 + p3) * u3);

    const bx = cr(k0.pos_bldg_z_up[0], k1.pos_bldg_z_up[0], k2.pos_bldg_z_up[0], k3.pos_bldg_z_up[0]);
    const by = cr(k0.pos_bldg_z_up[1], k1.pos_bldg_z_up[1], k2.pos_bldg_z_up[1], k3.pos_bldg_z_up[1]);
    const bz = cr(k0.pos_bldg_z_up[2], k1.pos_bldg_z_up[2], k2.pos_bldg_z_up[2], k3.pos_bldg_z_up[2]);

    const su = smoothstep01(u);
    return {
        positionGltf: buildingZUpToGltf(bx, by, bz),
        yawDeg: lerpAngleDeg(k1.yaw_deg, k2.yaw_deg, su),
        pitchDeg: k1.pitch_deg + (k2.pitch_deg - k1.pitch_deg) * su,
        rollDeg: k1.roll_deg + (k2.roll_deg - k1.roll_deg) * su,
        action: u > 0.72 && k2.action ? k2.action : (k1.action ?? k2.action ?? "active"),
    };
}

/**
 * Converts a `.stwin` event camera preset (`target_bldg_z_up`, `yaw_deg`, `pitch_deg`, `dist_m`)
 * into a Three.js glTF Y-up `{ target, position }` fly-to pose.
 */
export function computeEventCameraPose(preset: TwinEventCameraPreset): {
    target: [number, number, number];
    position: [number, number, number];
} {
    const [tx, ty, tz] = buildingZUpToGltf(
        preset.target_bldg_z_up[0],
        preset.target_bldg_z_up[1],
        preset.target_bldg_z_up[2],
    );
    const yawRad = (preset.yaw_deg * Math.PI) / 180;
    const pitchRad = (Math.max(6, Math.min(72, preset.pitch_deg)) * Math.PI) / 180;
    const dist = Math.max(8, Math.min(62, preset.dist_m));
    const horiz = dist * Math.cos(pitchRad);
    return {
        target: [tx, ty, tz],
        position: [
            tx + horiz * Math.sin(yawRad),
            ty + dist * Math.sin(pitchRad),
            tz + horiz * Math.cos(yawRad),
        ],
    };
}

export interface SantaTrackerStatus {
    isChristmasEve: boolean;
    isChristmasMorning: boolean;
    arrived: boolean;
    countdownLabel: string;
    etaShort: string;
    statusLine: string;
}

/**
 * Computes a live Christmas Eve Santa Tracker countdown to local midnight (Dec 24 -> Dec 25).
 * On other days, reports days until Christmas Eve so families can preview anytime.
 */
export function computeSantaTrackerStatus(now: Date = new Date()): SantaTrackerStatus {
    const month = now.getMonth(); // 0-indexed (11 = December)
    const day = now.getDate();

    if (month === 11 && day === 24) {
        const midnight = new Date(now.getFullYear(), 11, 25, 0, 0, 0, 0);
        const remMs = Math.max(0, midnight.getTime() - now.getTime());
        const totalSec = Math.floor(remMs / 1000);
        const hrs = Math.floor(totalSec / 3600);
        const mins = Math.floor((totalSec % 3600) / 60);
        const secs = totalSec % 60;
        const pad = (n: number) => String(n).padStart(2, "0");
        return {
            isChristmasEve: true,
            isChristmasMorning: false,
            arrived: remMs === 0,
            countdownLabel: `${pad(hrs)}:${pad(mins)}:${pad(secs)}`,
            etaShort: remMs === 0 ? "ON ROOF NOW!" : `ETA ${hrs}h ${pad(mins)}m`,
            statusLine:
                remMs === 0
                    ? "Santa's sleigh just touched down on the roof!"
                    : "Tracking Rudolph's beacon en route to your home",
        };
    }

    if (month === 11 && day === 25) {
        return {
            isChristmasEve: false,
            isChristmasMorning: true,
            arrived: true,
            countdownLabel: "00:00:00",
            etaShort: "GIFTS DELIVERED!",
            statusLine: "Santa visited overnight — replay the rooftop touchdown anytime!",
        };
    }

    const targetYear = month === 11 && day > 25 ? now.getFullYear() + 1 : now.getFullYear();
    const target = new Date(targetYear, 11, 24, 23, 59, 59, 0);
    const days = Math.max(1, Math.ceil((target.getTime() - now.getTime()) / 86_400_000));
    return {
        isChristmasEve: false,
        isChristmasMorning: false,
        arrived: false,
        countdownLabel: `${days}d`,
        etaShort: `${days}d to Christmas Eve`,
        statusLine: "Preview mode ready — launch Santa's Roof Landing anytime!",
    };
}

export function formatEventActionLabel(action: string | undefined): string {
    switch (action) {
        case "approach":
            return "Inbound Approach";
        case "bank":
            return "Banking Over Pines";
        case "final_approach":
            return "Final Descent";
        case "touchdown":
            return "Touchdown!";
        case "deliver_gifts":
            return "Delivering Gifts";
        case "takeoff":
            return "Liftoff!";
        case "depart":
            return "Departing Skyward";
        case "hover":
            return "Circling House";
        default:
            return "Live 3D Event";
    }
}

function makeGlowSpriteTexture(): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const g = ctx.createRadialGradient(32, 32, 1, 32, 32, 31);
        g.addColorStop(0, "rgba(255,255,255,1)");
        g.addColorStop(0.28, "rgba(255,255,255,0.8)");
        g.addColorStop(0.65, "rgba(255,255,255,0.18)");
        g.addColorStop(1, "rgba(255,255,255,0)");
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
}

function disposeGroupChildren(group: THREE.Group): void {
    while (group.children.length > 0) {
        const child = group.children[0];
        if (!child) break;
        group.remove(child);
        child.traverse((obj) => {
            if (
                obj instanceof THREE.Mesh ||
                obj instanceof THREE.Line ||
                obj instanceof THREE.Points ||
                obj instanceof THREE.LineSegments
            ) {
                obj.geometry?.dispose();
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                for (const m of mats) {
                    if (m) m.dispose();
                }
            } else if (obj instanceof THREE.Sprite) {
                obj.material?.dispose();
            }
        });
    }
}

interface BakedActorPath {
    startT: number;
    endT: number;
    stepT: number;
    sampleCount: number;
    /** Flat [x, y, z, ...] in glTF coordinates */
    coords: Float32Array;
}

function bakeActorPath(actor: TwinEventActor, durationSec: number): BakedActorPath | null {
    const kfs = actor.keyframes;
    if (!kfs || kfs.length === 0) return null;
    const startT = kfs[0]!.t_s;
    const endT = Math.max(startT, kfs[kfs.length - 1]!.t_s, durationSec);
    const stepT = 0.1; // 10 Hz LUT -> sub-centimeter linear accuracy, 0 allocations at 60fps
    const sampleCount = Math.max(2, Math.ceil((endT - startT) / stepT) + 1);
    const coords = new Float32Array(sampleCount * 3);
    for (let i = 0; i < sampleCount; i += 1) {
        const t = Math.min(endT, startT + i * stepT);
        const pose = sampleEventActorPose(actor, t);
        if (pose) {
            coords[i * 3 + 0] = pose.positionGltf[0];
            coords[i * 3 + 1] = pose.positionGltf[1];
            coords[i * 3 + 2] = pose.positionGltf[2];
        }
    }
    return { startT, endT, stepT, sampleCount, coords };
}

function sampleBakedPosition(baked: BakedActorPath, tSec: number, out: Float32Array, outIdx: number): void {
    const clamped = Math.max(baked.startT, Math.min(baked.endT, tSec));
    const f = (clamped - baked.startT) / baked.stepT;
    const i0 = Math.min(baked.sampleCount - 1, Math.max(0, Math.floor(f)));
    const i1 = Math.min(baked.sampleCount - 1, i0 + 1);
    const a = f - i0;
    const c = baked.coords;
    const o0 = i0 * 3;
    const o1 = i1 * 3;
    out[outIdx + 0] = c[o0 + 0]! + (c[o1 + 0]! - c[o0 + 0]!) * a;
    out[outIdx + 1] = c[o0 + 1]! + (c[o1 + 1]! - c[o0 + 1]!) * a;
    out[outIdx + 2] = c[o0 + 2]! + (c[o1 + 2]! - c[o0 + 2]!) * a;
}

interface ActorRuntime {
    spec: TwinEventActor;
    holder: THREE.Group;
    loadedModel: THREE.Object3D | null;
    auraSprite: THREE.Sprite;
    rudolphSprite: THREE.Sprite | null;
    trailPoints: THREE.Points | null;
    trailPositions: Float32Array | null;
    bakedPath: BakedActorPath | null;
}

interface EffectRuntime {
    spec: TwinEventEffect;
    points: THREE.Points;
    positions: Float32Array;
    baseSeeds: Float32Array;
    mat: THREE.PointsMaterial;
    flashSprite: THREE.Sprite | null;
    centerGltf: [number, number, number];
}

/**
 * Self-contained Three.js 3D Seasonal Events & Santa Tracker Rig.
 * Loads `.stwin` event actor GLBs (Santa's Sleigh & Rudolph, Halloween Ghost, Fireworks),
 * drives smooth Catmull-Rom keyframe trajectories, and renders stardust ribbons,
 * Rudolph's red beacon, roof sparkles, fireflies, and 3D firework bursts.
 */
export class TwinEventsRig {
    public readonly group = new THREE.Group();
    private readonly loader = new GLTFLoader();
    private readonly releaseId: string;
    private readonly glbCache = new Map<string, Promise<ArrayBuffer>>();
    private readonly glowTex: THREE.CanvasTexture;
    private activeEvent: TwinSeasonalEvent | null = null;
    private actors: ActorRuntime[] = [];
    private effects: EffectRuntime[] = [];
    private loadGeneration = 0;
    private disposed = false;

    constructor(releaseId: string) {
        this.releaseId = releaseId;
        this.group.name = "twin:seasonal_events";
        this.glowTex = makeGlowSpriteTexture();
    }

    public get hasActiveEvent(): boolean {
        return this.activeEvent !== null;
    }

    public setEvent(ev: TwinSeasonalEvent | null): void {
        if (this.activeEvent?.event_id === ev?.event_id) return;
        this.loadGeneration += 1;
        const gen = this.loadGeneration;
        this.activeEvent = ev;
        this.actors = [];
        this.effects = [];
        disposeGroupChildren(this.group);

        if (!ev) return;

        // 1. Mount choreographed 3D actors (zero dynamic PointLights so Three.js NEVER recompiles scene shaders!)
        for (const actor of ev.actors) {
            const holder = new THREE.Group();
            holder.name = `event_actor:${actor.actor_id}`;
            holder.rotation.order = "YXZ";
            const scale = actor.scale && actor.scale > 0 ? actor.scale : 1.0;
            holder.scale.setScalar(scale);

            // Soft additive golden/accent halo aura around actor (0 shader recompilations, 0 per-pixel light loops)
            const accentHex = actor.trail_color_hex || "#FFD76A";
            const auraSprite = new THREE.Sprite(
                new THREE.SpriteMaterial({
                    map: this.glowTex,
                    color: accentHex,
                    transparent: true,
                    opacity: 0.44,
                    blending: THREE.AdditiveBlending,
                    depthWrite: false,
                    toneMapped: false,
                }),
            );
            auraSprite.position.set(0, 0.75, 0);
            auraSprite.scale.setScalar(3.2);
            auraSprite.renderOrder = 6;
            holder.add(auraSprite);

            // Rudolph glowing red nose beacon ahead of sleigh (-Z forward in glTF)
            let rudolphSprite: THREE.Sprite | null = null;
            if (actor.rudolph_nose_hex) {
                rudolphSprite = new THREE.Sprite(
                    new THREE.SpriteMaterial({
                        map: this.glowTex,
                        color: actor.rudolph_nose_hex,
                        transparent: true,
                        opacity: 0.98,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        toneMapped: false,
                    }),
                );
                rudolphSprite.position.set(0, 0.65, -3.55);
                rudolphSprite.scale.setScalar(1.1);
                rudolphSprite.renderOrder = 8;
                holder.add(rudolphSprite);
            }

            // Stardust / spectral particle ribbon behind flying actors
            const trailCount = 48;
            const trailPositions = new Float32Array(trailCount * 3);
            const trailGeom = new THREE.BufferGeometry();
            trailGeom.setAttribute("position", new THREE.BufferAttribute(trailPositions, 3));
            const trailMat = new THREE.PointsMaterial({
                map: this.glowTex,
                color: accentHex,
                size: 0.66,
                transparent: true,
                opacity: 0.9,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                toneMapped: false,
            });
            const trailPoints = new THREE.Points(trailGeom, trailMat);
            trailPoints.frustumCulled = false;
            trailPoints.renderOrder = 7;
            this.group.add(trailPoints);
            this.group.add(holder);

            const runtime: ActorRuntime = {
                spec: actor,
                holder,
                loadedModel: null,
                auraSprite,
                rudolphSprite,
                trailPoints,
                trailPositions,
                bakedPath: bakeActorPath(actor, ev.duration_s),
            };
            this.actors.push(runtime);

            // Stream the actor GLB from `.stwin` release
            const rawUrl = actor.glb_url ?? actor.glb_relative_path;
            if (rawUrl) {
                const resolvedUrl = resolveTwinAssetUrl(rawUrl, this.releaseId);
                void this.loadActorGlb(resolvedUrl, runtime, gen);
            }
        }

        // 2. Mount stationary/burst 3D effects (roof sparkles, tree gift magic, fireflies, fireworks)
        for (const eff of ev.effects) {
            if (
                eff.kind === "stardust_trail" ||
                eff.kind === "rudolph_nose_beacon" ||
                eff.kind === "ghost_orbit"
            ) {
                continue;
            }
            if (!eff.pos_bldg_z_up) continue;
            const centerGltf = buildingZUpToGltf(
                eff.pos_bldg_z_up[0],
                eff.pos_bldg_z_up[1],
                eff.pos_bldg_z_up[2],
            );
            const count = eff.kind === "firework_burst" ? 64 : eff.kind === "fireflies" ? 32 : 36;
            const positions = new Float32Array(count * 3);
            const baseSeeds = new Float32Array(count * 4);
            for (let i = 0; i < count; i += 1) {
                // Deterministic pseudo-random spherical directions & phase offsets
                const a = Math.sin(i * 12.9898 + 78.233) * 43758.5453;
                const b = Math.sin(i * 39.3468 + 11.135) * 24634.6345;
                const c = Math.sin(i * 73.156 + 52.712) * 61234.1234;
                const u = a - Math.floor(a);
                const v = b - Math.floor(b);
                const w = c - Math.floor(c);
                const theta = u * Math.PI * 2;
                const phi = Math.acos(2 * v - 1);
                baseSeeds[i * 4 + 0] = Math.sin(phi) * Math.cos(theta);
                baseSeeds[i * 4 + 1] = Math.cos(phi);
                baseSeeds[i * 4 + 2] = Math.sin(phi) * Math.sin(theta);
                baseSeeds[i * 4 + 3] = w;
            }
            const geom = new THREE.BufferGeometry();
            geom.setAttribute("position", new THREE.BufferAttribute(positions, 3));
            const mat = new THREE.PointsMaterial({
                map: this.glowTex,
                color: eff.color_hex || "#FFF2B2",
                size: eff.kind === "firework_burst" ? 0.98 : eff.kind === "fireflies" ? 0.48 : 0.68,
                transparent: true,
                opacity: 0,
                blending: THREE.AdditiveBlending,
                depthWrite: false,
                toneMapped: false,
            });
            const points = new THREE.Points(geom, mat);
            points.frustumCulled = false;
            points.renderOrder = 8;
            this.group.add(points);

            let flashSprite: THREE.Sprite | null = null;
            if (eff.kind === "firework_burst" || eff.kind === "roof_sparkle") {
                flashSprite = new THREE.Sprite(
                    new THREE.SpriteMaterial({
                        map: this.glowTex,
                        color: eff.color_hex || "#FFF2B2",
                        transparent: true,
                        opacity: 0,
                        blending: THREE.AdditiveBlending,
                        depthWrite: false,
                        toneMapped: false,
                    }),
                );
                flashSprite.position.set(centerGltf[0], centerGltf[1], centerGltf[2]);
                flashSprite.visible = false;
                flashSprite.renderOrder = 7;
                this.group.add(flashSprite);
            }

            this.effects.push({
                spec: eff,
                points,
                positions,
                baseSeeds,
                mat,
                flashSprite,
                centerGltf,
            });
        }
    }

    private async loadActorGlb(url: string, runtime: ActorRuntime, gen: number): Promise<void> {
        try {
            let req = this.glbCache.get(url);
            if (!req) {
                req = fetch(url, { credentials: "same-origin" }).then((r) => {
                    if (!r.ok) throw new Error(`HTTP ${r.status}`);
                    return r.arrayBuffer();
                });
                this.glbCache.set(url, req);
            }
            const buf = await req;
            if (this.disposed || this.loadGeneration !== gen) return;

            const gltfScene = await new Promise<THREE.Object3D>((resolve, reject) => {
                this.loader.parse(
                    buf.slice(0),
                    "",
                    (gltf) => resolve(gltf.scene),
                    (err) => reject(err instanceof Error ? err : new Error(String(err))),
                );
            });
            if (this.disposed || this.loadGeneration !== gen) return;

            // Keep emissive highlights punchy at night (Santa lanterns, Rudolph nose, ghost glow, firework star)
            gltfScene.traverse((obj) => {
                if (obj instanceof THREE.Mesh) {
                    obj.castShadow = false;
                    obj.receiveShadow = false;
                    const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                    for (const m of mats) {
                        if (m instanceof THREE.MeshStandardMaterial) {
                            const emSum = m.emissive.r + m.emissive.g + m.emissive.b;
                            if (emSum > 0.05) {
                                m.emissiveIntensity = Math.max(m.emissiveIntensity, 1.45);
                                m.toneMapped = false;
                            }
                        }
                    }
                }
            });
            runtime.loadedModel = gltfScene;
            runtime.holder.add(gltfScene);
        } catch {
            // Silently ignore transient fetch errors
        }
    }

    /** Updates all choreographed actor poses, stardust trails, sparkles, fireflies & fireworks at `tSec` */
    public updateAtTime(tSec: number, wallTimeSec: number): void {
        if (!this.activeEvent) return;

        for (const actor of this.actors) {
            const pose = sampleEventActorPose(actor.spec, tSec);
            if (!pose) continue;
            const [gx, gy, gz] = pose.positionGltf;

            // Gentle lifelike galloping/hover bob while airborne
            const isAirborne = pose.action !== "touchdown" && pose.action !== "deliver_gifts";
            const bob = isAirborne ? Math.sin(wallTimeSec * 4.2) * 0.12 : 0;
            actor.holder.position.set(gx, gy + bob, gz);

            // Forward axis of `.stwin` event GLBs is +Y (Building Z-up) -> -Z (glTF)
            actor.holder.rotation.set(
                (pose.pitchDeg * Math.PI) / 180,
                (-pose.yawDeg * Math.PI) / 180,
                (-pose.rollDeg * Math.PI) / 180,
            );

            const auraPulse = 0.92 + 0.12 * Math.sin(wallTimeSec * 3.6);
            actor.auraSprite.scale.setScalar(3.2 * auraPulse);

            if (actor.rudolphSprite) {
                const pulse = 0.85 + 0.34 * Math.sin(wallTimeSec * 7.5);
                actor.rudolphSprite.scale.setScalar(1.05 * pulse);
            }

            // Update glowing stardust / spectral ribbon trailing along [tSec - 2.6s .. tSec] (zero-allocation LUT!)
            if (actor.trailPoints && actor.trailPositions && actor.bakedPath) {
                const posArr = actor.trailPositions;
                const count = posArr.length / 3;
                const trailSpan = 2.6;
                const invCount = 1 / Math.max(1, count - 1);
                for (let i = 0; i < count; i += 1) {
                    const frac = i * invCount;
                    const sampleT = Math.max(0, tSec - frac * trailSpan);
                    const idx = i * 3;
                    sampleBakedPosition(actor.bakedPath, sampleT, posArr, idx);
                    const jitter = 0.25 + frac * 0.95;
                    posArr[idx + 0]! += Math.sin(i * 19.3 + wallTimeSec * 2.4) * jitter;
                    posArr[idx + 1]! +=
                        Math.cos(i * 11.7 + wallTimeSec * 1.9) * jitter * 0.55 - frac * 0.55 + 0.35;
                    posArr[idx + 2]! += Math.sin(i * 29.1 - wallTimeSec * 2.1) * jitter;
                }
                const attr = actor.trailPoints.geometry.getAttribute("position") as THREE.BufferAttribute;
                attr.needsUpdate = true;
            }
        }

        for (const eff of this.effects) {
            const { t_start_s, t_end_s, kind } = eff.spec;
            const active = tSec >= t_start_s && tSec <= t_end_s;
            eff.points.visible = active;
            if (!active) {
                if (eff.flashSprite) eff.flashSprite.visible = false;
                continue;
            }

            const span = Math.max(0.1, t_end_s - t_start_s);
            const prog = Math.max(0, Math.min(1, (tSec - t_start_s) / span));
            const [cx, cy, cz] = eff.centerGltf;
            const count = eff.positions.length / 3;

            if (kind === "firework_burst") {
                const expand = Math.pow(prog, 0.55) * 9.5;
                const droop = prog * prog * 3.8;
                eff.mat.opacity = Math.max(0, (1 - prog * prog) * 0.98);
                if (eff.flashSprite) {
                    const flashStrength = prog < 0.28 ? 1 - prog / 0.28 : 0;
                    eff.flashSprite.visible = flashStrength > 0.02;
                    if (eff.flashSprite.visible) {
                        eff.flashSprite.scale.setScalar(2.6 + prog * 12.0);
                        eff.flashSprite.material.opacity = flashStrength * 0.85;
                    }
                }
                for (let i = 0; i < count; i += 1) {
                    const dx = eff.baseSeeds[i * 4 + 0]!;
                    const dy = eff.baseSeeds[i * 4 + 1]!;
                    const dz = eff.baseSeeds[i * 4 + 2]!;
                    const speed = 0.55 + eff.baseSeeds[i * 4 + 3]! * 0.65;
                    eff.positions[i * 3 + 0] = cx + dx * expand * speed;
                    eff.positions[i * 3 + 1] = cy + dy * expand * speed - droop;
                    eff.positions[i * 3 + 2] = cz + dz * expand * speed;
                }
            } else if (kind === "fireflies") {
                eff.mat.opacity = 0.62 + 0.34 * Math.sin(wallTimeSec * 3.2);
                for (let i = 0; i < count; i += 1) {
                    const dx = eff.baseSeeds[i * 4 + 0]!;
                    const dy = eff.baseSeeds[i * 4 + 1]!;
                    const dz = eff.baseSeeds[i * 4 + 2]!;
                    const seed = eff.baseSeeds[i * 4 + 3]!;
                    const radius = 2.4 + seed * 5.2;
                    eff.positions[i * 3 + 0] = cx + dx * radius + Math.sin(wallTimeSec * 0.9 + i) * 0.7;
                    eff.positions[i * 3 + 1] = Math.max(
                        0.4,
                        cy + dy * 1.4 + Math.sin(wallTimeSec * 1.4 + seed * 8) * 0.45,
                    );
                    eff.positions[i * 3 + 2] = cz + dz * radius + Math.cos(wallTimeSec * 0.8 + i) * 0.7;
                }
            } else {
                // roof_sparkle & tree_gifts_reveal: rising swirling golden/emerald magic stars
                const fade = Math.sin(prog * Math.PI);
                eff.mat.opacity = Math.max(0.15, fade * 0.95);
                if (eff.flashSprite) {
                    eff.flashSprite.visible = fade > 0.05;
                    if (eff.flashSprite.visible) {
                        eff.flashSprite.scale.setScalar(3.4 + fade * 2.2);
                        eff.flashSprite.material.opacity = fade * 0.52;
                    }
                }
                for (let i = 0; i < count; i += 1) {
                    const seed = eff.baseSeeds[i * 4 + 3]!;
                    const angle = wallTimeSec * 1.8 + i * 0.55;
                    const rad = 0.8 + seed * 3.2;
                    const rise = ((prog * 1.6 + seed) % 1) * 3.2;
                    eff.positions[i * 3 + 0] = cx + Math.cos(angle) * rad;
                    eff.positions[i * 3 + 1] = cy + rise;
                    eff.positions[i * 3 + 2] = cz + Math.sin(angle) * rad;
                }
            }

            const attr = eff.points.geometry.getAttribute("position") as THREE.BufferAttribute;
            attr.needsUpdate = true;
        }
    }

    public dispose(): void {
        this.disposed = true;
        this.loadGeneration += 1;
        this.actors = [];
        this.effects = [];
        disposeGroupChildren(this.group);
        this.glowTex.dispose();
    }
}

export interface ClipRecorderHandle {
    stopAndDownload: () => Promise<boolean>;
    cancel: () => void;
}

/**
 * Records the live 3D WebGL canvas with a clean animated title/subtitle card overlay
 * via `canvas.captureStream(30)` + `MediaRecorder`, then auto-downloads an MP4/WebM clip.
 */
export function startEventClipRecording(opts: {
    sourceCanvas: HTMLCanvasElement;
    event: TwinSeasonalEvent;
    fps?: number;
    /** Optional post-render hook from TwinEngine so frames copy right after `renderer.render()` (zero black WebGL frames!) */
    registerPostRender?: (sink: ((canvas: HTMLCanvasElement) => void) | null) => void;
}): ClipRecorderHandle | null {
    if (typeof window === "undefined" || typeof MediaRecorder === "undefined") return null;

    const { sourceCanvas, event, fps = 30, registerPostRender } = opts;
    const width = Math.min(1920, Math.max(640, sourceCanvas.width || 1280));
    const height = Math.min(1080, Math.max(360, sourceCanvas.height || 720));

    const comp = document.createElement("canvas");
    comp.width = width;
    comp.height = height;
    const ctx = comp.getContext("2d");
    if (!ctx) return null;

    const mimeCandidates = [
        "video/mp4;codecs=avc1.42E01E",
        "video/mp4",
        "video/webm;codecs=vp9",
        "video/webm;codecs=vp8",
        "video/webm",
    ];
    const mimeType = mimeCandidates.find((m) => MediaRecorder.isTypeSupported(m)) ?? "";
    const stream = comp.captureStream(fps);
    const recorder = mimeType
        ? new MediaRecorder(stream, { mimeType, videoBitsPerSecond: 6_000_000 })
        : new MediaRecorder(stream);

    const chunks: Blob[] = [];
    recorder.ondataavailable = (ev) => {
        if (ev.data && ev.data.size > 0) chunks.push(ev.data);
    };

    let rafId = 0;
    let stopped = false;
    const startedAt = performance.now();
    const titleCard = event.clip_export?.title_card ?? event.title;
    const subtitleCard = event.clip_export?.subtitle_card ?? event.subtitle ?? "";

    const paintFromSource = (canvasEl: HTMLCanvasElement) => {
        if (stopped) return;
        const elapsedS = (performance.now() - startedAt) * 0.001;
        ctx.drawImage(canvasEl, 0, 0, width, height);

        // Draw crisp cinematic title banner during first 3.2s and closing 2.4s
        const inIntro = elapsedS < 3.2;
        const inOutro = elapsedS > Math.max(4, event.duration_s - 2.4);
        const cardAlpha = inIntro
            ? Math.min(1, elapsedS < 0.4 ? elapsedS / 0.4 : Math.max(0, (3.2 - elapsedS) / 0.6))
            : inOutro
              ? Math.min(1, (elapsedS - Math.max(4, event.duration_s - 2.4)) / 0.5)
              : 0;

        if (cardAlpha > 0.02) {
            ctx.save();
            ctx.globalAlpha = cardAlpha;
            const grad = ctx.createLinearGradient(0, height - 150, 0, height);
            grad.addColorStop(0, "rgba(9, 9, 11, 0)");
            grad.addColorStop(1, "rgba(9, 9, 11, 0.84)");
            ctx.fillStyle = grad;
            ctx.fillRect(0, height - 150, width, 150);

            const titleSize = Math.round(Math.max(22, Math.min(40, width * 0.028)));
            const subSize = Math.round(Math.max(14, Math.min(22, width * 0.015)));
            ctx.font = `700 ${titleSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
            ctx.fillStyle = "#ffffff";
            ctx.textAlign = "left";
            ctx.fillText(titleCard, 36, height - 56);
            if (subtitleCard) {
                ctx.font = `500 ${subSize}px -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif`;
                ctx.fillStyle = "rgba(253, 224, 71, 0.94)";
                ctx.fillText(subtitleCard, 36, height - 26);
            }
            ctx.restore();
        }
    };

    recorder.start(250);
    if (registerPostRender) {
        registerPostRender(paintFromSource);
    } else {
        const tick = () => {
            if (stopped) return;
            paintFromSource(sourceCanvas);
            rafId = window.requestAnimationFrame(tick);
        };
        rafId = window.requestAnimationFrame(tick);
    }

    return {
        stopAndDownload: () =>
            new Promise<boolean>((resolve) => {
                if (stopped) {
                    resolve(false);
                    return;
                }
                stopped = true;
                registerPostRender?.(null);
                window.cancelAnimationFrame(rafId);
                recorder.onstop = () => {
                    stream.getTracks().forEach((t) => t.stop());
                    if (chunks.length === 0) {
                        resolve(false);
                        return;
                    }
                    const isMp4 = mimeType.includes("mp4");
                    const blob = new Blob(chunks, { type: mimeType || "video/webm" });
                    const url = URL.createObjectURL(blob);
                    const a = document.createElement("a");
                    a.href = url;
                    a.download = `Sentinel_${event.event_id}.${isMp4 ? "mp4" : "webm"}`;
                    document.body.appendChild(a);
                    a.click();
                    a.remove();
                    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
                    resolve(true);
                };
                try {
                    recorder.stop();
                } catch {
                    resolve(false);
                }
            }),
        cancel: () => {
            if (stopped) return;
            stopped = true;
            registerPostRender?.(null);
            window.cancelAnimationFrame(rafId);
            stream.getTracks().forEach((t) => t.stop());
            try {
                if (recorder.state !== "inactive") recorder.stop();
            } catch {
                // ignore
            }
        },
    };
}
