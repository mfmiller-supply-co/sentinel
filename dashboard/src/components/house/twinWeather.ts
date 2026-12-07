import * as THREE from "three";
import type { TwinAtmosphereState } from "./twinAtmosphere";

export interface TwinWeatherSurfaceUniforms {
    uTwinSnow: { value: number };
    uTwinWetness: { value: number };
}

const HOUSE_CENTER_X = 13.1;
const HOUSE_CENTER_Z = -4.5;
const VOLUME_HALF_X = 20;
const VOLUME_HALF_Z = 18;
const VOLUME_MAX_Y = 21;

function createSeededRng(seed: number): () => number {
    let s = seed >>> 0;
    return () => {
        s = (s + 0x6d2b79f5) >>> 0;
        let t = Math.imul(s ^ (s >>> 15), 1 | s);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

/**
 * Injects GPU-accelerated, zero-z-fighting snow buildup and rain wetness sheen into
 * exterior & site PBR materials (`fl_site`, `fl_exterior`).
 * - Snow builds up accurately by surface slope (flat ground/rails dust first; pitched roofs
 *   blanket as snow depth increases; vertical walls & eaves stay snow-free).
 * - Rain darkens porous surfaces and lowers roughness on upward-facing planes for wet sheen.
 */
export function attachExteriorWeatherShader(
    mat: THREE.MeshStandardMaterial,
    uniforms: TwinWeatherSurfaceUniforms,
): void {
    if (mat.userData.twinWeatherHooked) return;
    mat.userData.twinWeatherHooked = true;
    const prevOnBeforeCompile = mat.onBeforeCompile;
    mat.customProgramCacheKey = () => "sentinel-twin-exterior-weather-v1";
    mat.onBeforeCompile = (shader, renderer) => {
        prevOnBeforeCompile?.call(mat, shader, renderer);
        shader.uniforms.uTwinSnow = uniforms.uTwinSnow;
        shader.uniforms.uTwinWetness = uniforms.uTwinWetness;

        shader.vertexShader = shader.vertexShader
            .replace(
                "#include <common>",
                `#include <common>
varying vec3 vTwinWorldNormal;
varying vec3 vTwinWorldPos;`,
            )
            .replace(
                "#include <worldpos_vertex>",
                `#include <worldpos_vertex>
vec4 twinWp = modelMatrix * vec4(transformed, 1.0);
vTwinWorldPos = twinWp.xyz;
vTwinWorldNormal = normalize(mat3(modelMatrix) * objectNormal);`,
            );

        shader.fragmentShader = shader.fragmentShader
            .replace(
                "#include <common>",
                `#include <common>
uniform float uTwinSnow;
uniform float uTwinWetness;
varying vec3 vTwinWorldNormal;
varying vec3 vTwinWorldPos;`,
            )
            .replace(
                "#include <color_fragment>",
                `#include <color_fragment>
float twinUp = clamp(dot(normalize(vTwinWorldNormal), vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
float twinDrift = 0.5 + 0.5 * sin(vTwinWorldPos.x * 0.58 + sin(vTwinWorldPos.z * 0.42)) * cos(vTwinWorldPos.z * 0.51);
float twinSnowThresh = mix(0.84, 0.34, clamp(uTwinSnow, 0.0, 1.0));
float twinSnowMask = smoothstep(twinSnowThresh - 0.14, twinSnowThresh + 0.18, twinUp + (twinDrift - 0.45) * 0.18) * smoothstep(0.02, 0.22, uTwinSnow);
float twinWetMask = smoothstep(0.28, 0.85, twinUp) * clamp(uTwinWetness, 0.0, 1.0) * (1.0 - twinSnowMask);
diffuseColor.rgb *= mix(1.0, 0.74, twinWetMask * 0.75);
vec3 twinSnowTint = mix(vec3(0.86, 0.91, 0.97), vec3(0.95, 0.98, 1.0), twinDrift);
diffuseColor.rgb = mix(diffuseColor.rgb, twinSnowTint, clamp(twinSnowMask * (0.55 + 0.45 * uTwinSnow), 0.0, 0.95));`,
            )
            .replace(
                "#include <roughnessmap_fragment>",
                `#include <roughnessmap_fragment>
float twinUpR = clamp(dot(normalize(vTwinWorldNormal), vec3(0.0, 1.0, 0.0)), 0.0, 1.0);
float twinPuddleNoise = 0.5 + 0.5 * sin(vTwinWorldPos.x * 0.85 + cos(vTwinWorldPos.z * 0.72)) * cos(vTwinWorldPos.z * 0.78);
float twinWetR = smoothstep(0.32, 0.88, twinUpR) * clamp(uTwinWetness, 0.0, 1.0);
float twinPuddleSpot = smoothstep(0.55, 0.86, twinPuddleNoise) * twinWetR;
roughnessFactor = mix(roughnessFactor, 0.18, twinWetR * 0.65);
roughnessFactor = mix(roughnessFactor, 0.05, twinPuddleSpot * 0.85);
float twinSnowR = smoothstep(mix(0.84, 0.34, clamp(uTwinSnow, 0.0, 1.0)), 0.96, twinUpR) * smoothstep(0.05, 0.35, uTwinSnow);
roughnessFactor = mix(roughnessFactor, 0.78, twinSnowR * 0.75);`,
            );
    };
    mat.needsUpdate = true;
}

function makeSoftCircleTexture(innerColor: string, outerColor: string): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 64;
    canvas.height = 64;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const g = ctx.createRadialGradient(32, 32, 2, 32, 32, 30);
        g.addColorStop(0, innerColor);
        g.addColorStop(0.55, innerColor);
        g.addColorStop(1, outerColor);
        ctx.fillStyle = g;
        ctx.fillRect(0, 0, 64, 64);
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.needsUpdate = true;
    return tex;
}

function makePuddleAlphaTexture(seed: number): THREE.CanvasTexture {
    const canvas = document.createElement("canvas");
    canvas.width = 128;
    canvas.height = 128;
    const ctx = canvas.getContext("2d");
    if (ctx) {
        const rng = createSeededRng(seed);
        ctx.clearRect(0, 0, 128, 128);
        // Overlapping organic lobes so puddles look natural, never circular stickers
        for (let i = 0; i < 6; i += 1) {
            const cx = 64 + (rng() - 0.5) * 34;
            const cy = 64 + (rng() - 0.5) * 34;
            const rx = 20 + rng() * 24;
            const ry = 16 + rng() * 22;
            const r = Math.max(rx, ry);
            ctx.save();
            ctx.translate(cx, cy);
            ctx.scale(rx / r, ry / r);
            const g = ctx.createRadialGradient(0, 0, r * 0.15, 0, 0, r);
            g.addColorStop(0, "rgba(255,255,255,0.92)");
            g.addColorStop(0.65, "rgba(255,255,255,0.55)");
            g.addColorStop(1, "rgba(255,255,255,0)");
            ctx.fillStyle = g;
            ctx.beginPath();
            ctx.arc(0, 0, r, 0, Math.PI * 2);
            ctx.fill();
            ctx.restore();
        }
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.needsUpdate = true;
    return tex;
}

interface PuddleSlot {
    mesh: THREE.Mesh;
    mat: THREE.MeshStandardMaterial;
    gx: number;
    gz: number;
    baseOpacity: number;
}

interface SplashSlot {
    mesh: THREE.Mesh;
    mat: THREE.MeshBasicMaterial;
    puddleIdx: number;
    offsetX: number;
    offsetZ: number;
    phase: number;
    speed: number;
}

/**
 * Lightweight, single-draw-call 3D precipitation + reflective puddles + storm lightning rig.
 */
export class TwinWeatherRig {
    public readonly group = new THREE.Group();
    public readonly surfaceUniforms: TwinWeatherSurfaceUniforms = {
        uTwinSnow: { value: 0 },
        uTwinWetness: { value: 0 },
    };

    private readonly rainLines: THREE.LineSegments;
    private readonly rainPositions: Float32Array;
    private readonly rainSpeeds: Float32Array;
    private readonly rainMat: THREE.LineBasicMaterial;
    private readonly rainCount = 420;

    private readonly snowPoints: THREE.Points;
    private readonly snowPositions: Float32Array;
    private readonly snowSpeeds: Float32Array;
    private readonly snowPhases: Float32Array;
    private readonly snowMat: THREE.PointsMaterial;
    private readonly snowCount = 520;

    private readonly puddlesGroup = new THREE.Group();
    private readonly puddles: PuddleSlot[] = [];
    private readonly splashes: SplashSlot[] = [];
    private readonly ownedTextures: THREE.Texture[] = [];

    private activeMode: "none" | "rain" | "snow" = "none";
    private isStorm = false;
    private precipIntensity = 0;
    private windSpeedMph = 6;
    private wetness = 0;
    private lastFrameMs = 0;
    private nextLightningAtMs = 0;
    private lightningUntilMs = 0;
    private puddlesSnapped = false;

    constructor() {
        this.group.name = "twin:weather_effects";
        this.group.visible = false;

        const rng = createSeededRng(20261208);

        // 1. Single-draw-call 3D Rain Streaks
        this.rainPositions = new Float32Array(this.rainCount * 6);
        this.rainSpeeds = new Float32Array(this.rainCount);
        for (let i = 0; i < this.rainCount; i += 1) {
            const x = HOUSE_CENTER_X + (rng() - 0.5) * VOLUME_HALF_X * 2;
            const y = rng() * VOLUME_MAX_Y;
            const z = HOUSE_CENTER_Z + (rng() - 0.5) * VOLUME_HALF_Z * 2;
            const len = 0.65 + rng() * 0.55;
            this.rainSpeeds[i] = 15 + rng() * 9;
            this.rainPositions[i * 6] = x;
            this.rainPositions[i * 6 + 1] = y;
            this.rainPositions[i * 6 + 2] = z;
            this.rainPositions[i * 6 + 3] = x + 0.08;
            this.rainPositions[i * 6 + 4] = y + len;
            this.rainPositions[i * 6 + 5] = z + 0.04;
        }
        const rainGeom = new THREE.BufferGeometry();
        rainGeom.setAttribute("position", new THREE.BufferAttribute(this.rainPositions, 3));
        this.rainMat = new THREE.LineBasicMaterial({
            color: 0xcbe2ff,
            transparent: true,
            opacity: 0.34,
            depthWrite: false,
        });
        this.rainLines = new THREE.LineSegments(rainGeom, this.rainMat);
        this.rainLines.visible = false;
        this.rainLines.frustumCulled = false;
        this.group.add(this.rainLines);

        // 2. Single-draw-call 3D Soft Snowflakes
        this.snowPositions = new Float32Array(this.snowCount * 3);
        this.snowSpeeds = new Float32Array(this.snowCount);
        this.snowPhases = new Float32Array(this.snowCount);
        for (let i = 0; i < this.snowCount; i += 1) {
            this.snowPositions[i * 3] = HOUSE_CENTER_X + (rng() - 0.5) * VOLUME_HALF_X * 2;
            this.snowPositions[i * 3 + 1] = rng() * VOLUME_MAX_Y;
            this.snowPositions[i * 3 + 2] = HOUSE_CENTER_Z + (rng() - 0.5) * VOLUME_HALF_Z * 2;
            this.snowSpeeds[i] = 1.2 + rng() * 1.4;
            this.snowPhases[i] = rng() * Math.PI * 2;
        }
        const snowTex = makeSoftCircleTexture("rgba(255,255,255,0.95)", "rgba(240,248,255,0)");
        this.ownedTextures.push(snowTex);
        const snowGeom = new THREE.BufferGeometry();
        snowGeom.setAttribute("position", new THREE.BufferAttribute(this.snowPositions, 3));
        this.snowMat = new THREE.PointsMaterial({
            map: snowTex,
            color: 0xf4f9ff,
            size: 0.22,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
            sizeAttenuation: true,
        });
        this.snowPoints = new THREE.Points(snowGeom, this.snowMat);
        this.snowPoints.visible = false;
        this.snowPoints.frustumCulled = false;
        this.group.add(this.snowPoints);

        // 3. Organic Reflective Rain Puddles + Raindrop Splash Rings (polygonOffset prevents z-fighting)
        const puddleAlphaA = makePuddleAlphaTexture(501);
        const puddleAlphaB = makePuddleAlphaTexture(709);
        this.ownedTextures.push(puddleAlphaA, puddleAlphaB);

        // Curated yard/driveway/patio puddle coordinates around the house perimeter (outside interior footprint)
        const puddleSpecs: Array<{ gx: number; gz: number; sx: number; sz: number; op: number }> = [
            { gx: 2.2, gz: 4.5, sx: 2.6, sz: 1.9, op: 0.62 },
            { gx: 5.5, gz: 7.4, sx: 3.1, sz: 2.1, op: 0.58 },
            { gx: 9.8, gz: 5.8, sx: 2.1, sz: 1.5, op: 0.54 },
            { gx: 15.6, gz: 6.4, sx: 2.4, sz: 1.7, op: 0.55 },
            { gx: 21.5, gz: 5.2, sx: 2.9, sz: 2.0, op: 0.6 },
            { gx: 26.2, gz: 1.5, sx: 2.3, sz: 1.8, op: 0.52 },
            { gx: -1.4, gz: 1.2, sx: 2.8, sz: 2.2, op: 0.6 },
            { gx: 1.2, gz: -9.8, sx: 2.5, sz: 1.8, op: 0.52 },
            { gx: 11.4, gz: -12.6, sx: 2.9, sz: 2.0, op: 0.56 },
            { gx: 18.8, gz: -11.4, sx: 2.6, sz: 1.9, op: 0.54 },
            { gx: 25.4, gz: -8.6, sx: 2.2, sz: 1.7, op: 0.5 },
            { gx: 13.5, gz: 9.2, sx: 3.3, sz: 2.1, op: 0.58 },
        ];
        const puddleGeom = new THREE.PlaneGeometry(1, 1);
        puddleGeom.rotateX(-Math.PI / 2);

        puddleSpecs.forEach((spec, idx) => {
            const mat = new THREE.MeshStandardMaterial({
                color: 0x3b4d63,
                roughness: 0.04,
                metalness: 0.42,
                alphaMap: idx % 2 === 0 ? puddleAlphaA : puddleAlphaB,
                transparent: true,
                opacity: 0,
                depthWrite: false,
                polygonOffset: true,
                polygonOffsetFactor: -3,
                polygonOffsetUnits: -3,
            });
            const mesh = new THREE.Mesh(puddleGeom, mat);
            mesh.position.set(spec.gx, 0.03, spec.gz);
            mesh.scale.set(spec.sx, 1, spec.sz);
            mesh.rotation.y = rng() * Math.PI * 2;
            mesh.receiveShadow = true;
            mesh.renderOrder = 2;
            this.puddlesGroup.add(mesh);
            this.puddles.push({ mesh, mat, gx: spec.gx, gz: spec.gz, baseOpacity: spec.op });
        });

        const splashGeom = new THREE.RingGeometry(0.06, 0.09, 18);
        splashGeom.rotateX(-Math.PI / 2);
        for (let i = 0; i < 12; i += 1) {
            const pIdx = i % this.puddles.length;
            const mat = new THREE.MeshBasicMaterial({
                color: 0xdbeafe,
                transparent: true,
                opacity: 0,
                side: THREE.DoubleSide,
                depthWrite: false,
            });
            const mesh = new THREE.Mesh(splashGeom, mat);
            mesh.renderOrder = 3;
            this.puddlesGroup.add(mesh);
            this.splashes.push({
                mesh,
                mat,
                puddleIdx: pIdx,
                offsetX: (rng() - 0.5) * 0.9,
                offsetZ: (rng() - 0.5) * 0.7,
                phase: rng(),
                speed: 0.9 + rng() * 0.85,
            });
        }

        this.puddlesGroup.visible = false;
        this.group.add(this.puddlesGroup);
    }

    public get hasActiveAnimation(): boolean {
        return this.group.visible && this.activeMode !== "none" && this.precipIntensity > 0.05;
    }

    public snapPuddlesToTerrain(snapFn: (gx: number, gz: number, fallbackY: number) => number): void {
        if (this.puddlesSnapped) return;
        let snappedAny = false;
        for (const p of this.puddles) {
            const y = snapFn(p.gx, p.gz, 0.0);
            if (Math.abs(y) > 0.001 || y === 0) {
                p.mesh.position.y = y + 0.028;
                snappedAny = true;
            }
        }
        if (snappedAny) {
            this.puddlesSnapped = true;
        }
    }

    public applyAtmosphere(atm: TwinAtmosphereState | null, liveExteriorActive: boolean): void {
        if (!liveExteriorActive || !atm) {
            this.group.visible = false;
            this.activeMode = "none";
            this.isStorm = false;
            this.surfaceUniforms.uTwinSnow.value = 0;
            this.surfaceUniforms.uTwinWetness.value = 0;
            return;
        }

        this.group.visible = true;
        this.surfaceUniforms.uTwinSnow.value = atm.snowAccumulation;
        this.surfaceUniforms.uTwinWetness.value = atm.wetness;
        this.wetness = atm.wetness;
        this.precipIntensity = atm.precipIntensity;
        this.windSpeedMph = atm.windSpeedMph;
        this.isStorm = atm.weather === "storm";

        if (atm.weather === "snow" && atm.precipIntensity > 0.05) {
            this.activeMode = "snow";
        } else if ((atm.weather === "rain" || atm.weather === "storm") && atm.precipIntensity > 0.05) {
            this.activeMode = "rain";
        } else {
            this.activeMode = "none";
        }

        this.rainLines.visible = this.activeMode === "rain";
        this.rainMat.opacity = Math.min(0.52, 0.22 + this.precipIntensity * 0.28);
        this.rainMat.color.set(atm.isNight ? "#9ab8e8" : "#d9ebff");

        this.snowPoints.visible = this.activeMode === "snow";
        this.snowMat.opacity = Math.min(0.92, 0.45 + this.precipIntensity * 0.45);

        const showPuddles = this.wetness > 0.15 && atm.snowAccumulation < 0.25;
        this.puddlesGroup.visible = showPuddles;
        if (showPuddles) {
            const puddleColor = atm.isNight ? "#1c2a42" : atm.phase === "golden" ? "#6c6d7d" : "#4b6582";
            for (const p of this.puddles) {
                p.mat.color.set(puddleColor);
                p.mat.opacity = p.baseOpacity * Math.min(1, (this.wetness - 0.1) * 1.15);
            }
        }
    }

    /** Updates falling rain/snow particles & puddle ripples; returns optional storm lightning intensity (0..1). */
    public updateFrame(nowMs: number): number {
        if (!this.group.visible) return 0;
        const dt =
            this.lastFrameMs > 0
                ? Math.min(0.08, Math.max(0.001, (nowMs - this.lastFrameMs) * 0.001))
                : 0.016;
        this.lastFrameMs = nowMs;

        const windX = 0.04 * this.windSpeedMph;

        if (this.activeMode === "rain") {
            const pos = this.rainPositions;
            const speedMult = 0.8 + this.precipIntensity * 0.5;
            for (let i = 0; i < this.rainCount; i += 1) {
                const vy = this.rainSpeeds[i]! * speedMult * dt;
                const vx = windX * dt;
                let y = pos[i * 6 + 1]! - vy;
                let x = pos[i * 6]! + vx;
                const z = pos[i * 6 + 2]!;
                if (y < 0.1) {
                    y = VOLUME_MAX_Y - (Math.abs(y) % 2.0);
                    x =
                        HOUSE_CENTER_X +
                        ((x - HOUSE_CENTER_X + VOLUME_HALF_X * 3) % (VOLUME_HALF_X * 2)) -
                        VOLUME_HALF_X;
                }
                const streakLen = 0.65 + (this.rainSpeeds[i]! - 15) * 0.06;
                pos[i * 6] = x;
                pos[i * 6 + 1] = y;
                pos[i * 6 + 2] = z;
                pos[i * 6 + 3] = x - windX * 0.055;
                pos[i * 6 + 4] = y + streakLen;
                pos[i * 6 + 5] = z;
            }
            (this.rainLines.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;

            // Animate expanding splash rings on puddles
            if (this.puddlesGroup.visible) {
                for (const s of this.splashes) {
                    const puddle = this.puddles[s.puddleIdx];
                    if (!puddle) continue;
                    s.phase = (s.phase + dt * s.speed) % 1;
                    const sc = 0.5 + s.phase * 4.2;
                    s.mesh.position.set(
                        puddle.mesh.position.x + s.offsetX,
                        puddle.mesh.position.y + 0.01,
                        puddle.mesh.position.z + s.offsetZ,
                    );
                    s.mesh.scale.set(sc, sc, 1);
                    s.mat.opacity = Math.max(0, (1 - s.phase) * 0.45 * this.precipIntensity);
                }
            }
        } else if (this.puddlesGroup.visible) {
            for (const s of this.splashes) s.mat.opacity = 0;
        }

        if (this.activeMode === "snow") {
            const pos = this.snowPositions;
            const t = nowMs * 0.001;
            for (let i = 0; i < this.snowCount; i += 1) {
                const ph = this.snowPhases[i]!;
                let y = pos[i * 3 + 1]! - this.snowSpeeds[i]! * dt;
                let x = pos[i * 3]! + (windX * 0.35 + Math.sin(t * 1.4 + ph) * 0.55) * dt;
                let z = pos[i * 3 + 2]! + Math.cos(t * 1.1 + ph) * 0.45 * dt;
                if (y < 0.08) {
                    y = VOLUME_MAX_Y;
                }
                if (x > HOUSE_CENTER_X + VOLUME_HALF_X) x -= VOLUME_HALF_X * 2;
                if (x < HOUSE_CENTER_X - VOLUME_HALF_X) x += VOLUME_HALF_X * 2;
                if (z > HOUSE_CENTER_Z + VOLUME_HALF_Z) z -= VOLUME_HALF_Z * 2;
                if (z < HOUSE_CENTER_Z - VOLUME_HALF_Z) z += VOLUME_HALF_Z * 2;
                pos[i * 3] = x;
                pos[i * 3 + 1] = y;
                pos[i * 3 + 2] = z;
            }
            (this.snowPoints.geometry.attributes.position as THREE.BufferAttribute).needsUpdate = true;
        }

        // Occasional subtle atmospheric storm lightning flash
        if (this.isStorm) {
            if (this.nextLightningAtMs === 0) {
                this.nextLightningAtMs = nowMs + 6000;
            }
            if (nowMs >= this.nextLightningAtMs) {
                this.lightningUntilMs = nowMs + 220;
                this.nextLightningAtMs = nowMs + 8500 + ((nowMs * 17) % 6500);
            }
            if (nowMs < this.lightningUntilMs) {
                const rem = (this.lightningUntilMs - nowMs) / 220;
                return Math.sin(rem * Math.PI);
            }
        }
        return 0;
    }

    public dispose(): void {
        for (const tex of this.ownedTextures) {
            tex.dispose();
        }
        this.group.traverse((obj) => {
            if (
                obj instanceof THREE.Mesh ||
                obj instanceof THREE.Points ||
                obj instanceof THREE.LineSegments
            ) {
                obj.geometry?.dispose();
                const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
                for (const m of mats) m?.dispose();
            }
        });
    }
}
