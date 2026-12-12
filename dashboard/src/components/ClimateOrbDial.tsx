import { useId, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from "react";
import { Flame, Minus, Plus, Power, Snowflake, Wind } from "lucide-react";
import { hapticTap } from "../pwa/nativeCapabilities";

export const CLIMATE_ORB_MIN_F = 50;
export const CLIMATE_ORB_MAX_F = 88;
const ARC_START_DEG = 135;
const ARC_SWEEP_DEG = 270;
const TICK_TEMPS = Array.from(
    { length: CLIMATE_ORB_MAX_F - CLIMATE_ORB_MIN_F + 1 },
    (_, i) => CLIMATE_ORB_MIN_F + i,
);

function clampTemp(v: number): number {
    return Math.max(CLIMATE_ORB_MIN_F, Math.min(CLIMATE_ORB_MAX_F, v));
}

function tempToAngleDeg(tempF: number): number {
    const ratio = (clampTemp(tempF) - CLIMATE_ORB_MIN_F) / (CLIMATE_ORB_MAX_F - CLIMATE_ORB_MIN_F);
    return ARC_START_DEG + ratio * ARC_SWEEP_DEG;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number): { x: number; y: number } {
    const rad = (angleDeg * Math.PI) / 180;
    return {
        x: cx + r * Math.cos(rad),
        y: cy + r * Math.sin(rad),
    };
}

function describeArc(cx: number, cy: number, r: number, startDeg: number, endDeg: number): string {
    const sweep = endDeg - startDeg;
    if (Math.abs(sweep) < 0.25) return "";
    const start = polarToCartesian(cx, cy, r, startDeg);
    const end = polarToCartesian(cx, cy, r, endDeg);
    const largeArc = Math.abs(sweep) > 180 ? 1 : 0;
    const sweepFlag = sweep >= 0 ? 1 : 0;
    return `M ${start.x.toFixed(2)} ${start.y.toFixed(2)} A ${r} ${r} 0 ${largeArc} ${sweepFlag} ${end.x.toFixed(2)} ${end.y.toFixed(2)}`;
}

// Deterministic, organically spaced thermal particles around the orb perimeter
interface ParticleSpec {
    id: number;
    leftPct: number;
    topPct: number;
    size: number;
    driftX: number;
    dur: number;
    delay: number;
    kind: "ember" | "wisp";
}

const HEAT_PARTICLES: ParticleSpec[] = [
    { id: 1, leftPct: 16, topPct: 72, size: 4, driftX: 10, dur: 2.9, delay: -0.3, kind: "ember" },
    { id: 2, leftPct: 24, topPct: 80, size: 3, driftX: -7, dur: 3.4, delay: -1.4, kind: "ember" },
    { id: 3, leftPct: 33, topPct: 86, size: 4.5, driftX: 8, dur: 2.7, delay: -2.1, kind: "ember" },
    { id: 4, leftPct: 44, topPct: 88, size: 3.5, driftX: -9, dur: 3.1, delay: -0.9, kind: "ember" },
    { id: 5, leftPct: 56, topPct: 87, size: 4, driftX: 11, dur: 2.8, delay: -1.8, kind: "ember" },
    { id: 6, leftPct: 68, topPct: 83, size: 3, driftX: -8, dur: 3.5, delay: -0.5, kind: "ember" },
    { id: 7, leftPct: 77, topPct: 75, size: 4.5, driftX: 7, dur: 2.6, delay: -2.4, kind: "ember" },
    { id: 8, leftPct: 84, topPct: 64, size: 3.5, driftX: -10, dur: 3.2, delay: -1.1, kind: "ember" },
    { id: 9, leftPct: 12, topPct: 56, size: 3, driftX: 6, dur: 3.6, delay: -2.7, kind: "ember" },
    { id: 10, leftPct: 88, topPct: 50, size: 3, driftX: -6, dur: 3.3, delay: -0.2, kind: "ember" },
    { id: 11, leftPct: 21, topPct: 42, size: 2.5, driftX: 9, dur: 2.9, delay: -1.6, kind: "ember" },
    { id: 12, leftPct: 79, topPct: 38, size: 2.5, driftX: -9, dur: 3.0, delay: -2.2, kind: "ember" },
    { id: 13, leftPct: 38, topPct: 24, size: 3, driftX: 7, dur: 2.5, delay: -0.7, kind: "ember" },
    { id: 14, leftPct: 62, topPct: 22, size: 3.5, driftX: -7, dur: 2.8, delay: -1.9, kind: "ember" },
];

const COOL_PARTICLES: ParticleSpec[] = [
    { id: 1, leftPct: 18, topPct: 18, size: 4, driftX: -8, dur: 3.6, delay: -0.4, kind: "wisp" },
    { id: 2, leftPct: 29, topPct: 12, size: 3.5, driftX: 7, dur: 4.1, delay: -1.9, kind: "wisp" },
    { id: 3, leftPct: 42, topPct: 10, size: 4.5, driftX: -9, dur: 3.5, delay: -2.8, kind: "wisp" },
    { id: 4, leftPct: 56, topPct: 11, size: 3, driftX: 9, dur: 3.9, delay: -1.0, kind: "wisp" },
    { id: 5, leftPct: 70, topPct: 15, size: 4, driftX: -7, dur: 3.4, delay: -2.3, kind: "wisp" },
    { id: 6, leftPct: 81, topPct: 24, size: 3.5, driftX: 8, dur: 4.2, delay: -0.6, kind: "wisp" },
    { id: 7, leftPct: 12, topPct: 34, size: 3, driftX: -6, dur: 3.8, delay: -1.5, kind: "wisp" },
    { id: 8, leftPct: 87, topPct: 38, size: 3.5, driftX: 6, dur: 3.7, delay: -2.6, kind: "wisp" },
    { id: 9, leftPct: 15, topPct: 54, size: 3, driftX: 8, dur: 4.0, delay: -0.9, kind: "wisp" },
    { id: 10, leftPct: 85, topPct: 58, size: 3, driftX: -8, dur: 3.5, delay: -1.8, kind: "wisp" },
    { id: 11, leftPct: 25, topPct: 68, size: 2.5, driftX: -7, dur: 3.3, delay: -2.1, kind: "wisp" },
    { id: 12, leftPct: 74, topPct: 70, size: 2.5, driftX: 7, dur: 3.6, delay: -0.2, kind: "wisp" },
    { id: 13, leftPct: 46, topPct: 74, size: 3, driftX: -5, dur: 3.9, delay: -1.3, kind: "wisp" },
    { id: 14, leftPct: 58, topPct: 72, size: 3, driftX: 5, dur: 4.1, delay: -2.9, kind: "wisp" },
];

export interface ClimateOrbDialProps {
    name: string;
    currentTempF: number | null;
    targetTempF: number;
    heatSetpointF?: number;
    coolSetpointF?: number;
    mode: string;
    hvacState: string;
    disabled?: boolean;
    reorderMode?: boolean;
    onCommitTarget: (nextTempF: number) => void;
    onStepTarget: (delta: number) => void;
}

export function ClimateOrbDial({
    name,
    currentTempF,
    targetTempF,
    heatSetpointF = 68,
    coolSetpointF = 74,
    mode,
    hvacState,
    disabled = false,
    reorderMode = false,
    onCommitTarget,
    onStepTarget,
}: ClimateOrbDialProps) {
    const uid = useId().replace(/:/g, "");
    const svgRef = useRef<SVGSVGElement | null>(null);
    const stageRef = useRef<HTMLDivElement | null>(null);
    const lastHapticTempRef = useRef<number | null>(null);

    const [dragTarget, setDragTarget] = useState<number | null>(null);
    const [tilt, setTilt] = useState<{ rx: number; ry: number }>({ rx: 0, ry: 0 });
    const dragActiveRef = useRef(false);
    const dragMovedRef = useRef(false);
    const dragStartClientRef = useRef<{ x: number; y: number } | null>(null);

    const activeMode = mode.toLowerCase();
    const isOff = activeMode === "off";
    const isAuto = activeMode === "auto";
    const displayTargetF = dragTarget ?? targetTempF;

    // Live thermal state + immediate preview when user drags above/below current room temp
    const previewHeat =
        dragTarget !== null && !isOff && !isAuto && currentTempF !== null && dragTarget > currentTempF + 0.4;
    const previewCool =
        dragTarget !== null && !isOff && !isAuto && currentTempF !== null && dragTarget < currentTempF - 0.4;

    const isHeating = hvacState === "heating" || (previewHeat && activeMode !== "cool");
    const isCooling = hvacState === "cooling" || (previewCool && activeMode !== "heat");
    const isFanOnly = !isHeating && !isCooling && hvacState === "fan";

    // Rich thermal palette (distinct warm ember vs glacial cyan, harmonized with theme)
    const heatPrimary = "var(--accent)";
    const heatHot = "var(--accent-hover)";
    const heatGlow = "color-mix(in srgb, var(--accent) 55%, transparent)";
    const coolPrimary = "var(--status-info)";
    const coolDeep = "var(--chart-3)";
    const coolGlow = "color-mix(in srgb, var(--status-info) 52%, transparent)";

    const activeTone = isOff
        ? "var(--text-muted)"
        : isHeating || activeMode === "heat"
          ? heatPrimary
          : isCooling || activeMode === "cool"
            ? coolPrimary
            : "var(--accent)";

    // Strict 1:1 coordinate space (280×280, true center at 140,140)
    const size = 280;
    const cx = 140;
    const cy = 140;
    const trackR = 108;
    const tickOuterR = 115;
    const tickInnerMajorR = 102;
    const tickInnerMinorR = 106;

    const targetAngle = tempToAngleDeg(displayTargetF);
    const currentAngle = currentTempF !== null ? tempToAngleDeg(currentTempF) : null;
    const knobPos = polarToCartesian(cx, cy, trackR, targetAngle);
    const minLabelPos = polarToCartesian(cx, cy, 126, ARC_START_DEG + 3);
    const maxLabelPos = polarToCartesian(cx, cy, 126, ARC_START_DEG + ARC_SWEEP_DEG - 3);

    // Thermal energy sweep arc path
    const trackBgPath = describeArc(cx, cy, trackR, ARC_START_DEG, ARC_START_DEG + ARC_SWEEP_DEG);
    let activeArcPath = "";
    let autoHeatArcPath = "";
    let autoCoolArcPath = "";

    if (!isOff) {
        if (isAuto) {
            autoHeatArcPath = describeArc(cx, cy, trackR, ARC_START_DEG, tempToAngleDeg(heatSetpointF));
            autoCoolArcPath = describeArc(
                cx,
                cy,
                trackR,
                tempToAngleDeg(coolSetpointF),
                ARC_START_DEG + ARC_SWEEP_DEG,
            );
        } else if (activeMode === "cool") {
            activeArcPath = describeArc(cx, cy, trackR, targetAngle, ARC_START_DEG + ARC_SWEEP_DEG);
        } else {
            activeArcPath = describeArc(cx, cy, trackR, ARC_START_DEG, targetAngle);
        }
    }

    // Active thermal gap arc between current room temp and target temp (shows work being done!)
    const deltaArcPath =
        !isOff && !isAuto && currentAngle !== null && Math.abs(targetAngle - currentAngle) > 2
            ? describeArc(
                  cx,
                  cy,
                  trackR,
                  Math.min(currentAngle, targetAngle),
                  Math.max(currentAngle, targetAngle),
              )
            : "";

    const computeTempFromPointer = (clientX: number, clientY: number): number | null => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        const x = ((clientX - rect.left) / rect.width) * size - cx;
        const y = ((clientY - rect.top) / rect.height) * size - cy;
        let deg = (Math.atan2(y, x) * 180) / Math.PI;
        if (deg < 0) deg += 360;
        let rel = deg - ARC_START_DEG;
        if (rel < 0) rel += 360;
        if (rel > ARC_SWEEP_DEG) {
            rel = rel > ARC_SWEEP_DEG + (360 - ARC_SWEEP_DEG) / 2 ? 0 : ARC_SWEEP_DEG;
        }
        const ratio = Math.max(0, Math.min(1, rel / ARC_SWEEP_DEG));
        return Math.round(CLIMATE_ORB_MIN_F + ratio * (CLIMATE_ORB_MAX_F - CLIMATE_ORB_MIN_F));
    };

    const updateTiltFromPointer = (clientX: number, clientY: number) => {
        if (reorderMode) return;
        const el = stageRef.current;
        if (!el) return;
        const rect = el.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return;
        const nx = ((clientX - rect.left) / rect.width - 0.5) * 2; // -1..1
        const ny = ((clientY - rect.top) / rect.height - 0.5) * 2; // -1..1
        const maxTilt = 7.5;
        setTilt({
            rx: Math.max(-maxTilt, Math.min(maxTilt, -ny * maxTilt)),
            ry: Math.max(-maxTilt, Math.min(maxTilt, nx * maxTilt)),
        });
    };

    const toSvgPoint = (clientX: number, clientY: number): { x: number; y: number } | null => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        if (rect.width <= 0 || rect.height <= 0) return null;
        return {
            x: ((clientX - rect.left) / rect.width) * size,
            y: ((clientY - rect.top) / rect.height) * size,
        };
    };

    const isNearKnob = (clientX: number, clientY: number, radiusSvg: number): boolean => {
        const pt = toSvgPoint(clientX, clientY);
        if (!pt) return false;
        const dx = pt.x - knobPos.x;
        const dy = pt.y - knobPos.y;
        return Math.hypot(dx, dy) <= radiusSvg;
    };

    const isOnTrackRing = (clientX: number, clientY: number): boolean => {
        const pt = toSvgPoint(clientX, clientY);
        if (!pt) return false;
        const r = Math.hypot(pt.x - cx, pt.y - cy);
        return r >= 86 && r <= 128;
    };

    const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (reorderMode || disabled || isOff || isAuto) return;
        // Safety against accidental scroll touches on mobile:
        // - Touch / pen MUST grab the setpoint thumb knob directly (not random taps on the dial while scrolling).
        // - Mouse must start on the thumb knob or outer dial ring (never on the center readout glass).
        const isTouch = e.pointerType === "touch" || e.pointerType === "pen";
        const canStartDrag = isTouch
            ? isNearKnob(e.clientX, e.clientY, 26)
            : isNearKnob(e.clientX, e.clientY, 22) || isOnTrackRing(e.clientX, e.clientY);
        if (!canStartDrag) return;

        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        dragActiveRef.current = true;
        dragMovedRef.current = false;
        dragStartClientRef.current = { x: e.clientX, y: e.clientY };
        updateTiltFromPointer(e.clientX, e.clientY);
        // Start from current target so simply touching the knob never jumps the temperature
        setDragTarget(targetTempF);
        lastHapticTempRef.current = targetTempF;
        hapticTap();
    };

    const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (e.pointerType !== "touch") {
            updateTiltFromPointer(e.clientX, e.clientY);
        }
        if (!dragActiveRef.current || dragTarget === null) return;
        const start = dragStartClientRef.current;
        if (start && !dragMovedRef.current) {
            if (Math.hypot(e.clientX - start.x, e.clientY - start.y) < 6) {
                return;
            }
            dragMovedRef.current = true;
        }
        updateTiltFromPointer(e.clientX, e.clientY);
        const next = computeTempFromPointer(e.clientX, e.clientY);
        if (next !== null && next !== dragTarget) {
            setDragTarget(next);
            if (lastHapticTempRef.current !== next) {
                lastHapticTempRef.current = next;
                hapticTap();
            }
        }
    };

    const handlePointerCancel = () => {
        // NEVER commit on pointer cancel (browser scroll takeover / system gesture)
        dragActiveRef.current = false;
        dragMovedRef.current = false;
        dragStartClientRef.current = null;
        setDragTarget(null);
        lastHapticTempRef.current = null;
        setTilt({ rx: 0, ry: 0 });
    };

    const handlePointerUp = () => {
        if (!dragActiveRef.current || dragTarget === null) {
            handlePointerCancel();
            return;
        }
        const finalTemp = dragTarget;
        const didMove = dragMovedRef.current;
        dragActiveRef.current = false;
        dragMovedRef.current = false;
        dragStartClientRef.current = null;
        setDragTarget(null);
        lastHapticTempRef.current = null;
        setTilt({ rx: 0, ry: 0 });
        if (didMove && finalTemp !== targetTempF) {
            onCommitTarget(finalTemp);
        }
    };

    const statusBadgeText = isHeating
        ? "Heating"
        : isCooling
          ? "Cooling"
          : isFanOnly
            ? "Fan"
            : isOff
              ? "Off"
              : isAuto
                ? "Auto"
                : "Holding";

    const subtitleText = isOff
        ? "System paused"
        : isAuto
          ? `Band ${heatSetpointF}°–${coolSetpointF}°`
          : dragTarget !== null
            ? `Release for ${displayTargetF}°F`
            : isHeating
              ? `Warming to ${displayTargetF}°`
              : isCooling
                ? `Cooling to ${displayTargetF}°`
                : "Room temp";

    const particles = isHeating ? HEAT_PARTICLES : isCooling ? COOL_PARTICLES : [];

    return (
        <div className="relative my-2 flex flex-col items-center justify-center">
            {/* 3D Perspective Stage + Ambient Particle Halo */}
            <div
                ref={stageRef}
                onPointerLeave={() => {
                    if (dragTarget === null) setTilt({ rx: 0, ry: 0 });
                }}
                className="sentinel-climate-3d-stage relative flex w-full max-w-[276px] items-center justify-center py-1"
            >
                {/* Living Thermal Halo Glow Behind Orb */}
                {!isOff && (
                    <div
                        aria-hidden="true"
                        className={`pointer-events-none absolute inset-4 rounded-full blur-2xl transition-opacity duration-500 ${
                            isHeating || isCooling ? "sentinel-thermal-breathe" : "opacity-30"
                        }`}
                        style={{
                            background: isHeating
                                ? "radial-gradient(circle, rgba(249,115,22,0.42) 0%, rgba(251,146,60,0.14) 55%, transparent 74%)"
                                : isCooling
                                  ? "radial-gradient(circle, rgba(56,189,248,0.40) 0%, rgba(14,165,233,0.14) 55%, transparent 74%)"
                                  : "radial-gradient(circle, color-mix(in srgb, var(--accent) 18%, transparent) 0%, transparent 70%)",
                        }}
                    />
                )}

                {/* GPU-Composited Thermal Particle Field (Heating Embers / Cooling Frost) */}
                {particles.length > 0 && (
                    <div
                        aria-hidden="true"
                        className="pointer-events-none absolute -inset-x-5 -inset-y-3 z-20 overflow-visible"
                    >
                        {particles.map((p) => {
                            const particleStyle = {
                                left: `${p.leftPct}%`,
                                top: `${p.topPct}%`,
                                width: `${p.size}px`,
                                height: `${p.size}px`,
                                "--drift-x": `${p.driftX}px`,
                                "--dur": `${p.dur}s`,
                                "--delay": `${p.delay}s`,
                                background: isHeating
                                    ? "radial-gradient(circle, var(--accent-fg) 0%, var(--accent) 55%, transparent 100%)"
                                    : "radial-gradient(circle, var(--bg-elevated) 0%, var(--status-info) 55%, transparent 100%)",
                                boxShadow: isHeating
                                    ? `0 0 ${p.size * 2.4}px ${heatGlow}`
                                    : `0 0 ${p.size * 2.4}px ${coolGlow}`,
                            } as CSSProperties;
                            return (
                                <span
                                    key={`${isHeating ? "h" : "c"}-${p.id}`}
                                    className={`absolute rounded-full ${
                                        isHeating ? "sentinel-heat-particle" : "sentinel-cool-particle"
                                    }`}
                                    style={particleStyle}
                                />
                            );
                        })}
                    </div>
                )}

                {/* 3D Tilted Sculpted Hardware Puck */}
                <div
                    className="sentinel-climate-3d-puck relative z-10 aspect-square w-full"
                    style={{
                        transform: `rotateX(${tilt.rx.toFixed(2)}deg) rotateY(${tilt.ry.toFixed(2)}deg)`,
                    }}
                >
                    <svg
                        ref={svgRef}
                        viewBox={`0 0 ${size} ${size}`}
                        className="block h-full w-full select-none overflow-visible"
                        style={{ touchAction: "pan-y" }}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerCancel}
                        role="slider"
                        aria-label={`${name} target temperature`}
                        aria-valuemin={CLIMATE_ORB_MIN_F}
                        aria-valuemax={CLIMATE_ORB_MAX_F}
                        aria-valuenow={displayTargetF}
                    >
                        <defs>
                            {/* 3D Anodized Outer Bezel Metallic Gradient */}
                            <linearGradient id={`${uid}-bezel`} x1="18%" y1="8%" x2="84%" y2="94%">
                                <stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
                                <stop offset="28%" stopColor="rgba(255,255,255,0.06)" />
                                <stop offset="72%" stopColor="rgba(0,0,0,0.22)" />
                                <stop offset="100%" stopColor="rgba(0,0,0,0.48)" />
                            </linearGradient>

                            {/* Machined Rim Specular Highlight */}
                            <linearGradient id={`${uid}-rim`} x1="20%" y1="0%" x2="80%" y2="100%">
                                <stop offset="0%" stopColor="rgba(255,255,255,0.42)" />
                                <stop offset="45%" stopColor="rgba(255,255,255,0.08)" />
                                <stop offset="100%" stopColor="rgba(0,0,0,0.35)" />
                            </linearGradient>

                            {/* Recessed Concave Crystal Dome Face */}
                            <radialGradient id={`${uid}-lens`} cx="48%" cy="38%" r="64%">
                                <stop
                                    offset="0%"
                                    stopColor={
                                        isHeating
                                            ? "rgba(249,115,22,0.16)"
                                            : isCooling
                                              ? "rgba(56,189,248,0.15)"
                                              : "rgba(255,255,255,0.06)"
                                    }
                                />
                                <stop offset="68%" stopColor="rgba(0,0,0,0.18)" />
                                <stop offset="100%" stopColor="rgba(0,0,0,0.44)" />
                            </radialGradient>

                            {/* Curved Crystal Specular Glass Reflection */}
                            <linearGradient id={`${uid}-sheen`} x1="50%" y1="0%" x2="50%" y2="100%">
                                <stop offset="0%" stopColor="rgba(255,255,255,0.22)" />
                                <stop offset="60%" stopColor="rgba(255,255,255,0.04)" />
                                <stop offset="100%" stopColor="rgba(255,255,255,0)" />
                            </linearGradient>

                            {/* Thermal Arc Gradients */}
                            <linearGradient id={`${uid}-heat-arc`} x1="0%" y1="100%" x2="100%" y2="0%">
                                <stop offset="0%" stopColor="var(--status-warn)" />
                                <stop offset="55%" stopColor={heatPrimary} />
                                <stop offset="100%" stopColor={heatHot} />
                            </linearGradient>
                            <linearGradient id={`${uid}-cool-arc`} x1="0%" y1="0%" x2="100%" y2="100%">
                                <stop offset="0%" stopColor="var(--chart-3)" />
                                <stop offset="55%" stopColor={coolPrimary} />
                                <stop offset="100%" stopColor={coolDeep} />
                            </linearGradient>

                            {/* Soft 3D Grounded Puck Drop Shadow */}
                            <filter id={`${uid}-puck-shadow`} x="-22%" y="-22%" width="144%" height="148%">
                                <feDropShadow
                                    dx="0"
                                    dy="12"
                                    stdDeviation="11"
                                    floodColor="black"
                                    floodOpacity="0.34"
                                />
                            </filter>

                            {/* Luminous Arc Bloom */}
                            <filter id={`${uid}-arc-glow`} x="-25%" y="-25%" width="150%" height="150%">
                                <feGaussianBlur stdDeviation="3.2" result="blur" />
                                <feMerge>
                                    <feMergeNode in="blur" />
                                    <feMergeNode in="SourceGraphic" />
                                </feMerge>
                            </filter>

                            {/* Tactile 3D Knob Shadow */}
                            <filter id={`${uid}-knob-shadow`} x="-50%" y="-50%" width="200%" height="200%">
                                <feDropShadow
                                    dx="0"
                                    dy="2.5"
                                    stdDeviation="2.6"
                                    floodColor="black"
                                    floodOpacity="0.45"
                                />
                            </filter>
                        </defs>

                        {/* 1. Outer 3D Machined Hardware Chassis */}
                        <g filter={`url(#${uid}-puck-shadow)`}>
                            <circle cx={cx} cy={cy} r={124} fill="var(--bg-surface-solid)" />
                            <circle
                                cx={cx}
                                cy={cy}
                                r={124}
                                fill={`url(#${uid}-bezel)`}
                                stroke={`url(#${uid}-rim)`}
                                strokeWidth={1.5}
                            />
                        </g>

                        {/* 2. Recessed Track Channel */}
                        <circle
                            cx={cx}
                            cy={cy}
                            r={118}
                            fill="var(--bg-canvas)"
                            fillOpacity={0.72}
                            stroke="rgba(0,0,0,0.28)"
                            strokeWidth={1}
                        />

                        {/* Track base groove arc */}
                        <path
                            d={trackBgPath}
                            fill="none"
                            stroke="var(--border-subtle)"
                            strokeOpacity={0.55}
                            strokeWidth={11}
                            strokeLinecap="round"
                        />

                        {/* 3. Luminous Active Thermal Energy Arc */}
                        {!isOff && isAuto && autoHeatArcPath && (
                            <path
                                d={autoHeatArcPath}
                                fill="none"
                                stroke={`url(#${uid}-heat-arc)`}
                                strokeWidth={8}
                                strokeLinecap="round"
                                opacity={0.85}
                            />
                        )}
                        {!isOff && isAuto && autoCoolArcPath && (
                            <path
                                d={autoCoolArcPath}
                                fill="none"
                                stroke={`url(#${uid}-cool-arc)`}
                                strokeWidth={8}
                                strokeLinecap="round"
                                opacity={0.85}
                            />
                        )}
                        {!isOff && !isAuto && activeArcPath && (
                            <path
                                d={activeArcPath}
                                fill="none"
                                stroke={
                                    isCooling || activeMode === "cool"
                                        ? `url(#${uid}-cool-arc)`
                                        : `url(#${uid}-heat-arc)`
                                }
                                strokeWidth={isHeating || isCooling ? 8.5 : 6.5}
                                strokeLinecap="round"
                                opacity={isHeating || isCooling ? 0.96 : 0.72}
                                filter={isHeating || isCooling ? `url(#${uid}-arc-glow)` : undefined}
                            />
                        )}

                        {/* Highlighted Delta Band Between Current Temp & Target */}
                        {deltaArcPath && (isHeating || isCooling) && (
                            <path
                                d={deltaArcPath}
                                fill="none"
                                stroke="var(--text-primary)"
                                strokeOpacity={0.34}
                                strokeWidth={3}
                                strokeLinecap="round"
                            />
                        )}

                        {/* 4. Precision Radial Micro-Ticks */}
                        {TICK_TEMPS.map((temp) => {
                            const angle = tempToAngleDeg(temp);
                            const isMajor = temp % 5 === 0;
                            const isTargetTick =
                                !isOff &&
                                (isAuto
                                    ? temp === heatSetpointF || temp === coolSetpointF
                                    : temp === displayTargetF);

                            let active = false;
                            if (!isOff) {
                                if (isAuto) {
                                    active = temp <= heatSetpointF || temp >= coolSetpointF;
                                } else if (activeMode === "cool") {
                                    active = temp >= displayTargetF;
                                } else {
                                    active = temp <= displayTargetF;
                                }
                            }

                            const innerR = isTargetTick
                                ? tickInnerMajorR - 3
                                : isMajor
                                  ? tickInnerMajorR
                                  : tickInnerMinorR;
                            const p1 = polarToCartesian(cx, cy, innerR, angle);
                            const p2 = polarToCartesian(cx, cy, tickOuterR, angle);

                            return (
                                <line
                                    key={temp}
                                    x1={p1.x}
                                    y1={p1.y}
                                    x2={p2.x}
                                    y2={p2.y}
                                    stroke={active ? "rgba(255,255,255,0.82)" : "var(--text-muted)"}
                                    strokeWidth={isTargetTick ? 2.4 : isMajor ? 1.7 : 1.1}
                                    strokeLinecap="round"
                                    opacity={active ? (isMajor ? 0.78 : 0.42) : isMajor ? 0.36 : 0.18}
                                />
                            );
                        })}

                        {/* 5. Sculpted Inner 3D Crystal Dome Lens */}
                        <circle
                            cx={cx}
                            cy={cy}
                            r={90}
                            fill="var(--bg-surface-solid)"
                            stroke={`url(#${uid}-rim)`}
                            strokeWidth={1.6}
                        />
                        <circle
                            cx={cx}
                            cy={cy}
                            r={88.5}
                            fill={`url(#${uid}-lens)`}
                            stroke={
                                isHeating
                                    ? "rgba(251,146,60,0.42)"
                                    : isCooling
                                      ? "rgba(56,189,248,0.42)"
                                      : "var(--border-subtle)"
                            }
                            strokeWidth={1.2}
                        />

                        {/* Subtle overhead curved glass lens highlight (shifts gently with 3D tilt) */}
                        <ellipse
                            cx={cx - tilt.ry * 1.1}
                            cy={cy - 44 - tilt.rx * 0.9}
                            rx={56}
                            ry={28}
                            fill={`url(#${uid}-sheen)`}
                            className="pointer-events-none"
                        />

                        {/* Current Room Temperature Indicator Needle on Inner Rim */}
                        {currentAngle !== null &&
                            !isOff &&
                            (() => {
                                const pInner = polarToCartesian(cx, cy, 85, currentAngle);
                                const pOuter = polarToCartesian(cx, cy, 97, currentAngle);
                                return (
                                    <line
                                        x1={pInner.x}
                                        y1={pInner.y}
                                        x2={pOuter.x}
                                        y2={pOuter.y}
                                        stroke="var(--text-primary)"
                                        strokeWidth={3}
                                        strokeLinecap="round"
                                        opacity={0.95}
                                    />
                                );
                            })()}

                        {/* 6. Floating 3D Tactile Setpoint Thumb Knob (only grab zone locks touch scroll!) */}
                        {!isOff && !isAuto && (
                            <g
                                filter={`url(#${uid}-knob-shadow)`}
                                className={
                                    reorderMode || disabled ? "" : "cursor-grab active:cursor-grabbing"
                                }
                                style={{ touchAction: reorderMode || disabled ? "auto" : "none" }}
                            >
                                {/* Generous invisible touch handle solely around the thumb knob */}
                                <circle cx={knobPos.x} cy={knobPos.y} r={24} fill="transparent" />
                                <circle
                                    cx={knobPos.x}
                                    cy={knobPos.y}
                                    r={dragTarget !== null ? 15.5 : 12.5}
                                    fill={activeTone}
                                    opacity={dragTarget !== null ? 0.28 : 0.18}
                                />
                                <circle
                                    cx={knobPos.x}
                                    cy={knobPos.y}
                                    r={dragTarget !== null ? 10 : 8.5}
                                    fill="var(--bg-surface-solid)"
                                    stroke={activeTone}
                                    strokeWidth={3.2}
                                />
                                <circle
                                    cx={knobPos.x - 1.5}
                                    cy={knobPos.y - 1.5}
                                    r={2.4}
                                    fill="var(--text-primary)"
                                    opacity={0.55}
                                />
                            </g>
                        )}

                        {/* Clean symmetric endpoint scale ticks */}
                        <text
                            x={minLabelPos.x}
                            y={minLabelPos.y + 4}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="var(--font-mono)"
                            opacity={0.62}
                        >
                            {CLIMATE_ORB_MIN_F}°
                        </text>
                        <text
                            x={maxLabelPos.x}
                            y={maxLabelPos.y + 4}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="var(--font-mono)"
                            opacity={0.62}
                        >
                            {CLIMATE_ORB_MAX_F}°
                        </text>
                    </svg>

                    {/* Optically Centered Centerpiece Readout (true 50%/50% center!) */}
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
                        <span
                            className="inline-flex items-center gap-1 rounded-full border px-2.5 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{
                                color: isHeating
                                    ? heatPrimary
                                    : isCooling
                                      ? coolPrimary
                                      : "var(--text-muted)",
                                borderColor: isHeating
                                    ? "rgba(251,146,60,0.35)"
                                    : isCooling
                                      ? "rgba(56,189,248,0.35)"
                                      : "var(--border-subtle)",
                                backgroundColor: isHeating
                                    ? "rgba(249,115,22,0.12)"
                                    : isCooling
                                      ? "rgba(56,189,248,0.12)"
                                      : "color-mix(in srgb, var(--bg-canvas) 65%, transparent)",
                            }}
                        >
                            {isHeating ? (
                                <Flame className="h-2.5 w-2.5" />
                            ) : isCooling ? (
                                <Snowflake className="h-2.5 w-2.5" />
                            ) : isFanOnly ? (
                                <Wind className="h-2.5 w-2.5" />
                            ) : isOff ? (
                                <Power className="h-2.5 w-2.5" />
                            ) : null}
                            {statusBadgeText}
                        </span>

                        <div className="mt-1.5 flex items-start justify-center pl-2 font-sans text-[46px] leading-none font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
                            <span>{currentTempF !== null ? currentTempF.toFixed(1) : "--"}</span>
                            <span className="mt-0.5 text-[22px] font-medium text-[var(--text-muted)]">°</span>
                        </div>

                        <div
                            className="mt-1.5 text-[11.5px] font-medium"
                            style={{
                                color:
                                    dragTarget !== null
                                        ? activeTone
                                        : isHeating
                                          ? heatPrimary
                                          : isCooling
                                            ? coolPrimary
                                            : "var(--text-muted)",
                            }}
                        >
                            {subtitleText}
                        </div>
                    </div>
                </div>
            </div>

            {/* Crisp Tactile Bottom Target Stepper Pill (cleanly spaced below orb, never overlapping) */}
            {!isAuto && (
                <div className="relative z-20 -mt-3 inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-1 shadow-[0_6px_18px_rgba(0,0,0,0.18),inset_0_1px_0_rgba(255,255,255,0.08)]">
                    <button
                        type="button"
                        aria-label={`Decrease ${name} temperature`}
                        onClick={() => {
                            hapticTap();
                            onStepTarget(-1);
                        }}
                        disabled={disabled || isOff || reorderMode}
                        className="sentinel-btn flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/80 text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                    >
                        <Minus className="h-4 w-4" />
                    </button>
                    <div className="min-w-[88px] px-1.5 text-center">
                        <div className="text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                            {dragTarget !== null ? "Setting" : "Target"}
                        </div>
                        <div
                            className="font-mono text-[15.5px] leading-tight font-bold tabular-nums"
                            style={{ color: isOff ? "var(--text-muted)" : activeTone }}
                        >
                            {isOff ? "OFF" : `${displayTargetF}°F`}
                        </div>
                    </div>
                    <button
                        type="button"
                        aria-label={`Increase ${name} temperature`}
                        onClick={() => {
                            hapticTap();
                            onStepTarget(1);
                        }}
                        disabled={disabled || isOff || reorderMode}
                        className="sentinel-btn flex h-9 w-9 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/80 text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] disabled:opacity-35"
                    >
                        <Plus className="h-4 w-4" />
                    </button>
                </div>
            )}
        </div>
    );
}
