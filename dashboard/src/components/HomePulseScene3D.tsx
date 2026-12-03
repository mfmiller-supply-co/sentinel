import { useEffect, useRef } from "react";
import * as THREE from "three";

interface ThemePalette3D {
    accent: THREE.Color;
    ok: THREE.Color;
    warn: THREE.Color;
    text: THREE.Color;
    surface: THREE.Color;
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
    return {
        accent: readCssColor("--accent", "#fe8019"),
        ok: readCssColor("--status-ok", "#b8bb26"),
        warn: readCssColor("--status-warn", "#fabd2f"),
        text: readCssColor("--text-primary", "#ebdbb2"),
        surface: readCssColor("--bg-surface-solid", "#282828"),
    };
}

/**
 * Interactive, theme-reactive Three.js WebGL 3D scene for the Sentinel Stats Hero
 * and Annual Home Wrapped story slides.
 *
 * - Dynamically reads Sentinel CSS theme tokens (`--accent`, `--status-ok`, `--status-warn`)
 *   and live-updates colors whenever the user switches themes/skins.
 * - Renders a faceted crystalline "Home Pulse" core, 3 orbital telemetry rings,
 *   24 radial harmonic bars driven by the household's real 24-hour activity rhythm,
 *   and a 900-particle orbital constellation that responds smoothly to pointer motion
 *   and morphs per Wrapped slide!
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
            // Gracefully degrade on browsers without WebGL
            return;
        }

        const reducedMotion =
            typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.setClearColor(0x000000, 0);
        const canvas = renderer.domElement;
        canvas.style.width = "100%";
        canvas.style.height = "100%";
        canvas.style.display = "block";
        container.appendChild(canvas);

        const scene = new THREE.Scene();
        const camera = new THREE.PerspectiveCamera(44, 1, 0.1, 100);
        camera.position.set(0, 0.25, mode === "wrapped" ? 6.8 : 6.1);

        let palette = readThemePalette();

        // Root interactive rig
        const rig = new THREE.Group();
        if (mode === "hero") {
            rig.position.set(1.55, 0.05, 0);
        }
        scene.add(rig);

        // Lighting
        const ambientLight = new THREE.AmbientLight(0xffffff, 0.75);
        scene.add(ambientLight);
        const keyLight = new THREE.PointLight(palette.accent, 28, 18);
        keyLight.position.set(3.5, 3.2, 4.2);
        scene.add(keyLight);
        const rimLight = new THREE.PointLight(palette.ok, 20, 18);
        rimLight.position.set(-4.0, -2.2, 3.0);
        scene.add(rimLight);
        const warmLight = new THREE.PointLight(palette.warn, 14, 16);
        warmLight.position.set(0, 4.0, -3.5);
        scene.add(warmLight);

        // 1. Crystalline Core (outer wireframe + glowing inner icosahedron)
        const coreGeo = new THREE.IcosahedronGeometry(1.12, 1);
        const coreMat = new THREE.MeshStandardMaterial({
            color: palette.surface,
            emissive: palette.accent,
            emissiveIntensity: 0.24,
            metalness: 0.65,
            roughness: 0.22,
            flatShading: true,
        });
        const coreMesh = new THREE.Mesh(coreGeo, coreMat);
        rig.add(coreMesh);

        const wireGeo = new THREE.IcosahedronGeometry(1.24, 1);
        const wireMat = new THREE.MeshBasicMaterial({
            color: palette.accent,
            wireframe: true,
            transparent: true,
            opacity: 0.55,
        });
        const wireMesh = new THREE.Mesh(wireGeo, wireMat);
        rig.add(wireMesh);

        // 2. Three Tilted Orbital Telemetry Rings (Security · Climate · Lighting)
        const ringGeo1 = new THREE.TorusGeometry(1.85, 0.018, 12, 110);
        const ringMat1 = new THREE.MeshBasicMaterial({
            color: palette.accent,
            transparent: true,
            opacity: 0.72,
        });
        const ring1 = new THREE.Mesh(ringGeo1, ringMat1);
        ring1.rotation.set(Math.PI * 0.38, 0.2, 0);
        rig.add(ring1);

        const ringGeo2 = new THREE.TorusGeometry(2.22, 0.014, 12, 120);
        const ringMat2 = new THREE.MeshBasicMaterial({
            color: palette.ok,
            transparent: true,
            opacity: 0.52,
        });
        const ring2 = new THREE.Mesh(ringGeo2, ringMat2);
        ring2.rotation.set(-Math.PI * 0.28, Math.PI * 0.22, 0.4);
        rig.add(ring2);

        const ringGeo3 = new THREE.TorusGeometry(2.58, 0.012, 12, 130);
        const ringMat3 = new THREE.MeshBasicMaterial({
            color: palette.warn,
            transparent: true,
            opacity: 0.4,
        });
        const ring3 = new THREE.Mesh(ringGeo3, ringMat3);
        ring3.rotation.set(Math.PI * 0.14, -Math.PI * 0.34, -0.25);
        rig.add(ring3);

        // 3. 24-Hour Harmonic Ring Bars (driven by actual household 24-hour rhythm!)
        const rhythmGroup = new THREE.Group();
        rhythmGroup.rotation.x = Math.PI * 0.38;
        rhythmGroup.rotation.y = 0.2;
        rig.add(rhythmGroup);

        const barGeo = new THREE.BoxGeometry(0.065, 1, 0.065);
        const barMats: THREE.MeshStandardMaterial[] = [];
        const barMeshes: THREE.Mesh[] = [];
        for (let i = 0; i < 24; i++) {
            const angle = (i / 24) * Math.PI * 2;
            const mat = new THREE.MeshStandardMaterial({
                color: i >= 22 || i <= 4 ? palette.warn : palette.accent,
                emissive: i >= 22 || i <= 4 ? palette.warn : palette.accent,
                emissiveIntensity: 0.45,
                metalness: 0.35,
                roughness: 0.3,
                transparent: true,
                opacity: 0.88,
            });
            const bar = new THREE.Mesh(barGeo, mat);
            const r = 1.85;
            bar.position.set(Math.cos(angle) * r, 0, Math.sin(angle) * r);
            bar.lookAt(0, 0, 0);
            rhythmGroup.add(bar);
            barMats.push(mat);
            barMeshes.push(bar);
        }

        // 4. Orbital Particle Constellation (900 particles with per-particle color blend)
        const particleCount = mode === "wrapped" ? 1100 : 850;
        const positions = new Float32Array(particleCount * 3);
        const baseDirs = new Float32Array(particleCount * 3);
        const radii = new Float32Array(particleCount);
        const phases = new Float32Array(particleCount);
        const colors = new Float32Array(particleCount * 3);

        const fillParticleColors = (p: ThemePalette3D) => {
            for (let i = 0; i < particleCount; i++) {
                const pick = i % 3;
                const c = pick === 0 ? p.accent : pick === 1 ? p.ok : p.warn;
                const idx = i * 3;
                colors[idx] = c.r;
                colors[idx + 1] = c.g;
                colors[idx + 2] = c.b;
            }
        };

        for (let i = 0; i < particleCount; i++) {
            // Golden-ratio Fibonacci sphere distribution + orbital disc spread
            const u = (i + 0.5) / particleCount;
            const theta = Math.acos(1 - 2 * u);
            const phi = Math.PI * (1 + Math.sqrt(5)) * i;
            const dx = Math.sin(theta) * Math.cos(phi);
            const dy = Math.cos(theta) * (i % 2 === 0 ? 0.42 : 0.95);
            const dz = Math.sin(theta) * Math.sin(phi);
            const radius = 1.65 + (((i * 7919) % 1000) / 1000) * 3.1;
            const idx = i * 3;
            baseDirs[idx] = dx;
            baseDirs[idx + 1] = dy;
            baseDirs[idx + 2] = dz;
            positions[idx] = dx * radius;
            positions[idx + 1] = dy * radius;
            positions[idx + 2] = dz * radius;
            radii[i] = radius;
            phases[i] = ((i * 104729) % 628) / 100;
        }
        fillParticleColors(palette);

        const particleGeo = new THREE.BufferGeometry();
        particleGeo.setAttribute("position", new THREE.BufferAttribute(positions, 3));
        particleGeo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
        const particleMat = new THREE.PointsMaterial({
            size: mode === "wrapped" ? 0.068 : 0.055,
            vertexColors: true,
            transparent: true,
            opacity: 0.85,
            depthWrite: false,
            blending: THREE.AdditiveBlending,
        });
        const particles = new THREE.Points(particleGeo, particleMat);
        rig.add(particles);

        // Sync palette dynamically when user switches Sentinel theme/skin
        const syncPalette = () => {
            palette = readThemePalette();
            keyLight.color.copy(palette.accent);
            rimLight.color.copy(palette.ok);
            warmLight.color.copy(palette.warn);
            coreMat.color.copy(palette.surface);
            coreMat.emissive.copy(palette.accent);
            wireMat.color.copy(palette.accent);
            ringMat1.color.copy(palette.accent);
            ringMat2.color.copy(palette.ok);
            ringMat3.color.copy(palette.warn);
            for (let i = 0; i < barMats.length; i++) {
                const c = i >= 22 || i <= 4 ? palette.warn : palette.accent;
                barMats[i]?.color.copy(c);
                barMats[i]?.emissive.copy(c);
            }
            fillParticleColors(palette);
            const colorAttr = particleGeo.getAttribute("color");
            if (colorAttr) colorAttr.needsUpdate = true;
        };

        const themeObserver = new MutationObserver(() => syncPalette());
        themeObserver.observe(document.documentElement, {
            attributes: true,
            attributeFilter: ["class", "style", "data-theme", "data-skin"],
        });

        // Pointer parallax
        let targetRotX = 0;
        let targetRotY = 0;
        const onPointerMove = (e: PointerEvent) => {
            const rect = container.getBoundingClientRect();
            if (rect.width <= 0 || rect.height <= 0) return;
            const nx = ((e.clientX - rect.left) / rect.width) * 2 - 1;
            const ny = ((e.clientY - rect.top) / rect.height) * 2 - 1;
            targetRotY = nx * 0.42;
            targetRotX = ny * 0.28;
        };
        const onPointerLeave = () => {
            targetRotX = 0;
            targetRotY = 0;
        };
        container.addEventListener("pointermove", onPointerMove);
        container.addEventListener("pointerleave", onPointerLeave);

        // Resize handling
        const resize = () => {
            const w = container.clientWidth || 1;
            const h = container.clientHeight || 1;
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
            renderer.setSize(w, h, false);
            if (mode === "hero") {
                rig.position.x = w < 720 ? 0 : 1.55;
                camera.position.z = w < 720 ? 7.0 : 5.9;
            }
        };
        resize();
        const resizeObserver = new ResizeObserver(resize);
        resizeObserver.observe(container);

        // Animation loop
        let rafId = 0;
        let disposed = false;
        const startTime = performance.now();

        const animate = (now: number) => {
            if (disposed) return;
            const t = reducedMotion ? 0 : (now - startTime) * 0.001;
            const speed = 0.65 + Math.min(1.4, energyRef.current) * 0.55;
            const slide = slideRef.current;

            // Morph camera/rig cleanly per Wrapped slide
            const desiredCoreScale =
                mode === "wrapped"
                    ? slide === 2
                        ? 0.85
                        : slide === 5
                          ? 1.24
                          : 1.0
                    : 1.0 + Math.sin(t * 1.4) * 0.03;
            coreMesh.scale.lerp(
                new THREE.Vector3(desiredCoreScale, desiredCoreScale, desiredCoreScale),
                0.06,
            );
            wireMesh.scale.copy(coreMesh.scale);

            coreMesh.rotation.y = t * 0.28 * speed + slide * 0.8;
            coreMesh.rotation.x = Math.sin(t * 0.22) * 0.25;
            wireMesh.rotation.y = -t * 0.18 * speed;
            wireMesh.rotation.z = t * 0.12;

            ring1.rotation.z = t * 0.32 * speed;
            ring2.rotation.z = -t * 0.24 * speed;
            ring3.rotation.z = t * 0.16 * speed;
            rhythmGroup.rotation.z = t * 0.1 * speed;

            // Drive 24 harmonic bars from real hourly household activity!
            const hourly = hourlyRef.current;
            let maxH = 1;
            for (const v of hourly) {
                if (v > maxH) maxH = v;
            }
            for (let i = 0; i < 24; i++) {
                const mesh = barMeshes[i];
                if (!mesh) continue;
                const raw = hourly[i] ?? 0;
                const norm = maxH > 0 ? raw / maxH : 0.18;
                const wave = Math.sin(t * 2.2 + i * 0.45) * 0.06;
                const hVal = Math.max(0.14, 0.16 + norm * 0.72 + wave);
                mesh.scale.y += (hVal - mesh.scale.y) * 0.12;
            }

            // Gentle particle swirl + breathing (and slide-reactive expansion in Wrapped mode)
            particles.rotation.y = t * 0.075 * speed + slide * 0.45;
            particles.rotation.x = Math.sin(t * 0.18 + slide) * 0.16;

            if (!reducedMotion) {
                const posAttr = particleGeo.getAttribute("position") as THREE.BufferAttribute;
                const arr = posAttr.array as Float32Array;
                const slideSpread = mode === "wrapped" ? 1 + (slide % 3) * 0.14 : 1.0;
                for (let i = 0; i < particleCount; i++) {
                    const idx = i * 3;
                    const pulse = 1 + Math.sin(t * 1.1 + (phases[i] ?? 0)) * 0.055;
                    const r = (radii[i] ?? 2.2) * pulse * slideSpread;
                    arr[idx] = (baseDirs[idx] ?? 0) * r;
                    arr[idx + 1] =
                        (baseDirs[idx + 1] ?? 0) * r +
                        (mode === "wrapped" && slide === 2
                            ? Math.sin(t * 1.8 + (baseDirs[idx] ?? 0) * 4) * 0.28
                            : 0);
                    arr[idx + 2] = (baseDirs[idx + 2] ?? 0) * r;
                }
                posAttr.needsUpdate = true;
            }

            // Smooth pointer parallax easing
            rig.rotation.y += (targetRotY - rig.rotation.y) * 0.06;
            rig.rotation.x += (targetRotX - rig.rotation.x) * 0.06;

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
            container.removeEventListener("pointermove", onPointerMove);
            container.removeEventListener("pointerleave", onPointerLeave);
            coreGeo.dispose();
            coreMat.dispose();
            wireGeo.dispose();
            wireMat.dispose();
            ringGeo1.dispose();
            ringMat1.dispose();
            ringGeo2.dispose();
            ringMat2.dispose();
            ringGeo3.dispose();
            ringMat3.dispose();
            barGeo.dispose();
            for (const m of barMats) m.dispose();
            particleGeo.dispose();
            particleMat.dispose();
            renderer.dispose();
            if (canvas.parentElement === container) {
                container.removeChild(canvas);
            }
        };
    }, [mode]);

    return (
        <div
            ref={containerRef}
            aria-hidden="true"
            className={`relative h-full w-full overflow-hidden ${className}`}
        />
    );
}
