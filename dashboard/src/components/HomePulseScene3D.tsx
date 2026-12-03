import { useEffect, useRef } from "react";
import * as THREE from "three";

interface ThemePalette3D {
    accent: THREE.Color;
    ok: THREE.Color;
    warn: THREE.Color;
    text: THREE.Color;
    surface: THREE.Color;
    canvas: THREE.Color;
    isLight: boolean;
}

function readCssColor(prop: string, fallback: string): THREE.Color {
    if (typeof window === "undefined") return new THREE.Color(fallback);
    const val = getComputedStyle(document.documentElement).getPropertyValue(prop).trim();
    try {
        return new THREE.Color(val || fallback);
    } catch {
        return new THREE.Color(fallback);
    }
}

function readThemePalette(): ThemePalette3D {
    const surface = readCssColor("--bg-surface-solid", "#282828");
    const canvas = readCssColor("--bg-canvas", "#1d2021");
    const lum = 0.2126 * surface.r + 0.7152 * surface.g + 0.0722 * surface.b;
    return {
        accent: readCssColor("--accent", "#fe8019"),
        ok: readCssColor("--status-ok", "#b8bb26"),
        warn: readCssColor("--status-warn", "#fabd2f"),
        text: readCssColor("--text-primary", "#ebdbb2"),
        surface,
        canvas,
        isLight: lum > 0.55,
    };
}

/** Creates a soft circular radial-glow sprite texture so particles never render as harsh squares. */
function createSoftGlowTexture(): THREE.CanvasTexture | null {
    if (typeof document === "undefined") return null;
    const size = 64;
    const c = document.createElement("canvas");
    c.width = size;
    c.height = size;
    const ctx = c.getContext("2d");
    if (!ctx) return null;
    const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
    g.addColorStop(0, "rgba(255,255,255,1)");
    g.addColorStop(0.32, "rgba(255,255,255,0.75)");
    g.addColorStop(0.7, "rgba(255,255,255,0.18)");
    g.addColorStop(1, "rgba(255,255,255,0)");
    ctx.fillStyle = g;
    ctx.fillRect(0, 0, size, size);
    const tex = new THREE.CanvasTexture(c);
    tex.needsUpdate = true;
    return tex;
}

/**
 * Interactive, theme-reactive 3D Architectural Smart Home Diorama (Three.js / WebGL).
 *
 * - Renders a clean modern two-wing miniature house on a circular blueprint plinth
 *   with warm breathing interior windows, minimalist yard pines, and crisp edge hairlines.
 * - Surrounds the house base with a flat, legible 24-hour activity clock ring driven by
 *   real household telemetry (`hourlyActivity`) plus a gentle perimeter security radar arc.
 * - Uses soft circular bokeh sprites (never raw square pixels) for subtle ambient fireflies
 *   or winter snow sparkles in December.
 * - Supports click-and-drag 360° turntable rotation in hero mode and smooth cinematic
 *   camera angles across Wrapped story slides.
 */
export function HomePulseScene3D({
    mode = "hero",
    slideIndex = 0,
    hourlyActivity,
    energyLevel = 0.65,
    className = "",
}: {
    mode?: "hero" | "wrapped";
    slideIndex?: number;
    hourlyActivity?: number[];
    energyLevel?: number;
    className?: string;
}) {
    const containerRef = useRef<HTMLDivElement | null>(null);
    const slideRef = useRef(slideIndex);
    const hourlyRef = useRef<number[]>(hourlyActivity ?? []);
    const energyRef = useRef(energyLevel);

    useEffect(() => {
        slideRef.current = slideIndex;
    }, [slideIndex]);

    useEffect(() => {
        hourlyRef.current = hourlyActivity ?? [];
    }, [hourlyActivity]);

    useEffect(() => {
        energyRef.current = energyLevel;
    }, [energyLevel]);

    useEffect(() => {
        const container = containerRef.current;
        if (!container) return;

        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({
                antialias: true,
                alpha: true,
                powerPreference: "high-performance",
            });
        } catch {
            return;
        }

        const reducedMotion =
            typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;
        const isDecember = new Date().getMonth() === 11;

        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setClearColor(0x000000, 0);
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.08;

        const canvas = renderer.domElement;
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.display = "block";
        container.appendChild(canvas);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(36, 1, 0.1, 100);
        camera.position.set(5.4, 3.85, 5.85);
        camera.lookAt(0, 0.35, 0);

        let palette = readThemePalette();
        const disposables: Array<{ dispose: () => void }> = [];
        const track = <T extends { dispose: () => void }>(obj: T): T => {
            disposables.push(obj);
            return obj;
        };

        // ── Studio Architectural Lighting ──
        const hemiLight = new THREE.HemisphereLight(0xfff6e8, 0x1b2230, 1.05);
        scene.add(hemiLight);

        const keyLight = new THREE.DirectionalLight(0xfff4e0, 1.45);
        keyLight.position.set(5.5, 8.0, 5.0);
        scene.add(keyLight);

        const rimLight = new THREE.DirectionalLight(palette.accent, 0.95);
        rimLight.position.set(-6.0, 4.5, -5.0);
        scene.add(rimLight);

        const fillLight = new THREE.DirectionalLight(palette.ok, 0.45);
        fillLight.position.set(-4.0, 2.0, 5.0);
        scene.add(fillLight);

        // ── Root Diorama Turntable ──
        const turntable = new THREE.Group();
        turntable.position.set(0, -0.35, 0);
        turntable.rotation.y = -0.35;
        scene.add(turntable);

        // Warm interior home spill light sitting right at the front porch
        const porchLight = new THREE.PointLight(palette.warn, 3.2, 5.5, 1.8);
        porchLight.position.set(0.05, 0.65, 1.3);
        turntable.add(porchLight);

        // ── Shared Dynamic Materials ──
        const wallColor = (p: ThemePalette3D) =>
            p.isLight
                ? p.surface.clone().lerp(new THREE.Color(0xffffff), 0.35)
                : p.surface.clone().lerp(new THREE.Color(0xd8d2c6), 0.22);

        const roofColor = (p: ThemePalette3D) =>
            p.isLight
                ? p.canvas.clone().lerp(new THREE.Color(0x2a2f3a), 0.65)
                : p.canvas.clone().lerp(new THREE.Color(0x111318), 0.55);

        const plinthColor = (p: ThemePalette3D) =>
            p.isLight
                ? p.canvas.clone().lerp(new THREE.Color(0xdce1ea), 0.45)
                : p.canvas.clone().lerp(new THREE.Color(0x101318), 0.45);

        const wallMat = track(
            new THREE.MeshStandardMaterial({
                color: wallColor(palette),
                roughness: 0.78,
                metalness: 0.06,
            }),
        );
        const sideWallMat = track(
            new THREE.MeshStandardMaterial({
                color: wallColor(palette).clone().multiplyScalar(0.92),
                roughness: 0.8,
                metalness: 0.08,
            }),
        );
        const roofMat = track(
            new THREE.MeshStandardMaterial({
                color: roofColor(palette),
                roughness: 0.52,
                metalness: 0.28,
            }),
        );
        const foundationMat = track(
            new THREE.MeshStandardMaterial({
                color: plinthColor(palette).clone().lerp(new THREE.Color(0x4b5563), 0.28),
                roughness: 0.85,
                metalness: 0.1,
            }),
        );
        const plinthMat = track(
            new THREE.MeshStandardMaterial({
                color: plinthColor(palette),
                roughness: 0.68,
                metalness: 0.2,
            }),
        );
        const edgeLineMat = track(
            new THREE.LineBasicMaterial({
                color: palette.accent,
                transparent: true,
                opacity: 0.34,
            }),
        );
        const blueprintLineMat = track(
            new THREE.LineBasicMaterial({
                color: palette.text,
                transparent: true,
                opacity: 0.14,
            }),
        );
        const treeMat = track(
            new THREE.MeshStandardMaterial({
                color: palette.ok.clone().lerp(new THREE.Color(0x1d3b2a), 0.45),
                emissive: palette.ok,
                emissiveIntensity: 0.08,
                roughness: 0.82,
                flatShading: true,
            }),
        );
        const trunkMat = track(
            new THREE.MeshStandardMaterial({
                color: 0x5c4033,
                roughness: 0.9,
            }),
        );

        const addEdges = (geo: THREE.BufferGeometry, parent: THREE.Object3D, mat = edgeLineMat) => {
            const edges = track(new THREE.EdgesGeometry(geo, 24));
            const lines = new THREE.LineSegments(edges, mat);
            parent.add(lines);
        };

        // ── 1. Circular Architectural Plinth + Blueprint Rings ──
        const plinthGeo = track(new THREE.CylinderGeometry(2.82, 2.96, 0.2, 72));
        const plinthMesh = new THREE.Mesh(plinthGeo, plinthMat);
        plinthMesh.position.y = -0.1;
        turntable.add(plinthMesh);

        const plinthRimGeo = track(new THREE.TorusGeometry(2.83, 0.016, 12, 96));
        const plinthRimMat = track(
            new THREE.MeshBasicMaterial({
                color: palette.accent,
                transparent: true,
                opacity: 0.65,
            }),
        );
        const plinthRim = new THREE.Mesh(plinthRimGeo, plinthRimMat);
        plinthRim.rotation.x = Math.PI / 2;
        plinthRim.position.y = 0.005;
        turntable.add(plinthRim);

        // Subtle architectural guide circles + cardinal crosshairs on top of plinth
        const makeCircleLine = (radius: number, opacity: number) => {
            const pts: THREE.Vector3[] = [];
            const segs = 72;
            for (let i = 0; i <= segs; i++) {
                const a = (i / segs) * Math.PI * 2;
                pts.push(new THREE.Vector3(Math.cos(a) * radius, 0.008, Math.sin(a) * radius));
            }
            const g = track(new THREE.BufferGeometry().setFromPoints(pts));
            const m = track(
                new THREE.LineBasicMaterial({
                    color: palette.text,
                    transparent: true,
                    opacity,
                }),
            );
            return new THREE.Line(g, m);
        };
        const guideCircleInner = makeCircleLine(1.75, 0.14);
        const guideCircleOuter = makeCircleLine(2.42, 0.22);
        turntable.add(guideCircleInner, guideCircleOuter);

        // Cardinal tick marks
        const tickPts: THREE.Vector3[] = [];
        for (let i = 0; i < 4; i++) {
            const a = (i / 4) * Math.PI * 2;
            tickPts.push(
                new THREE.Vector3(Math.cos(a) * 2.15, 0.009, Math.sin(a) * 2.15),
                new THREE.Vector3(Math.cos(a) * 2.72, 0.009, Math.sin(a) * 2.72),
            );
        }
        const tickGeo = track(new THREE.BufferGeometry().setFromPoints(tickPts));
        turntable.add(new THREE.LineSegments(tickGeo, blueprintLineMat));

        // ── 2. Modern Two-Wing Architectural Miniature House ──
        const houseGroup = new THREE.Group();
        turntable.add(houseGroup);

        // Foundation pad + front stone walkway
        const padGeo = track(new THREE.BoxGeometry(2.65, 0.09, 1.75));
        const padMesh = new THREE.Mesh(padGeo, foundationMat);
        padMesh.position.set(0.08, 0.045, 0);
        houseGroup.add(padMesh);

        const walkGeo = track(new THREE.BoxGeometry(0.46, 0.025, 0.85));
        const walkMesh = new THREE.Mesh(walkGeo, foundationMat);
        walkMesh.position.set(-0.32, 0.015, 1.24);
        houseGroup.add(walkMesh);

        // Main Gabled Residence Wing (left-center)
        const mainWidth = 1.48;
        const mainWallH = 0.98;
        const mainPeakH = 1.56;
        const mainDepth = 1.38;

        const gableShape = new THREE.Shape();
        gableShape.moveTo(-mainWidth / 2, 0);
        gableShape.lineTo(mainWidth / 2, 0);
        gableShape.lineTo(mainWidth / 2, mainWallH);
        gableShape.lineTo(0, mainPeakH);
        gableShape.lineTo(-mainWidth / 2, mainWallH);
        gableShape.closePath();

        const mainBodyGeo = track(
            new THREE.ExtrudeGeometry(gableShape, {
                depth: mainDepth,
                bevelEnabled: false,
            }),
        );
        mainBodyGeo.translate(0, 0, -mainDepth / 2);
        const mainBody = new THREE.Mesh(mainBodyGeo, wallMat);
        mainBody.position.set(-0.34, 0.09, 0);
        addEdges(mainBodyGeo, mainBody);
        houseGroup.add(mainBody);

        // Overhanging Pitched Architectural Roof (2 crisp sloped slabs meeting at ridge)
        const halfSpan = mainWidth / 2 + 0.16;
        const rise = mainPeakH - mainWallH + 0.08;
        const slopeLen = Math.hypot(halfSpan, rise);
        const slopeAngle = Math.atan2(rise, halfSpan);
        const roofThick = 0.075;
        const roofDepth = mainDepth + 0.24;

        const roofSlabGeo = track(new THREE.BoxGeometry(slopeLen, roofThick, roofDepth));
        const leftRoof = new THREE.Mesh(roofSlabGeo, roofMat);
        leftRoof.position.set(-0.34 - halfSpan / 2, 0.09 + mainPeakH - rise / 2 + 0.035, 0);
        leftRoof.rotation.z = slopeAngle;
        addEdges(roofSlabGeo, leftRoof);
        houseGroup.add(leftRoof);

        const rightRoof = new THREE.Mesh(roofSlabGeo, roofMat);
        rightRoof.position.set(-0.34 + halfSpan / 2, 0.09 + mainPeakH - rise / 2 + 0.035, 0);
        rightRoof.rotation.z = -slopeAngle;
        addEdges(roofSlabGeo, rightRoof);
        houseGroup.add(rightRoof);

        // Chimney on back-left roof slope
        const chimneyGeo = track(new THREE.BoxGeometry(0.22, 0.56, 0.22));
        const chimney = new THREE.Mesh(chimneyGeo, roofMat);
        chimney.position.set(-0.74, 1.56, -0.34);
        addEdges(chimneyGeo, chimney);
        houseGroup.add(chimney);

        // Attached Modern Side / Living Pavilion (right side)
        const sideW = 1.06;
        const sideH = 0.78;
        const sideD = 1.12;
        const sideGeo = track(new THREE.BoxGeometry(sideW, sideH, sideD));
        const sideWing = new THREE.Mesh(sideGeo, sideWallMat);
        sideWing.position.set(0.86, 0.09 + sideH / 2, -0.02);
        addEdges(sideGeo, sideWing);
        houseGroup.add(sideWing);

        // Flat cantilevered parapet roof on side wing
        const flatRoofGeo = track(new THREE.BoxGeometry(sideW + 0.16, 0.075, sideD + 0.18));
        const flatRoof = new THREE.Mesh(flatRoofGeo, roofMat);
        flatRoof.position.set(0.88, 0.09 + sideH + 0.035, -0.02);
        addEdges(flatRoofGeo, flatRoof);
        houseGroup.add(flatRoof);

        // Front Porch Awning + Entry Door
        const awningGeo = track(new THREE.BoxGeometry(0.64, 0.045, 0.32));
        const awning = new THREE.Mesh(awningGeo, roofMat);
        awning.position.set(-0.34, 0.68, mainDepth / 2 + 0.15);
        addEdges(awningGeo, awning);
        houseGroup.add(awning);

        const doorMat = track(
            new THREE.MeshStandardMaterial({
                color: palette.accent,
                emissive: palette.accent,
                emissiveIntensity: 0.25,
                roughness: 0.45,
                metalness: 0.2,
            }),
        );
        const doorGeo = track(new THREE.BoxGeometry(0.26, 0.5, 0.04));
        const door = new THREE.Mesh(doorGeo, doorMat);
        door.position.set(-0.34, 0.34, mainDepth / 2 + 0.01);
        houseGroup.add(door);

        // ── 3. Warm Glowing Living Windows (breathe gently with household energy) ──
        const windowMats: THREE.MeshStandardMaterial[] = [];
        const addWindow = (w: number, h: number, x: number, y: number, z: number, rotY = 0) => {
            const winMat = track(
                new THREE.MeshStandardMaterial({
                    color: 0xfff0c8,
                    emissive: palette.warn,
                    emissiveIntensity: 1.15,
                    roughness: 0.15,
                    metalness: 0.1,
                }),
            );
            const frameGeo = track(new THREE.BoxGeometry(w + 0.04, h + 0.04, 0.03));
            const frame = new THREE.Mesh(frameGeo, roofMat);
            frame.position.set(x, y, z);
            frame.rotation.y = rotY;
            houseGroup.add(frame);

            const paneGeo = track(new THREE.BoxGeometry(w, h, 0.038));
            const pane = new THREE.Mesh(paneGeo, winMat);
            pane.position.set(x, y, z);
            pane.rotation.y = rotY;
            houseGroup.add(pane);
            windowMats.push(winMat);
        };

        // Front gable windows (upper loft + left study)
        addWindow(0.32, 0.28, -0.34, 1.16, mainDepth / 2 + 0.005);
        addWindow(0.28, 0.32, -0.78, 0.54, mainDepth / 2 + 0.005);
        addWindow(0.24, 0.32, 0.08, 0.54, mainDepth / 2 + 0.005);
        // Panoramic modern living room window on right wing (front + side)
        addWindow(0.68, 0.42, 0.88, 0.48, sideD / 2 - 0.015);
        addWindow(0.62, 0.38, 0.86 + sideW / 2 + 0.005, 0.48, -0.02, Math.PI / 2);
        // Back & left side windows so spinning 360° looks finished from every angle!
        addWindow(0.54, 0.36, -0.34, 0.54, -mainDepth / 2 - 0.005);
        addWindow(0.32, 0.26, -0.34, 1.14, -mainDepth / 2 - 0.005);
        addWindow(0.52, 0.36, 0.86, 0.48, -sideD / 2 - 0.025);
        addWindow(0.46, 0.34, -0.34 - mainWidth / 2 - 0.005, 0.56, 0.05, Math.PI / 2);

        // Minimalist Architectural Yard Pines (instantly sells "cozy home")
        const addPine = (x: number, z: number, scale: number) => {
            const g = new THREE.Group();
            g.position.set(x, 0, z);
            const trunk = new THREE.Mesh(
                track(new THREE.CylinderGeometry(0.032 * scale, 0.045 * scale, 0.22 * scale, 7)),
                trunkMat,
            );
            trunk.position.y = 0.11 * scale;
            g.add(trunk);

            const cone1 = new THREE.Mesh(
                track(new THREE.ConeGeometry(0.24 * scale, 0.48 * scale, 7)),
                treeMat,
            );
            cone1.position.y = 0.4 * scale;
            g.add(cone1);

            const cone2 = new THREE.Mesh(
                track(new THREE.ConeGeometry(0.18 * scale, 0.38 * scale, 7)),
                treeMat,
            );
            cone2.position.y = 0.68 * scale;
            g.add(cone2);
            turntable.add(g);
        };
        addPine(-1.52, 0.62, 1.05);
        addPine(-1.68, 0.12, 0.78);
        addPine(1.66, -0.58, 0.92);

        // ── 4. Subtle Security Perimeter Radar Sweep (flat on plinth) ──
        const radarGeo = track(new THREE.CircleGeometry(2.36, 32, 0, Math.PI * 0.24));
        const radarMat = track(
            new THREE.MeshBasicMaterial({
                color: palette.ok,
                transparent: true,
                opacity: 0.11,
                side: THREE.DoubleSide,
                depthWrite: false,
            }),
        );
        const radarMesh = new THREE.Mesh(radarGeo, radarMat);
        radarMesh.rotation.x = -Math.PI / 2;
        radarMesh.position.y = 0.012;
        turntable.add(radarMesh);

        // ── 5. Flat 24-Hour Activity Clock Pillars Around the Home Base ──
        const barGeo = track(new THREE.BoxGeometry(0.085, 1, 0.085));
        barGeo.translate(0, 0.5, 0); // anchor bottom cleanly at y = 0 on the plinth!
        const barMats: THREE.MeshStandardMaterial[] = [];
        const barMeshes: THREE.Mesh[] = [];
        const clockRadius = 2.42;

        for (let i = 0; i < 24; i++) {
            const angle = (i / 24) * Math.PI * 2 - Math.PI / 2;
            const isNight = i >= 22 || i <= 4;
            const col = isNight ? palette.warn : palette.accent;
            const mat = track(
                new THREE.MeshStandardMaterial({
                    color: col,
                    emissive: col,
                    emissiveIntensity: 0.55,
                    roughness: 0.3,
                    metalness: 0.2,
                    transparent: true,
                    opacity: 0.9,
                }),
            );
            const bar = new THREE.Mesh(barGeo, mat);
            bar.position.set(Math.cos(angle) * clockRadius, 0.01, Math.sin(angle) * clockRadius);
            bar.rotation.y = -angle;
            bar.scale.y = 0.12;
            turntable.add(bar);
            barMats.push(mat);
            barMeshes.push(bar);
        }

        // Tiny glowing sun/time beacon tracing the outer 24h ring
        const beaconGeo = track(new THREE.SphereGeometry(0.068, 16, 16));
        const beaconMat = track(
            new THREE.MeshBasicMaterial({
                color: palette.warn,
            }),
        );
        const beaconMesh = new THREE.Mesh(beaconGeo, beaconMat);
        turntable.add(beaconMesh);

        // ── 6. Soft Circular Bokeh Ambient Particles (Fireflies / December Snow) ──
        const glowTex = createSoftGlowTexture();
        if (glowTex) track(glowTex);

        const particleCount = mode === "wrapped" ? 160 : 95;
        const pPositions = new Float32Array(particleCount * 3);
        const pColors = new Float32Array(particleCount * 3);
        const pSeeds = new Float32Array(particleCount * 3);

        const fillParticles = (p: ThemePalette3D) => {
            for (let i = 0; i < particleCount; i++) {
                const c = isDecember
                    ? i % 3 === 0
                        ? p.accent
                        : new THREE.Color(0xfff8eb)
                    : i % 3 === 0
                      ? p.accent
                      : i % 3 === 1
                        ? p.warn
                        : p.ok;
                pColors[i * 3] = c.r;
                pColors[i * 3 + 1] = c.g;
                pColors[i * 3 + 2] = c.b;
            }
        };

        for (let i = 0; i < particleCount; i++) {
            const a = (((i * 2654435761) % 10000) / 10000) * Math.PI * 2;
            const r = 1.0 + (((i * 7919) % 1000) / 1000) * 3.1;
            const y = (((i * 3571) % 1000) / 1000) * 3.6;
            pSeeds[i * 3] = a;
            pSeeds[i * 3 + 1] = r;
            pSeeds[i * 3 + 2] = y;
            pPositions[i * 3] = Math.cos(a) * r;
            pPositions[i * 3 + 1] = y;
            pPositions[i * 3 + 2] = Math.sin(a) * r;
        }
        fillParticles(palette);

        const particleGeo = track(new THREE.BufferGeometry());
        particleGeo.setAttribute("position", new THREE.BufferAttribute(pPositions, 3));
        particleGeo.setAttribute("color", new THREE.BufferAttribute(pColors, 3));
        const particleMat = track(
            new THREE.PointsMaterial({
                size: isDecember ? 0.16 : 0.14,
                map: glowTex ?? undefined,
                vertexColors: true,
                transparent: true,
                opacity: 0.72,
                depthWrite: false,
                blending: THREE.AdditiveBlending,
            }),
        );
        const particles = new THREE.Points(particleGeo, particleMat);
        turntable.add(particles);

        // ── Live Theme Sync ──
        const syncPalette = () => {
            palette = readThemePalette();
            rimLight.color.copy(palette.accent);
            fillLight.color.copy(palette.ok);
            porchLight.color.copy(palette.warn);
            wallMat.color.copy(wallColor(palette));
            sideWallMat.color.copy(wallColor(palette).clone().multiplyScalar(0.92));
            roofMat.color.copy(roofColor(palette));
            plinthMat.color.copy(plinthColor(palette));
            foundationMat.color.copy(plinthColor(palette).clone().lerp(new THREE.Color(0x4b5563), 0.28));
            edgeLineMat.color.copy(palette.accent);
            blueprintLineMat.color.copy(palette.text);
            plinthRimMat.color.copy(palette.accent);
            doorMat.color.copy(palette.accent);
            doorMat.emissive.copy(palette.accent);
            treeMat.color.copy(palette.ok.clone().lerp(new THREE.Color(0x1d3b2a), 0.45));
            treeMat.emissive.copy(palette.ok);
            radarMat.color.copy(palette.ok);
            beaconMat.color.copy(palette.warn);
            for (const wm of windowMats) {
                wm.emissive.copy(palette.warn);
            }
            for (let i = 0; i < barMats.length; i++) {
                const c = i >= 22 || i <= 4 ? palette.warn : palette.accent;
                barMats[i]?.color.copy(c);
                barMats[i]?.emissive.copy(c);
            }
            fillParticles(palette);
            const attr = particleGeo.getAttribute("color");
            if (attr) attr.needsUpdate = true;
        };

        const themeObserver = new MutationObserver(() => syncPalette());
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme", "data-skin"],
        });

        // ── Pointer Hover + Drag-to-Orbit Interaction ──
        let isDragging = false;
        let lastPointerX = 0;
        let dragAngleOffset = 0;
        let dragVelocity = 0;
        let hoverTiltX = 0;
        let hoverTiltY = 0;

        const onPointerDown = (e: PointerEvent) => {
            if (mode !== "hero") return;
            isDragging = true;
            lastPointerX = e.clientX;
            dragVelocity = 0;
            try {
                container.setPointerCapture(e.pointerId);
            } catch {
                // ignore
            }
        };
        const onPointerMove = (e: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            if (rect.width > 0 && rect.height > 0) {
                const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
                const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
                hoverTiltY = nx * 0.16;
                hoverTiltX = ny * 0.08;
            }
            if (isDragging) {
                const dx = e.clientX - lastPointerX;
                lastPointerX = e.clientX;
                const delta = dx * 0.011;
                dragAngleOffset += delta;
                dragVelocity = delta;
            }
        };
        const onPointerUp = (e: PointerEvent) => {
            if (!isDragging) return;
            isDragging = false;
            try {
                container.releasePointerCapture(e.pointerId);
            } catch {
                // ignore
            }
        };
        const onPointerLeave = () => {
            hoverTiltX = 0;
            hoverTiltY = 0;
        };

        container.addEventListener("pointerdown", onPointerDown);
        container.addEventListener("pointermove", onPointerMove);
        container.addEventListener("pointerup", onPointerUp);
        container.addEventListener("pointercancel", onPointerUp);
        container.addEventListener("pointerleave", onPointerLeave);

        // ── Responsive Resize ──
        const resize = () => {
            const w = container.clientWidth || 1;
            const h = container.clientHeight || 1;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h, false);
        };
        resize();
        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(container);

        // ── Animation Loop ──
        let rafId = 0;
        let disposed = false;
        const startTime = performance.now();
        const desiredCamPos = new THREE.Vector3(5.4, 3.85, 5.85);
        const lookTarget = new THREE.Vector3(0, 0.35, 0);

        const animate = (now: number) => {
            if (disposed) return;
            const t = reducedMotion ? 0 : (now - startTime) * 0.001;
            const slide = slideRef.current;

            // Smooth camera framing per mode / Wrapped slide
            if (mode === "wrapped") {
                if (slide === 0) desiredCamPos.set(5.8, 3.9, 6.2);
                else if (slide === 1) desiredCamPos.set(0.8, 6.4, 5.1); // elevated 24h sundial view
                else if (slide === 2) desiredCamPos.set(-5.4, 3.6, 5.2); // perimeter radar angle
                else if (slide === 3) desiredCamPos.set(4.5, 2.3, 4.4); // cozy warm windows close-up
                else if (slide === 4) desiredCamPos.set(-4.8, 4.2, -4.6); // rear architectural angle
                else desiredCamPos.set(5.5, 3.5, 5.8); // celebratory hero turntable
            } else {
                const narrow = (container.clientWidth || 500) < 380;
                desiredCamPos.set(narrow ? 6.1 : 5.25, narrow ? 4.35 : 3.65, narrow ? 6.4 : 5.6);
            }
            camera.position.lerp(desiredCamPos, 0.05);
            camera.lookAt(lookTarget);

            // Smooth turntable inertia + gentle auto-orbit
            if (!isDragging) {
                dragAngleOffset += dragVelocity;
                dragVelocity *= 0.92;
            }
            const autoSpin = reducedMotion ? -0.35 : -0.35 + t * (mode === "wrapped" ? 0.16 : 0.11);
            turntable.rotation.y += (autoSpin + dragAngleOffset + hoverTiltY - turntable.rotation.y) * 0.08;
            turntable.rotation.x += (hoverTiltX - turntable.rotation.x) * 0.08;

            // Perimeter radar sweep
            radarMesh.rotation.z = -t * 0.65;

            // Orbital time beacon tracing the 24h clock ring
            const beaconAngle = t * 0.38 - Math.PI / 2;
            beaconMesh.position.set(
                Math.cos(beaconAngle) * (clockRadius + 0.18),
                0.24 + Math.sin(t * 2.2) * 0.05,
                Math.sin(beaconAngle) * (clockRadius + 0.18),
            );

            // Warm interior window breathing glow
            const energyBoost = 0.85 + Math.min(1.2, energyRef.current) * 0.4;
            for (let i = 0; i < windowMats.length; i++) {
                const wm = windowMats[i];
                if (!wm) continue;
                wm.emissiveIntensity = (0.95 + Math.sin(t * 1.15 + i * 1.37) * 0.22) * energyBoost;
            }
            porchLight.intensity = (2.6 + Math.sin(t * 1.4) * 0.35) * energyBoost;

            // Drive 24-hour perimeter pillars from real household rhythm!
            const hourly = hourlyRef.current;
            const maxH = hourly.length > 0 ? Math.max(1, ...hourly) : 1;
            for (let i = 0; i < barMeshes.length; i++) {
                const bar = barMeshes[i];
                if (!bar) continue;
                const val = hourly[i];
                const norm = val !== undefined ? val / maxH : 0.15 + Math.sin(i * 0.55) * 0.12;
                const breathe = reducedMotion ? 0 : Math.sin(t * 1.8 + i * 0.4) * 0.025;
                const targetH = Math.max(0.08, 0.09 + norm * 1.12 + breathe);
                bar.scale.y += (targetH - bar.scale.y) * 0.1;
            }

            // Gentle floating ambient bokeh (snow falls softly in Dec; warm fireflies drift gently otherwise)
            const posAttr = particleGeo.getAttribute("position") as THREE.BufferAttribute;
            for (let i = 0; i < particleCount; i++) {
                const a0 = pSeeds[i * 3] ?? 0;
                const r0 = pSeeds[i * 3 + 1] ?? 2;
                const y0 = pSeeds[i * 3 + 2] ?? 1;
                const a = a0 + t * (isDecember ? 0.08 : 0.12) * (i % 2 === 0 ? 1 : -0.7);
                const y = isDecember ? 3.8 - ((y0 + t * 0.28) % 3.8) : (y0 + t * 0.16) % 3.6;
                posAttr.setXYZ(i, Math.cos(a) * r0, y, Math.sin(a) * r0);
            }
            posAttr.needsUpdate = true;

            renderer.render(scene, camera);
            if (!reducedMotion) {
                rafId = window.requestAnimationFrame(animate);
            }
        };

        rafId = window.requestAnimationFrame(animate);

        return () => {
            disposed = true;
            window.cancelAnimationFrame(rafId);
            themeObserver.disconnect();
            resizeObserver.disconnect();
            container.removeEventListener("pointerdown", onPointerDown);
            container.removeEventListener("pointermove", onPointerMove);
            container.removeEventListener("pointerup", onPointerUp);
            container.removeEventListener("pointercancel", onPointerUp);
            container.removeEventListener("pointerleave", onPointerLeave);
            for (const d of disposables) {
                d.dispose();
            }
            renderer.dispose();
            if (canvas.parentNode === container) {
                container.removeChild(canvas);
            }
        };
    }, [mode]);

    return (
        <div
            ref={containerRef}
            className={`relative h-full w-full overflow-hidden select-none ${
                mode === "hero" ? "cursor-grab active:cursor-grabbing" : ""
            } ${className}`}
            aria-hidden="true"
        />
    );
}
