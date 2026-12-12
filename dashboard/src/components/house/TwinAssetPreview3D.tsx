import { useEffect, useRef, useState } from "react";
import { RotateCw } from "lucide-react";
import * as THREE from "three";
import { RoomEnvironment } from "three/examples/jsm/environments/RoomEnvironment.js";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import type { TwinSeason } from "./twinDevices";
import { buildBuiltinLibraryMesh } from "./twinLibrary";
import type { TwinSeasonalFoliageState } from "./twinTypes";

export interface TwinAssetPreview3DProps {
    /** URL of a `.glb` model to display (takes priority over `builtinId`) */
    glbUrl?: string | null;
    /** Optional built-in library asset ID for procedural 3D preview */
    builtinId?: string | null;
    /** Optional active season + foliage states to live-preview seasonal trees */
    activeSeason?: TwinSeason;
    seasonalFoliage?: {
        trunkMesh: string;
        foliageMeshPrefix: string;
        states: Record<string, TwinSeasonalFoliageState>;
    } | null;
    /** Optional subtle accent color for studio pedestal glow */
    accentHex?: string;
    /** Optional dimensions pill text (e.g. "2.4 × 1.8 × 2.5 m") */
    dimensionsLabel?: string | null;
    /** Optional bottom-left status caption */
    caption?: string | null;
    heightPx?: number;
}

const previewBufferCache = new Map<string, Promise<ArrayBuffer>>();

function fetchPreviewGlb(url: string): Promise<ArrayBuffer> {
    const existing = previewBufferCache.get(url);
    if (existing) return existing;
    const req = fetch(url, { credentials: "same-origin" }).then((res) => {
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        return res.arrayBuffer();
    });
    req.catch(() => {
        if (previewBufferCache.get(url) === req) previewBufferCache.delete(url);
    });
    if (previewBufferCache.size > 48) {
        const firstKey = previewBufferCache.keys().next().value;
        if (firstKey) previewBufferCache.delete(firstKey);
    }
    previewBufferCache.set(url, req);
    return req;
}

function disposeObj(root: THREE.Object3D): void {
    root.traverse((obj) => {
        if (obj instanceof THREE.Mesh) {
            obj.geometry?.dispose();
            const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
            for (const m of mats) m?.dispose();
        }
    });
}

function applyFoliagePreview(
    root: THREE.Object3D,
    foliage: NonNullable<TwinAssetPreview3DProps["seasonalFoliage"]>,
    season: TwinSeason,
): void {
    const st = foliage.states[season] ?? foliage.states.summer;
    if (!st) return;
    const opacity = typeof st.opacity === "number" ? Math.max(0, Math.min(1, st.opacity)) : 1;
    const scale = typeof st.scale === "number" ? Math.max(0, st.scale) : 1;
    const isVisible = st.visible !== false && opacity > 0.01 && scale > 0.01;
    const baseColor =
        typeof st.color_hex === "string" && /^#[0-9a-f]{6}$/i.test(st.color_hex)
            ? new THREE.Color(st.color_hex)
            : null;

    root.traverse((obj) => {
        if (!(obj instanceof THREE.Mesh)) return;
        if (obj.name === foliage.trunkMesh || !obj.name.startsWith(foliage.foliageMeshPrefix)) return;
        obj.visible = isVisible;
        if (!isVisible) return;
        if (!obj.userData.previewBaseScale) {
            obj.userData.previewBaseScale = obj.scale.clone();
        }
        const bs = obj.userData.previewBaseScale as THREE.Vector3;
        obj.scale.copy(bs).multiplyScalar(scale);

        const lower = obj.name.toLowerCase();
        const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
        for (const m of mats) {
            if (m instanceof THREE.MeshStandardMaterial) {
                if (baseColor) {
                    const tinted = baseColor.clone();
                    if (lower.includes("inner")) tinted.multiplyScalar(0.78);
                    else if (lower.includes("accent")) tinted.offsetHSL(0.012, 0.04, 0.045);
                    m.color.copy(tinted);
                }
                const wantTransparent = opacity < 0.99;
                m.transparent = wantTransparent;
                m.opacity = opacity;
                m.depthWrite = !wantTransparent;
                m.needsUpdate = true;
            }
        }
    });
}

/**
 * Interactive mini Three.js studio turntable preview for a selected 3D Digital Twin asset.
 * Supports drag-to-spin, smooth auto-turntable, real `.glb` loading, built-in props, and live 4-season tree rigs.
 */
function resolveDefaultPreviewAccent(): string {
    if (typeof window === "undefined") return "rgb(56, 189, 248)";
    return (
        getComputedStyle(document.documentElement).getPropertyValue("--status-info").trim() ||
        "rgb(56, 189, 248)"
    );
}

export function TwinAssetPreview3D({
    glbUrl = null,
    builtinId = null,
    activeSeason = "summer",
    seasonalFoliage = null,
    accentHex = resolveDefaultPreviewAccent(),
    dimensionsLabel = null,
    caption = null,
    heightPx = 152,
}: TwinAssetPreview3DProps) {
    const hostRef = useRef<HTMLDivElement | null>(null);
    const [loadedUrl, setLoadedUrl] = useState<string | null>(null);
    const [failedUrl, setFailedUrl] = useState<string | null>(null);
    const [webglUnavailable, setWebglUnavailable] = useState(false);
    const [autoSpin, setAutoSpin] = useState(true);

    const loading = Boolean(glbUrl) && loadedUrl !== glbUrl && failedUrl !== glbUrl && !webglUnavailable;
    const error = webglUnavailable || (Boolean(glbUrl) && failedUrl === glbUrl);

    const autoSpinRef = useRef(autoSpin);
    const seasonRef = useRef(activeSeason);
    const foliageRef = useRef(seasonalFoliage);

    useEffect(() => {
        autoSpinRef.current = autoSpin;
    }, [autoSpin]);

    useEffect(() => {
        seasonRef.current = activeSeason;
        foliageRef.current = seasonalFoliage;
    }, [activeSeason, seasonalFoliage]);

    const modelGroupRef = useRef<THREE.Group | null>(null);
    const currentModelRef = useRef<THREE.Object3D | null>(null);
    const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
    const yawRef = useRef(0.55);
    const pitchRef = useRef(0.28);
    const distRef = useRef(2.4);

    // Mount single lightweight Three.js preview renderer once per open card
    useEffect(() => {
        const host = hostRef.current;
        if (!host) return;

        let renderer: THREE.WebGLRenderer;
        try {
            renderer = new THREE.WebGLRenderer({
                antialias: true,
                alpha: true,
                powerPreference: "low-power",
            });
        } catch {
            queueMicrotask(() => setWebglUnavailable(true));
            return;
        }
        renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
        renderer.outputColorSpace = THREE.SRGBColorSpace;
        renderer.toneMapping = THREE.ACESFilmicToneMapping;
        renderer.toneMappingExposure = 1.12;
        renderer.domElement.style.width = "100%";
        renderer.domElement.style.height = "100%";
        renderer.domElement.style.display = "block";
        host.appendChild(renderer.domElement);

        const scene = new THREE.Scene();
        const pmrem = new THREE.PMREMGenerator(renderer);
        const envTarget = pmrem.fromScene(new RoomEnvironment(), 0.04);
        scene.environment = envTarget.texture;
        pmrem.dispose();

        const hemi = new THREE.HemisphereLight(0xf4f8ff, 0x262933, 0.9);
        scene.add(hemi);
        const keyLight = new THREE.DirectionalLight(0xfff6e8, 1.35);
        keyLight.position.set(3.2, 4.8, 3.8);
        scene.add(keyLight);
        const rimLight = new THREE.DirectionalLight(0x93c5fd, 0.65);
        rimLight.position.set(-3.5, 2.2, -3.0);
        scene.add(rimLight);

        // Subtle architectural pedestal disc + hairline ring
        const disc = new THREE.Mesh(
            new THREE.CircleGeometry(0.92, 40),
            new THREE.MeshBasicMaterial({
                color: new THREE.Color(accentHex),
                transparent: true,
                opacity: 0.08,
                depthWrite: false,
            }),
        );
        disc.rotation.x = -Math.PI / 2;
        disc.position.y = -0.5;
        scene.add(disc);

        const ring = new THREE.Mesh(
            new THREE.RingGeometry(0.9, 0.925, 48),
            new THREE.MeshBasicMaterial({
                color: new THREE.Color(accentHex),
                transparent: true,
                opacity: 0.28,
                side: THREE.DoubleSide,
                depthWrite: false,
            }),
        );
        ring.rotation.x = -Math.PI / 2;
        ring.position.y = -0.498;
        scene.add(ring);

        const modelGroup = new THREE.Group();
        scene.add(modelGroup);
        modelGroupRef.current = modelGroup;

        const camera = new THREE.PerspectiveCamera(36, 2, 0.05, 80);
        cameraRef.current = camera;

        const resize = () => {
            const w = Math.max(64, host.clientWidth);
            const h = Math.max(64, host.clientHeight);
            renderer.setSize(w, h, false);
            camera.aspect = w / h;
            camera.updateProjectionMatrix();
        };
        resize();
        const ro = new ResizeObserver(resize);
        ro.observe(host);

        // Pointer drag to orbit the preview model smoothly
        let dragging = false;
        let lastX = 0;
        let lastY = 0;
        const onPointerDown = (e: PointerEvent) => {
            dragging = true;
            lastX = e.clientX;
            lastY = e.clientY;
            renderer.domElement.setPointerCapture(e.pointerId);
        };
        const onPointerMove = (e: PointerEvent) => {
            if (!dragging) return;
            const dx = e.clientX - lastX;
            const dy = e.clientY - lastY;
            lastX = e.clientX;
            lastY = e.clientY;
            yawRef.current -= dx * 0.012;
            pitchRef.current = Math.max(0.05, Math.min(1.15, pitchRef.current + dy * 0.008));
        };
        const onPointerUp = (e: PointerEvent) => {
            dragging = false;
            if (renderer.domElement.hasPointerCapture(e.pointerId)) {
                renderer.domElement.releasePointerCapture(e.pointerId);
            }
        };
        renderer.domElement.addEventListener("pointerdown", onPointerDown);
        renderer.domElement.addEventListener("pointermove", onPointerMove);
        renderer.domElement.addEventListener("pointerup", onPointerUp);
        renderer.domElement.addEventListener("pointercancel", onPointerUp);

        let rafId = 0;
        let lastTime = performance.now();
        const tick = (now: number) => {
            rafId = window.requestAnimationFrame(tick);
            const dt = Math.min(0.05, (now - lastTime) / 1000);
            lastTime = now;
            if (autoSpinRef.current && !dragging) {
                yawRef.current += dt * 0.42;
            }
            const r = distRef.current;
            const p = pitchRef.current;
            const y = yawRef.current;
            camera.position.set(
                Math.sin(y) * Math.cos(p) * r,
                Math.sin(p) * r + 0.04,
                Math.cos(y) * Math.cos(p) * r,
            );
            camera.lookAt(0, 0.02, 0);
            renderer.render(scene, camera);
        };
        rafId = window.requestAnimationFrame(tick);

        return () => {
            window.cancelAnimationFrame(rafId);
            ro.disconnect();
            renderer.domElement.removeEventListener("pointerdown", onPointerDown);
            renderer.domElement.removeEventListener("pointermove", onPointerMove);
            renderer.domElement.removeEventListener("pointerup", onPointerUp);
            renderer.domElement.removeEventListener("pointercancel", onPointerUp);
            if (currentModelRef.current) {
                disposeObj(currentModelRef.current);
                currentModelRef.current = null;
            }
            modelGroupRef.current = null;
            cameraRef.current = null;
            envTarget.dispose();
            disc.geometry.dispose();
            (disc.material as THREE.Material).dispose();
            ring.geometry.dispose();
            (ring.material as THREE.Material).dispose();
            renderer.dispose();
            renderer.forceContextLoss();
            if (renderer.domElement.parentNode === host) {
                host.removeChild(renderer.domElement);
            }
        };
    }, [accentHex]);

    // Load or swap model inside the mounted turntable stage
    useEffect(() => {
        const group = modelGroupRef.current;
        if (!group) return;
        let cancelled = false;

        const clearCurrent = () => {
            while (group.children.length > 0) {
                const c = group.children[0];
                if (!c) break;
                group.remove(c);
                disposeObj(c);
            }
            currentModelRef.current = null;
        };

        const mountCentered = (obj: THREE.Object3D) => {
            clearCurrent();
            const box = new THREE.Box3().setFromObject(obj);
            if (!box.isEmpty()) {
                const size = new THREE.Vector3();
                const center = new THREE.Vector3();
                box.getSize(size);
                box.getCenter(center);
                const maxDim = Math.max(size.x, size.y, size.z, 0.01);
                const scale = 1.15 / maxDim;
                obj.scale.multiplyScalar(scale);
                obj.position.set(-center.x * scale, -box.min.y * scale - 0.495, -center.z * scale);
                // Re-center vertically slightly if very flat object
                const scaledH = size.y * scale;
                if (scaledH < 0.45) {
                    obj.position.y += (0.45 - scaledH) * 0.25;
                }
                distRef.current = 2.15;
            }
            if (foliageRef.current) {
                applyFoliagePreview(obj, foliageRef.current, seasonRef.current);
            }
            group.add(obj);
            currentModelRef.current = obj;
        };

        if (!glbUrl && builtinId) {
            const built = buildBuiltinLibraryMesh(builtinId);
            mountCentered(built);
            return;
        }

        if (!glbUrl) {
            clearCurrent();
            return;
        }

        const loader = new GLTFLoader();
        void fetchPreviewGlb(glbUrl)
            .then(
                (buf) =>
                    new Promise<{ scene: THREE.Group }>((resolve, reject) => {
                        loader.parse(buf.slice(0), "", resolve, reject);
                    }),
            )
            .then((gltf) => {
                if (cancelled) {
                    disposeObj(gltf.scene);
                    return;
                }
                mountCentered(gltf.scene);
                setLoadedUrl(glbUrl);
            })
            .catch(() => {
                if (!cancelled) {
                    setFailedUrl(glbUrl);
                }
            });

        return () => {
            cancelled = true;
        };
    }, [glbUrl, builtinId]);

    // Update live 4-season foliage tint/visibility when season changes without reloading GLB
    useEffect(() => {
        if (currentModelRef.current && seasonalFoliage) {
            applyFoliagePreview(currentModelRef.current, seasonalFoliage, activeSeason);
        }
    }, [activeSeason, seasonalFoliage]);

    return (
        <div
            className="relative w-full shrink-0 overflow-hidden border-b border-[var(--border-subtle)]/80 bg-[radial-gradient(ellipse_at_50%_40%,color-mix(in_srgb,var(--accent)_14%,var(--bg-subtle))_0%,var(--bg-canvas)_85%)]"
            style={{ height: `${heightPx}px` }}
        >
            <div
                ref={hostRef}
                className="h-full w-full cursor-grab active:cursor-grabbing"
                title="Drag to spin 3D preview"
            />

            {loading && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                    <div className="sentinel-canvas-hud flex items-center gap-2 rounded-full px-3 py-1 text-[11px] font-medium text-[var(--text-muted)]">
                        <span className="h-2 w-2 animate-pulse rounded-full bg-[var(--accent)]" />
                        Rendering 3D…
                    </div>
                </div>
            )}

            {error && !loading && (
                <div className="pointer-events-none absolute inset-0 flex items-center justify-center text-[11px] text-[var(--text-muted)]">
                    3D preview unavailable
                </div>
            )}

            {caption && (
                <div className="sentinel-canvas-hud pointer-events-none absolute bottom-2 left-2.5 max-w-[65%] truncate rounded-full px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                    {caption}
                </div>
            )}

            <div className="absolute right-2.5 bottom-2 flex items-center gap-1.5">
                {dimensionsLabel && (
                    <span className="sentinel-canvas-hud pointer-events-none rounded-full px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {dimensionsLabel}
                    </span>
                )}
                <button
                    type="button"
                    onClick={() => setAutoSpin((v) => !v)}
                    aria-pressed={autoSpin}
                    title={autoSpin ? "Pause turntable spin" : "Resume turntable spin"}
                    className={`flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border transition ${
                        autoSpin
                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "sentinel-canvas-hud text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    }`}
                >
                    <RotateCw className={`h-3 w-3 ${autoSpin ? "animate-[spin_8s_linear_infinite]" : ""}`} />
                </button>
            </div>
        </div>
    );
}
