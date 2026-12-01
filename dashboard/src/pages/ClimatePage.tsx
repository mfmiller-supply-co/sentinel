import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { DragDropProvider, DragOverlay, KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import { isSortableOperation, useSortable } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    ArrowDown,
    ArrowUp,
    ArrowUpDown,
    ArrowUpRight,
    CalendarClock,
    Check,
    ChevronLeft,
    ChevronRight,
    Clock,
    CloudSun,
    Droplets,
    Edit3,
    Flame,
    GripVertical,
    Minus,
    Plus,
    Power,
    RotateCcw,
    SlidersHorizontal,
    Snowflake,
    Sparkles,
    Thermometer,
    Trash2,
    TrendingDown,
    TrendingUp,
    Wind,
} from "lucide-react";
import { api, sentinelQueries, type DomainEvent, type Resource } from "../api/client";
import {
    CLIMATE_MAX_TEMP_F,
    CLIMATE_MIN_TEMP_F,
    COMFORT_ICONS,
    COMFORT_PREF_KEY,
    buildComfortCommandForThermostat,
    getComfortIcon,
    parseComfortSettings,
    resolveThermostatComfortTarget,
    type ComfortIconKey,
    type ComfortModeOption,
    type ComfortSetting,
    type ThermostatComfortOverride,
} from "../climate/comfortSettings";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import { Badge, Button, EmptyState, ModalDialog } from "../components/ui";
import { useResourceOrder } from "../hooks/useCameraOrder";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { toast } from "../store/toastStore";

const ARC_START_DEG = 135;
const ARC_SWEEP_DEG = 270;
const TICK_TEMPS = Array.from(
    { length: CLIMATE_MAX_TEMP_F - CLIMATE_MIN_TEMP_F + 1 },
    (_, i) => CLIMATE_MIN_TEMP_F + i,
);

const CLIMATE_DND_SENSORS = [
    PointerSensor.configure({
        activationConstraints: () => undefined,
        preventActivation: (event, source) => {
            const target = event.target;
            if (!(target instanceof Element)) return true;
            if (source.handle && (source.handle === target || source.handle.contains(target))) {
                return false;
            }
            return true;
        },
    }),
    KeyboardSensor,
];

const CLIMATE_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

const CLIMATE_DROP_ANIMATION = {
    duration: 220,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function tempToAngleDeg(tempF: number): number {
    const clamped = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F, tempF));
    const ratio = (clamped - CLIMATE_MIN_TEMP_F) / (CLIMATE_MAX_TEMP_F - CLIMATE_MIN_TEMP_F);
    return ARC_START_DEG + ratio * ARC_SWEEP_DEG;
}

function polarToCartesian(cx: number, cy: number, r: number, angleDeg: number) {
    const rad = (angleDeg * Math.PI) / 180;
    return {
        x: cx + r * Math.cos(rad),
        y: cy + r * Math.sin(rad),
    };
}

function formatRelativeShort(iso: string): string {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 45) return "Just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
}

function moveIdByOffset(ids: string[], index: number, delta: -1 | 1): string[] {
    const target = index + delta;
    if (target < 0 || target >= ids.length) return ids;
    const copy = [...ids];
    const item = copy[index];
    const swap = copy[target];
    if (item === undefined || swap === undefined) return ids;
    copy[index] = swap;
    copy[target] = item;
    return copy;
}

interface ClimateActivityItem {
    id: string;
    timestamp: string;
    resourceId: string | null;
    thermostatName: string;
    actor: string;
    sourceKind: "person" | "schedule" | "wall";
    direction: "up" | "down" | "neutral";
    title: string;
    deltaLabel: string | null;
    detail: string;
}

function formatModeLabel(mode: string): string {
    const m = mode.toLowerCase();
    if (m === "heat") return "Heat";
    if (m === "cool") return "Cool";
    if (m === "auto") return "Auto";
    if (m === "off") return "Off";
    return mode.charAt(0).toUpperCase() + mode.slice(1);
}

function buildClimateActivityFeed(
    events: DomainEvent[],
    resourcesById: Map<string, Resource>,
): ClimateActivityItem[] {
    const thermostatIds = new Set<string>();
    for (const r of resourcesById.values()) {
        if ((r.kind as string) === "thermostat") thermostatIds.add(r.id);
    }

    // Walk chronologically (oldest -> newest) so we can compute exact temperature deltas
    const chronological = [...events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const lastTargetByRes = new Map<string, number>();
    const lastModeByRes = new Map<string, string>();
    const lastCommandTsByRes = new Map<string, number>();
    const feed: ClimateActivityItem[] = [];

    for (const ev of chronological) {
        const payload = (ev.payload ?? {}) as Record<string, unknown>;
        const resId = ev.resource_id ?? null;
        const res = resId ? resourcesById.get(resId) : undefined;
        const tName =
            res?.name ??
            (typeof payload.resource_name === "string" && payload.resource_name
                ? payload.resource_name
                : "Thermostat");
        const evTs = Date.parse(ev.timestamp);

        if (ev.event_type === "command.completed") {
            const cmd = typeof payload.command_name === "string" ? payload.command_name : "";
            if (!cmd.startsWith("climate.")) continue;

            const input = (payload.input ?? {}) as Record<string, unknown>;
            const rawActor =
                typeof payload.actor_label === "string" && payload.actor_label.trim()
                    ? payload.actor_label.trim()
                    : ev.source.replace(/^user:/, "");
            const isAutomation =
                rawActor.toLowerCase().startsWith("automation") ||
                rawActor.toLowerCase() === "system" ||
                rawActor.toLowerCase() === "scheduler";
            const actor = isAutomation ? "Schedule" : rawActor;
            const sourceKind: ClimateActivityItem["sourceKind"] = isAutomation ? "schedule" : "person";

            if (resId && Number.isFinite(evTs)) {
                lastCommandTsByRes.set(resId, evTs);
            }

            if (cmd === "climate.set_target_temperature") {
                const nextTarget = asNum(input.target_temp_f);
                const heatF = asNum(input.heat_setpoint_f);
                const coolF = asNum(input.cool_setpoint_f);
                const modeIn = asStr(input.mode);

                if (nextTarget !== null) {
                    const rounded = Math.round(nextTarget);
                    const prev = resId ? lastTargetByRes.get(resId) : undefined;
                    if (resId) lastTargetByRes.set(resId, rounded);
                    if (modeIn && resId) lastModeByRes.set(resId, modeIn.toLowerCase());

                    const diff = prev !== undefined ? rounded - prev : null;
                    const direction: ClimateActivityItem["direction"] =
                        diff !== null && diff > 0 ? "up" : diff !== null && diff < 0 ? "down" : "neutral";
                    const verb = direction === "up" ? "raised" : direction === "down" ? "lowered" : "set";
                    const deltaLabel =
                        diff !== null && diff !== 0
                            ? `${diff > 0 ? `+${diff}°` : `−${Math.abs(diff)}°`}`
                            : null;
                    const detailParts = [
                        prev !== undefined && prev !== rounded ? `${prev}° → ${rounded}°F` : `${rounded}°F`,
                        modeIn ? formatModeLabel(modeIn) : null,
                    ].filter(Boolean);

                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor,
                        sourceKind,
                        direction,
                        title: `${actor} ${verb} ${tName} to ${rounded}°F`,
                        deltaLabel,
                        detail: detailParts.join(" · "),
                    });
                } else if (heatF !== null || coolF !== null) {
                    const range =
                        heatF !== null && coolF !== null
                            ? `${Math.round(heatF)}°–${Math.round(coolF)}°F`
                            : heatF !== null
                              ? `Heat ${Math.round(heatF)}°F`
                              : `Cool ${Math.round(coolF ?? 74)}°F`;
                    if (modeIn && resId) lastModeByRes.set(resId, modeIn.toLowerCase());
                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor,
                        sourceKind,
                        direction: "neutral",
                        title: `${actor} set ${tName} to ${range}`,
                        deltaLabel: null,
                        detail: modeIn ? `Mode: ${formatModeLabel(modeIn)}` : "Comfort range updated",
                    });
                }
            } else if (cmd === "climate.set_mode") {
                const modeIn = asStr(input.mode) ?? "heat";
                if (resId) lastModeByRes.set(resId, modeIn.toLowerCase());
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} switched ${tName} to ${formatModeLabel(modeIn)}`,
                    deltaLabel: null,
                    detail: "HVAC mode changed",
                });
            } else if (cmd === "climate.set_comfort_mode") {
                const cm = asStr(input.comfort_mode) ?? "home";
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} set ${tName} comfort to ${formatModeLabel(cm)}`,
                    deltaLabel: null,
                    detail: "Ecobee native comfort mode",
                });
            } else if (cmd === "climate.resume_schedule") {
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} resumed Ecobee schedule on ${tName}`,
                    deltaLabel: null,
                    detail: "Hold cleared",
                });
            }
            continue;
        }

        if (ev.event_type === "climate.updated" && resId && thermostatIds.has(resId)) {
            const nextTarget = asNum(payload.target_temp_f);
            const nextMode = asStr(payload.mode)?.toLowerCase() ?? null;
            const prevTarget = lastTargetByRes.get(resId);
            const prevMode = lastModeByRes.get(resId);
            const recentCmdTs = lastCommandTsByRes.get(resId);
            const causedBySentinel =
                recentCmdTs !== undefined && Number.isFinite(evTs) && Math.abs(evTs - recentCmdTs) < 25_000;

            if (nextTarget !== null) {
                const rounded = Math.round(nextTarget);
                if (prevTarget !== undefined && rounded !== prevTarget && !causedBySentinel) {
                    const diff = rounded - prevTarget;
                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor: "Ecobee / Wall",
                        sourceKind: "wall",
                        direction: diff > 0 ? "up" : "down",
                        title: `${tName} ${diff > 0 ? "raised" : "lowered"} to ${rounded}°F`,
                        deltaLabel: `${diff > 0 ? `+${diff}°` : `−${Math.abs(diff)}°`}`,
                        detail: `${prevTarget}° → ${rounded}°F · Changed on wall or Apple Home`,
                    });
                }
                lastTargetByRes.set(resId, rounded);
            }

            if (nextMode) {
                if (prevMode !== undefined && nextMode !== prevMode && !causedBySentinel) {
                    feed.push({
                        id: `${ev.id}-mode`,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor: "Ecobee / Wall",
                        sourceKind: "wall",
                        direction: "neutral",
                        title: `${tName} switched to ${formatModeLabel(nextMode)}`,
                        deltaLabel: null,
                        detail: `${formatModeLabel(prevMode)} → ${formatModeLabel(nextMode)} · Wall or Apple Home`,
                    });
                }
                lastModeByRes.set(resId, nextMode);
            }
        }
    }

    return feed.reverse();
}

function EcobeeConsoleCard({
    thermostat,
    index,
    totalCount,
    reorderMode,
    onMoveOrder,
    onCommand,
    isPending,
}: {
    thermostat: Resource;
    index: number;
    totalCount: number;
    reorderMode: boolean;
    onMoveOrder: (delta: -1 | 1) => void;
    onCommand: (cmd: string, input: Record<string, unknown>) => void;
    isPending: boolean;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: thermostat.id,
        index,
        group: "thermostats",
        type: "thermostat",
        transition: CLIMATE_SORTABLE_TRANSITION,
    });

    const st = asState(thermostat);
    const curF = asNum(st.current_temp_f);
    const serverTargetF = asNum(st.target_temp_f) ?? curF ?? 70;
    const serverHeatF = Math.round(asNum(st.heat_setpoint_f) ?? 68);
    const serverCoolF = Math.round(asNum(st.cool_setpoint_f) ?? 74);
    const humidity = asNum(st.humidity_pct);
    const airQuality = asStr(st.air_quality);
    const occupied = asBool(st.occupied);
    const mode = (asStr(st.mode) ?? "heat").toLowerCase();
    const hvacState = (asStr(st.hvac_state) ?? "idle").toLowerCase();
    const ecobeeMode = asStr(st.ecobee_mode);
    const holdActive = asBool(st.hold_active);
    const supportsNativeComfort = asBool(st.supports_native_comfort) === true;
    const supportsResumeSchedule = asBool(st.supports_resume_schedule) === true;

    const serverTargetRounded = Math.round(serverTargetF);
    const [dragTarget, setDragTarget] = useState<number | null>(null);
    const [optTarget, setOptTarget] = useState<{ val: number; base: number } | null>(null);
    const [optHeat, setOptHeat] = useState<{ val: number; base: number } | null>(null);
    const [optCool, setOptCool] = useState<{ val: number; base: number } | null>(null);
    const [optMode, setOptMode] = useState<{ val: string; base: string } | null>(null);
    const svgRef = useRef<SVGSVGElement | null>(null);

    const activeMode = optMode && optMode.base === mode ? optMode.val : mode;
    const displayTargetF =
        dragTarget ??
        (optTarget && optTarget.base === serverTargetRounded ? optTarget.val : serverTargetRounded);
    const displayHeatF = optHeat && optHeat.base === serverHeatF ? optHeat.val : serverHeatF;
    const displayCoolF = optCool && optCool.base === serverCoolF ? optCool.val : serverCoolF;

    const isHeating = hvacState === "heating";
    const isCooling = hvacState === "cooling";
    const isOff = activeMode === "off";

    // Theme-harmonized semantic tones
    const heatColor = "var(--accent)";
    const coolColor = "var(--status-info)";
    const activeTone = isOff
        ? "var(--text-muted)"
        : isHeating || activeMode === "heat"
          ? heatColor
          : isCooling || activeMode === "cool"
            ? coolColor
            : "var(--status-warn)";

    const cx = 130;
    const cy = 130;
    const tickOuterR = 112;
    const trackR = 104;
    const targetAngle = tempToAngleDeg(displayTargetF);
    const currentAngle = curF !== null ? tempToAngleDeg(curF) : null;
    const knobPos = polarToCartesian(cx, cy, trackR, targetAngle);
    const minLabelPos = polarToCartesian(cx, cy, 88, ARC_START_DEG + 4);
    const maxLabelPos = polarToCartesian(cx, cy, 88, ARC_START_DEG + ARC_SWEEP_DEG - 4);

    const computeTempFromPointer = (clientX: number, clientY: number): number | null => {
        const svg = svgRef.current;
        if (!svg) return null;
        const rect = svg.getBoundingClientRect();
        const x = ((clientX - rect.left) / rect.width) * 260 - cx;
        const y = ((clientY - rect.top) / rect.height) * 260 - cy;
        let deg = (Math.atan2(y, x) * 180) / Math.PI;
        if (deg < 0) deg += 360;
        let rel = deg - ARC_START_DEG;
        if (rel < 0) rel += 360;
        if (rel > ARC_SWEEP_DEG) {
            rel = rel > ARC_SWEEP_DEG + (360 - ARC_SWEEP_DEG) / 2 ? 0 : ARC_SWEEP_DEG;
        }
        const ratio = Math.max(0, Math.min(1, rel / ARC_SWEEP_DEG));
        return Math.round(CLIMATE_MIN_TEMP_F + ratio * (CLIMATE_MAX_TEMP_F - CLIMATE_MIN_TEMP_F));
    };

    const handlePointerDown = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (reorderMode || isOff || activeMode === "auto") return;
        e.currentTarget.setPointerCapture(e.pointerId);
        const next = computeTempFromPointer(e.clientX, e.clientY);
        if (next !== null) setDragTarget(next);
    };

    const handlePointerMove = (e: ReactPointerEvent<SVGSVGElement>) => {
        if (dragTarget === null) return;
        const next = computeTempFromPointer(e.clientX, e.clientY);
        if (next !== null) setDragTarget(next);
    };

    const handlePointerUp = () => {
        if (dragTarget === null) return;
        const finalTemp = dragTarget;
        setDragTarget(null);
        setOptTarget({ val: finalTemp, base: serverTargetRounded });
        onCommand("climate.set_target_temperature", { target_temp_f: finalTemp });
    };

    const stepTarget = (delta: number) => {
        const next = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F, displayTargetF + delta));
        setOptTarget({ val: next, base: serverTargetRounded });
        onCommand("climate.set_target_temperature", { target_temp_f: next });
    };

    const stepHeatBand = (delta: number) => {
        const next = Math.max(CLIMATE_MIN_TEMP_F, Math.min(displayCoolF - 2, displayHeatF + delta));
        setOptHeat({ val: next, base: serverHeatF });
        onCommand("climate.set_target_temperature", { heat_setpoint_f: next });
    };

    const stepCoolBand = (delta: number) => {
        const next = Math.max(displayHeatF + 2, Math.min(CLIMATE_MAX_TEMP_F, displayCoolF + delta));
        setOptCool({ val: next, base: serverCoolF });
        onCommand("climate.set_target_temperature", { cool_setpoint_f: next });
    };

    const selectMode = (nextMode: string) => {
        setOptMode({ val: nextMode, base: mode });
        onCommand("climate.set_mode", { mode: nextMode });
    };

    const statusBadgeText = isHeating
        ? "Heating"
        : isCooling
          ? "Cooling"
          : isOff
            ? "Off"
            : activeMode === "auto"
              ? "Auto"
              : "Holding";

    const statusLine = isHeating
        ? `Heating to ${displayTargetF}°`
        : isCooling
          ? `Cooling to ${displayTargetF}°`
          : isOff
            ? "System off"
            : activeMode === "auto"
              ? `Auto · ${displayHeatF}° – ${displayCoolF}°`
              : `${formatModeLabel(activeMode)} · Holding ${displayTargetF}°`;

    return (
        <section
            ref={ref}
            className={`sentinel-surface-card relative flex flex-col justify-between overflow-hidden rounded-[26px] p-5 transition sm:p-6 ${
                isDragging ? "opacity-45 ring-2 ring-[var(--accent)]" : ""
            } ${reorderMode ? "ring-1 ring-[var(--accent)]/45" : ""}`}
            style={{
                borderColor: isHeating
                    ? "color-mix(in srgb, var(--accent) 42%, var(--border-subtle))"
                    : isCooling
                      ? "color-mix(in srgb, var(--status-info) 42%, var(--border-subtle))"
                      : undefined,
            }}
        >
            {/* Subtle ambient thermal crown */}
            {!isOff && (
                <div
                    className="pointer-events-none absolute inset-x-0 top-0 h-28 opacity-55"
                    style={{
                        background: isHeating
                            ? "radial-gradient(ellipse 72% 85% at 50% -25%, color-mix(in srgb, var(--accent) 26%, transparent), transparent 72%)"
                            : isCooling
                              ? "radial-gradient(ellipse 72% 85% at 50% -25%, color-mix(in srgb, var(--status-info) 24%, transparent), transparent 72%)"
                              : "radial-gradient(ellipse 65% 75% at 50% -30%, color-mix(in srgb, var(--accent) 10%, transparent), transparent 75%)",
                    }}
                />
            )}

            {/* Header Row */}
            <div className="relative flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-start gap-2">
                    {reorderMode && (
                        <button
                            ref={handleRef}
                            type="button"
                            aria-label={`Drag to reorder ${thermostat.name}`}
                            className="mt-0.5 flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)] active:cursor-grabbing"
                            style={{ touchAction: "none" }}
                        >
                            <GripVertical className="h-4 w-4" />
                        </button>
                    )}
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span
                                className={`h-2 w-2 shrink-0 rounded-full ${
                                    isHeating || isCooling ? "animate-pulse" : ""
                                }`}
                                style={{
                                    backgroundColor: isHeating
                                        ? "var(--accent)"
                                        : isCooling
                                          ? "var(--status-info)"
                                          : isOff
                                            ? "var(--text-muted)"
                                            : "var(--status-ok)",
                                }}
                            />
                            <h2 className="truncate text-[18px] font-semibold tracking-tight text-[var(--text-primary)]">
                                {thermostat.name}
                            </h2>
                            {ecobeeMode && (
                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-2 py-0.5 text-[10.5px] font-semibold capitalize text-[var(--text-secondary)]">
                                    {ecobeeMode}
                                </span>
                            )}
                        </div>
                        <p
                            className="mt-0.5 pl-4 text-xs font-medium"
                            style={{
                                color: isHeating || isCooling ? activeTone : "var(--text-muted)",
                            }}
                        >
                            {statusLine}
                        </p>
                    </div>
                </div>

                {/* Right telemetry or Reorder steppers */}
                {reorderMode ? (
                    <div className="flex shrink-0 items-center gap-1">
                        <button
                            type="button"
                            disabled={index === 0}
                            onClick={() => onMoveOrder(-1)}
                            aria-label={`Move ${thermostat.name} earlier`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] transition hover:border-[var(--border-strong)] disabled:opacity-30"
                        >
                            <ChevronLeft className="h-4 w-4" />
                        </button>
                        <button
                            type="button"
                            disabled={index === totalCount - 1}
                            onClick={() => onMoveOrder(1)}
                            aria-label={`Move ${thermostat.name} later`}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] transition hover:border-[var(--border-strong)] disabled:opacity-30"
                        >
                            <ChevronRight className="h-4 w-4" />
                        </button>
                    </div>
                ) : (
                    <div className="flex shrink-0 items-center gap-2.5 text-xs text-[var(--text-muted)]">
                        {humidity !== null && (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--bg-subtle)]/70 px-2 py-0.5 font-mono text-[11.5px] text-[var(--text-secondary)]">
                                <Droplets className="h-3 w-3 text-[var(--status-info)]" />
                                {Math.round(humidity)}%
                            </span>
                        )}
                        {airQuality && (
                            <span className="hidden items-center gap-1 capitalize sm:inline-flex">
                                <Wind className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                {airQuality}
                            </span>
                        )}
                        {occupied !== null && (
                            <span
                                className={`hidden text-[11px] font-medium sm:inline ${
                                    occupied ? "text-[var(--status-ok)]" : "text-[var(--text-muted)]"
                                }`}
                            >
                                {occupied ? "Home" : "Away"}
                            </span>
                        )}
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: thermostat.id }}
                            title="Thermostat details"
                            className="flex h-7 w-7 items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                        >
                            <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                    </div>
                )}
            </div>

            {/* Precision Machined 270° Radial Tick Dial */}
            <div className="relative my-3 flex flex-col items-center justify-center">
                <div className="relative w-full max-w-[262px]">
                    <svg
                        ref={svgRef}
                        viewBox="0 0 260 248"
                        className={`w-full select-none ${
                            reorderMode || isOff || activeMode === "auto"
                                ? ""
                                : "cursor-grab active:cursor-grabbing"
                        }`}
                        style={{ touchAction: reorderMode ? "auto" : "none" }}
                        onPointerDown={handlePointerDown}
                        onPointerMove={handlePointerMove}
                        onPointerUp={handlePointerUp}
                        onPointerCancel={handlePointerUp}
                        role="slider"
                        aria-label={`${thermostat.name} target temperature`}
                        aria-valuemin={CLIMATE_MIN_TEMP_F}
                        aria-valuemax={CLIMATE_MAX_TEMP_F}
                        aria-valuenow={displayTargetF}
                    >
                        {/* Subtle inner machined bezel ring */}
                        <circle
                            cx={cx}
                            cy={cy}
                            r={84}
                            fill="var(--bg-canvas)"
                            fillOpacity={0.35}
                            stroke="var(--border-subtle)"
                            strokeOpacity={0.6}
                            strokeWidth={1}
                        />

                        {/* 39 Precision Radial Ticks (50° to 88° in 1° steps) */}
                        {TICK_TEMPS.map((temp) => {
                            const angle = tempToAngleDeg(temp);
                            const isMajor = temp % 5 === 0;
                            const isSelectedTick =
                                !isOff &&
                                (activeMode === "auto"
                                    ? temp === displayHeatF || temp === displayCoolF
                                    : temp === displayTargetF);

                            let active = false;
                            let strokeColor = "var(--border-strong)";
                            let tickOpacity = isMajor ? 0.55 : 0.28;

                            if (!isOff) {
                                if (activeMode === "auto") {
                                    if (temp <= displayHeatF) {
                                        active = true;
                                        strokeColor = heatColor;
                                        tickOpacity = isMajor ? 0.95 : 0.78;
                                    } else if (temp >= displayCoolF) {
                                        active = true;
                                        strokeColor = coolColor;
                                        tickOpacity = isMajor ? 0.95 : 0.78;
                                    }
                                } else if (activeMode === "cool") {
                                    if (temp >= displayTargetF) {
                                        active = true;
                                        strokeColor = coolColor;
                                        tickOpacity = isMajor ? 0.95 : 0.78;
                                    }
                                } else if (temp <= displayTargetF) {
                                    active = true;
                                    strokeColor = activeTone;
                                    tickOpacity = isMajor ? 0.95 : 0.78;
                                }
                            }

                            const innerR = isSelectedTick
                                ? tickOuterR - 17
                                : isMajor
                                  ? tickOuterR - 13
                                  : tickOuterR - 8;
                            const p1 = polarToCartesian(cx, cy, innerR, angle);
                            const p2 = polarToCartesian(cx, cy, tickOuterR, angle);

                            return (
                                <line
                                    key={temp}
                                    x1={p1.x}
                                    y1={p1.y}
                                    x2={p2.x}
                                    y2={p2.y}
                                    stroke={strokeColor}
                                    strokeWidth={isSelectedTick ? 3 : isMajor ? 2.1 : 1.35}
                                    strokeLinecap="round"
                                    opacity={active || isSelectedTick ? tickOpacity : tickOpacity}
                                />
                            );
                        })}

                        {/* Current ambient temperature marker dot on inner bezel */}
                        {currentAngle !== null &&
                            !isOff &&
                            (() => {
                                const pOuter = polarToCartesian(cx, cy, 90, currentAngle);
                                const pInner = polarToCartesian(cx, cy, 80, currentAngle);
                                return (
                                    <line
                                        x1={pInner.x}
                                        y1={pInner.y}
                                        x2={pOuter.x}
                                        y2={pOuter.y}
                                        stroke="var(--text-primary)"
                                        strokeWidth={2.5}
                                        strokeLinecap="round"
                                        opacity={0.9}
                                    />
                                );
                            })()}

                        {/* Precision Draggable Thumb */}
                        {!isOff && activeMode !== "auto" && (
                            <g>
                                <circle
                                    cx={knobPos.x}
                                    cy={knobPos.y}
                                    r={12}
                                    fill={activeTone}
                                    opacity={dragTarget !== null ? 0.28 : 0.16}
                                />
                                <circle
                                    cx={knobPos.x}
                                    cy={knobPos.y}
                                    r={7.5}
                                    fill="var(--bg-surface-solid)"
                                    stroke={activeTone}
                                    strokeWidth={3}
                                />
                            </g>
                        )}

                        {/* Subtle min/max scale endpoint labels */}
                        <text
                            x={minLabelPos.x - 10}
                            y={minLabelPos.y + 18}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="var(--font-mono)"
                            opacity={0.7}
                        >
                            {CLIMATE_MIN_TEMP_F}°
                        </text>
                        <text
                            x={maxLabelPos.x + 10}
                            y={maxLabelPos.y + 18}
                            textAnchor="middle"
                            fill="var(--text-muted)"
                            fontSize="9.5"
                            fontWeight="600"
                            fontFamily="var(--font-mono)"
                            opacity={0.7}
                        >
                            {CLIMATE_MAX_TEMP_F}°
                        </text>
                    </svg>

                    {/* Crisp Real-HTML Centerpiece Readout */}
                    <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-3">
                        <span
                            className="inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{
                                color: isHeating || isCooling ? activeTone : "var(--text-muted)",
                                backgroundColor:
                                    isHeating || isCooling
                                        ? "color-mix(in srgb, var(--bg-canvas) 75%, transparent)"
                                        : "transparent",
                            }}
                        >
                            {statusBadgeText}
                        </span>
                        <div className="mt-1 font-sans text-[44px] leading-none font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
                            {curF !== null ? curF.toFixed(1) : "--"}
                            <span className="align-top text-[22px] font-medium text-[var(--text-muted)]">
                                °
                            </span>
                        </div>
                        <div className="mt-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                            {isOff
                                ? "Tap mode below"
                                : activeMode === "auto"
                                  ? `Band ${displayHeatF}°–${displayCoolF}°`
                                  : dragTarget !== null
                                    ? `Release for ${displayTargetF}°`
                                    : "Room temp"}
                        </div>
                    </div>

                    {/* Integrated Bottom Target Stepper Pill (inside the 270° arc opening) */}
                    {activeMode !== "auto" && (
                        <div className="pointer-events-auto absolute inset-x-0 bottom-0 flex justify-center">
                            <div className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-1 shadow-[var(--shadow-sm)] backdrop-blur-md">
                                <button
                                    type="button"
                                    aria-label={`Decrease ${thermostat.name} temperature`}
                                    onClick={() => stepTarget(-1)}
                                    disabled={isPending || isOff || reorderMode}
                                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-90 disabled:opacity-35"
                                >
                                    <Minus className="h-4 w-4" />
                                </button>
                                <div className="min-w-[82px] px-1 text-center">
                                    <div className="text-[9.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        {dragTarget !== null ? "Setting" : "Target"}
                                    </div>
                                    <div
                                        className="font-mono text-[15px] leading-tight font-bold tabular-nums"
                                        style={{ color: isOff ? "var(--text-muted)" : activeTone }}
                                    >
                                        {isOff ? "OFF" : `${displayTargetF}°F`}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    aria-label={`Increase ${thermostat.name} temperature`}
                                    onClick={() => stepTarget(1)}
                                    disabled={isPending || isOff || reorderMode}
                                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-90 disabled:opacity-35"
                                >
                                    <Plus className="h-4 w-4" />
                                </button>
                            </div>
                        </div>
                    )}
                </div>
            </div>

            {/* Native Ecobee Resume Schedule / Comfort Strip (shown when HAP exposes vendor chars) */}
            {(supportsResumeSchedule || holdActive || supportsNativeComfort) && !reorderMode && (
                <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-3 py-2 text-xs">
                    {supportsNativeComfort ? (
                        <div className="flex items-center gap-1">
                            {(["home", "sleep", "away"] as const).map((cm) => {
                                const selected = ecobeeMode?.toLowerCase() === cm;
                                return (
                                    <button
                                        key={cm}
                                        type="button"
                                        disabled={isPending}
                                        onClick={() =>
                                            onCommand("climate.set_comfort_mode", {
                                                comfort_mode: cm,
                                            })
                                        }
                                        className={`cursor-pointer rounded-lg px-2.5 py-1 text-[11.5px] font-semibold capitalize transition ${
                                            selected
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {cm}
                                    </button>
                                );
                            })}
                        </div>
                    ) : (
                        <span className="text-[11.5px] text-[var(--text-muted)]">
                            {holdActive ? "Temporary hold active" : "Ecobee schedule"}
                        </span>
                    )}
                    {supportsResumeSchedule && (
                        <button
                            type="button"
                            disabled={isPending}
                            onClick={() => onCommand("climate.resume_schedule", {})}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            <RotateCcw className="h-3 w-3" />
                            Resume Schedule
                        </button>
                    )}
                </div>
            )}

            {/* Auto Mode Inline Dual-Setpoint Strip */}
            {activeMode === "auto" && (
                <div className="mb-3.5 grid grid-cols-2 gap-2.5">
                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <button
                            type="button"
                            onClick={() => stepHeatBand(-1)}
                            disabled={isPending || reorderMode}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] active:scale-90"
                        >
                            <Minus className="h-3.5 w-3.5" />
                        </button>
                        <div className="text-center">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                Heat
                            </div>
                            <div className="font-mono text-sm font-bold text-[var(--text-primary)]">
                                {displayHeatF}°
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => stepHeatBand(1)}
                            disabled={isPending || reorderMode}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] active:scale-90"
                        >
                            <Plus className="h-3.5 w-3.5" />
                        </button>
                    </div>
                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-3 py-2">
                        <button
                            type="button"
                            onClick={() => stepCoolBand(-1)}
                            disabled={isPending || reorderMode}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] active:scale-90"
                        >
                            <Minus className="h-3.5 w-3.5" />
                        </button>
                        <div className="text-center">
                            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                                Cool
                            </div>
                            <div className="font-mono text-sm font-bold text-[var(--text-primary)]">
                                {displayCoolF}°
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={() => stepCoolBand(1)}
                            disabled={isPending || reorderMode}
                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-primary)] active:scale-90"
                        >
                            <Plus className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            )}

            {/* Sleek Recessed Bottom Mode Dock */}
            <div className="grid grid-cols-4 gap-1 rounded-2xl bg-[var(--bg-canvas)]/75 p-1">
                {(
                    [
                        { id: "off", label: "Off", Icon: Power },
                        { id: "heat", label: "Heat", Icon: Flame },
                        { id: "cool", label: "Cool", Icon: Snowflake },
                        { id: "auto", label: "Auto", Icon: Sparkles },
                    ] as const
                ).map(({ id, label, Icon }) => {
                    const selected = activeMode === id;
                    return (
                        <button
                            key={id}
                            type="button"
                            disabled={reorderMode}
                            onClick={() => selectMode(id)}
                            className={`flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl text-xs font-semibold transition ${
                                selected
                                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm ring-1 ring-[var(--border-strong)]"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Icon
                                className="h-3.5 w-3.5"
                                style={{
                                    color: selected
                                        ? id === "heat"
                                            ? "var(--accent)"
                                            : id === "cool"
                                              ? "var(--status-info)"
                                              : id === "auto"
                                                ? "var(--status-warn)"
                                                : "var(--text-primary)"
                                        : undefined,
                                }}
                            />
                            {label}
                        </button>
                    );
                })}
            </div>
        </section>
    );
}

function SortableRoomSensorCard({
    sensor,
    index,
    totalCount,
    avgIndoorF,
    reorderMode,
    onMoveOrder,
}: {
    sensor: Resource;
    index: number;
    totalCount: number;
    avgIndoorF: number | null;
    reorderMode: boolean;
    onMoveOrder: (delta: -1 | 1) => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: sensor.id,
        index,
        group: "room_sensors",
        type: "room_sensor",
        transition: CLIMATE_SORTABLE_TRANSITION,
    });

    const st = asState(sensor);
    const tf = asNum(st.current_temp_f);
    const occ = asBool(st.occupied);
    const delta = tf !== null && avgIndoorF !== null ? Math.round((tf - avgIndoorF) * 10) / 10 : null;

    const inner = (
        <div className="flex w-full items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-2.5">
                {reorderMode && (
                    <button
                        ref={handleRef}
                        type="button"
                        aria-label={`Drag to reorder ${sensor.name}`}
                        className="flex h-8 w-8 shrink-0 cursor-grab items-center justify-center rounded-xl border border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)] active:cursor-grabbing"
                        style={{ touchAction: "none" }}
                    >
                        <GripVertical className="h-4 w-4" />
                    </button>
                )}
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <span
                            className={`h-2 w-2 shrink-0 rounded-full ${
                                occ
                                    ? "bg-[var(--status-ok)] shadow-[0_0_8px_color-mix(in_srgb,var(--status-ok)_65%,transparent)]"
                                    : "bg-[var(--border-strong)]"
                            }`}
                        />
                        <span className="truncate text-sm font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                            {sensor.name}
                        </span>
                    </div>
                    <div className="mt-0.5 pl-4 text-[11px] text-[var(--text-muted)]">
                        {occ ? "Occupied" : "Clear"}
                        {delta !== null && Math.abs(delta) >= 0.3
                            ? ` · ${delta > 0 ? `+${delta}°` : `${delta}°`}`
                            : ""}
                    </div>
                </div>
            </div>

            {reorderMode ? (
                <div className="flex shrink-0 items-center gap-1">
                    <button
                        type="button"
                        disabled={index === 0}
                        onClick={() => onMoveOrder(-1)}
                        aria-label={`Move ${sensor.name} up`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ArrowUp className="h-3.5 w-3.5" />
                    </button>
                    <button
                        type="button"
                        disabled={index === totalCount - 1}
                        onClick={() => onMoveOrder(1)}
                        aria-label={`Move ${sensor.name} down`}
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)] disabled:opacity-30"
                    >
                        <ArrowDown className="h-3.5 w-3.5" />
                    </button>
                </div>
            ) : (
                <div className="shrink-0 font-mono text-2xl font-medium tracking-tight tabular-nums text-[var(--text-primary)]">
                    {tf !== null ? `${tf.toFixed(1)}°` : "—"}
                </div>
            )}
        </div>
    );

    if (reorderMode) {
        return (
            <div
                ref={ref}
                className={`sentinel-surface-card flex items-center rounded-2xl px-4 py-3.5 ring-1 ring-[var(--accent)]/40 transition ${
                    isDragging ? "opacity-45 ring-2 ring-[var(--accent)]" : ""
                }`}
            >
                {inner}
            </div>
        );
    }

    return (
        <Link
            ref={ref}
            to="/resources/$resourceId"
            params={{ resourceId: sensor.id }}
            className="group sentinel-surface-card flex items-center rounded-2xl px-4 py-3.5 transition hover:border-[var(--border-strong)]"
        >
            {inner}
        </Link>
    );
}

export function ClimatePage() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: events = [] } = useQuery({
        queryKey: ["events", "climate"],
        queryFn: () => api.listEvents({ limit: 150 }),
        staleTime: 15_000,
    });
    const { data: weather, location: weatherLoc } = useLocalWeather();
    const weatherCond = describeWmoCode(weather?.current.weatherCode ?? 0);

    const [tab, setTab] = useState<"controls" | "comfort" | "schedules">("controls");
    const [reorderMode, setReorderMode] = useState(false);
    const [activePreset, setActivePreset] = useState<string | null>(null);
    const [scheduleSeed, setScheduleSeed] = useState<{ comfortId: string; nonce: number } | null>(null);
    const [activityFilter, setActivityFilter] = useState<"all" | "person" | "other">("all");
    const [activityThermostatId, setActivityThermostatId] = useState<string>("all");

    // Comfort setting editor state
    const [editingComfort, setEditingComfort] = useState<ComfortSetting | null>(null);
    const [draftName, setDraftName] = useState("");
    const [draftIcon, setDraftIcon] = useState<ComfortIconKey>("home");
    const [draftHeatF, setDraftHeatF] = useState(70);
    const [draftCoolF, setDraftCoolF] = useState(74);
    const [draftMode, setDraftMode] = useState<ComfortModeOption>("keep");
    const [draftOverrides, setDraftOverrides] = useState<Record<string, ThermostatComfortOverride>>({});

    const comfortPrefQuery = useQuery({
        queryKey: ["preference", COMFORT_PREF_KEY],
        queryFn: () => api.getPreference(COMFORT_PREF_KEY),
        staleTime: 60_000,
    });
    const comfortSettings = useMemo(
        () => parseComfortSettings(comfortPrefQuery.data),
        [comfortPrefQuery.data],
    );

    const saveComfortMut = useMutation({
        mutationFn: (items: ComfortSetting[]) =>
            api.putPreference(COMFORT_PREF_KEY, { schema_version: 1, items }),
        onSuccess: (_res, items) => {
            qc.setQueryData(["preference", COMFORT_PREF_KEY], { schema_version: 1, items });
            setEditingComfort(null);
            toast.ok("Saved Ecobee comfort settings");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save comfort settings");
        },
    });

    const rawThermostats = useMemo(
        () => resources.filter((r) => (r.kind as string) === "thermostat"),
        [resources],
    );
    const rawRoomSensors = useMemo(
        () =>
            resources.filter(
                (r) =>
                    (r.kind as string) === "sensor" &&
                    (asNum(asState(r).current_temp_f) !== null || asBool(asState(r).occupied) !== null),
            ),
        [resources],
    );

    const { ordered: thermostats, saveOrder: saveThermostatOrder } = useResourceOrder(
        "climate_thermostat_order",
        rawThermostats,
    );
    const { ordered: roomSensors, saveOrder: saveSensorOrder } = useResourceOrder(
        "climate_sensor_order",
        rawRoomSensors,
    );

    const resourcesById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);

    const activityFeed = useMemo(() => {
        const all = buildClimateActivityFeed(events, resourcesById);
        return all.filter((item) => {
            if (activityFilter === "person" && item.sourceKind !== "person") return false;
            if (activityFilter === "other" && item.sourceKind === "person") return false;
            if (activityThermostatId !== "all" && item.resourceId !== activityThermostatId) {
                return false;
            }
            return true;
        });
    }, [events, resourcesById, activityFilter, activityThermostatId]);

    const openEditComfort = (setting: ComfortSetting) => {
        setEditingComfort(setting);
        setDraftName(setting.name);
        setDraftIcon(setting.icon);
        setDraftHeatF(setting.heatF);
        setDraftCoolF(setting.coolF);
        setDraftMode(setting.mode);
        setDraftOverrides(setting.overrides ? { ...setting.overrides } : {});
    };

    const openNewComfort = () => {
        const fresh: ComfortSetting = {
            id: `custom-${Date.now()}`,
            name: "",
            icon: "sparkles",
            heatF: 69,
            coolF: 75,
            mode: "keep",
            builtin: false,
        };
        openEditComfort(fresh);
    };

    const toggleThermostatOverride = (thermostatId: string) => {
        setDraftOverrides((prev) => {
            if (prev[thermostatId]) {
                const next = { ...prev };
                delete next[thermostatId];
                return next;
            }
            return {
                ...prev,
                [thermostatId]: {
                    heatF: draftHeatF,
                    coolF: draftCoolF,
                    mode: draftMode,
                },
            };
        });
    };

    const updateThermostatOverride = (thermostatId: string, patch: Partial<ThermostatComfortOverride>) => {
        setDraftOverrides((prev) => {
            const cur = prev[thermostatId] ?? {
                heatF: draftHeatF,
                coolF: draftCoolF,
                mode: draftMode,
            };
            let nextHeat = patch.heatF ?? cur.heatF;
            let nextCool = patch.coolF ?? cur.coolF;
            nextHeat = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F - 2, nextHeat));
            nextCool = Math.max(CLIMATE_MIN_TEMP_F + 2, Math.min(CLIMATE_MAX_TEMP_F, nextCool));
            if (patch.heatF !== undefined && nextCool < nextHeat + 2) nextCool = nextHeat + 2;
            if (patch.coolF !== undefined && nextHeat > nextCool - 2) nextHeat = nextCool - 2;
            return {
                ...prev,
                [thermostatId]: {
                    heatF: nextHeat,
                    coolF: nextCool,
                    mode: patch.mode ?? cur.mode,
                },
            };
        });
    };

    const handleSaveComfortDraft = () => {
        if (!editingComfort) return;
        const cleanName = draftName.trim();
        if (!cleanName) {
            toast.err("Enter a name for this comfort setting");
            return;
        }
        const safeHeat = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F - 2, draftHeatF));
        const safeCool = Math.max(safeHeat + 2, Math.min(CLIMATE_MAX_TEMP_F, draftCoolF));
        const cleanOverrides = Object.keys(draftOverrides).length > 0 ? draftOverrides : undefined;
        const updated: ComfortSetting = {
            ...editingComfort,
            name: cleanName,
            icon: draftIcon,
            heatF: safeHeat,
            coolF: safeCool,
            mode: draftMode,
            overrides: cleanOverrides,
        };
        const exists = comfortSettings.some((c) => c.id === updated.id);
        const nextList = exists
            ? comfortSettings.map((c) => (c.id === updated.id ? updated : c))
            : [...comfortSettings, updated];
        saveComfortMut.mutate(nextList);
    };

    const handleDeleteComfort = (setting: ComfortSetting) => {
        if (setting.builtin) return;
        if (!window.confirm(`Delete comfort setting "${setting.name}"?`)) return;
        saveComfortMut.mutate(comfortSettings.filter((c) => c.id !== setting.id));
    };

    const climateScheduleCount = automations.filter(
        (a) =>
            a.triggers.some((t) => t.type === "schedule") &&
            a.actions.some((act) => act.type === "invoke_command" && act.command_name.startsWith("climate.")),
    ).length;

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
    });

    const applyComfortSetting = async (setting: ComfortSetting) => {
        setActivePreset(setting.id);
        await Promise.allSettled(
            thermostats.map(async (t) => {
                const payload = buildComfortCommandForThermostat(setting, t);
                await api.executeCommand(payload);
            }),
        );
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["events"] });
        toast.ok(`${setting.name} comfort setting applied`);
        window.setTimeout(() => setActivePreset(null), 1600);
    };

    const allTemps = [...thermostats, ...roomSensors]
        .map((r) => asNum(asState(r).current_temp_f))
        .filter((v): v is number => v !== null);
    const avgIndoorF = allTemps.length > 0 ? allTemps.reduce((a, b) => a + b, 0) / allTemps.length : null;

    const allHums = thermostats
        .map((r) => asNum(asState(r).humidity_pct))
        .filter((v): v is number => v !== null);
    const avgHumidity =
        allHums.length > 0 ? Math.round(allHums.reduce((a, b) => a + b, 0) / allHums.length) : null;

    const canReorder = thermostats.length > 1 || roomSensors.length > 1;

    return (
        <div className="w-full space-y-5">
            {/* Page Title + Ambient Telemetry */}
            <div className="flex flex-wrap items-baseline justify-between gap-3">
                <h1 className="hidden text-2xl font-bold tracking-tight text-[var(--text-primary)] md:block sm:text-[28px]">
                    Climate
                </h1>
                <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-[var(--text-muted)]">
                    {avgIndoorF !== null && (
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                            <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                {avgIndoorF.toFixed(1)}°F
                            </span>
                            indoor avg
                        </span>
                    )}
                    {avgHumidity !== null && (
                        <span className="inline-flex items-center gap-1 font-mono">
                            <Droplets className="h-3.5 w-3.5 text-[var(--status-info)]" />
                            {avgHumidity}% RH
                        </span>
                    )}
                    {weather && (
                        <span className="inline-flex items-center gap-1">
                            <CloudSun className="h-3.5 w-3.5 text-[var(--accent)]" />
                            {weather.current.temperature}°{weatherLoc.unit} {weatherCond.label}
                        </span>
                    )}
                </div>
            </div>

            {/* Full-Width Top Control Bar */}
            <div className="sentinel-surface-card flex w-full flex-col gap-2.5 rounded-2xl p-2 sm:p-2.5 lg:flex-row lg:items-center lg:justify-between">
                {/* Primary Section Tabs — stretch evenly on mobile/tablet, crisp segment on desktop */}
                <div className="grid w-full grid-cols-3 gap-1 rounded-xl bg-[var(--bg-canvas)]/70 p-1 lg:w-auto lg:min-w-[340px]">
                    <button
                        type="button"
                        onClick={() => {
                            setTab("controls");
                        }}
                        className={`inline-flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                            tab === "controls"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Thermometer className="h-3.5 w-3.5 shrink-0" />
                        <span>Climate</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setTab("comfort");
                            setReorderMode(false);
                        }}
                        className={`inline-flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                            tab === "comfort"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">Comfort</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => {
                            setTab("schedules");
                            setReorderMode(false);
                        }}
                        className={`inline-flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                            tab === "schedules"
                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Clock className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">
                            Timers{climateScheduleCount > 0 ? ` (${climateScheduleCount})` : ""}
                        </span>
                    </button>
                </div>

                {/* Quick Comfort Settings + Reorder Toggle (full-width responsive) */}
                {thermostats.length > 0 && tab === "controls" && (
                    <div className="flex w-full flex-wrap items-center gap-2 lg:flex-1 lg:justify-end">
                        <div className="grid flex-1 grid-cols-3 gap-1 rounded-xl bg-[var(--bg-canvas)]/70 p-1 sm:flex sm:flex-initial sm:flex-wrap">
                            {comfortSettings.slice(0, 4).map((p) => {
                                const Icon = getComfortIcon(p.icon);
                                const firstThermostat = thermostats[0];
                                const primaryMode = (
                                    (firstThermostat ? asStr(asState(firstThermostat).mode) : null) ?? "heat"
                                ).toLowerCase();
                                const hasOverrides = p.overrides && Object.keys(p.overrides).length > 0;
                                const badgeTemp = hasOverrides
                                    ? ""
                                    : p.mode === "cool" || (p.mode === "keep" && primaryMode === "cool")
                                      ? ` ${p.coolF}°`
                                      : p.mode === "auto" || (p.mode === "keep" && primaryMode === "auto")
                                        ? ` ${p.heatF}–${p.coolF}°`
                                        : ` ${p.heatF}°`;
                                return (
                                    <button
                                        key={p.id}
                                        type="button"
                                        onClick={() => void applyComfortSetting(p)}
                                        className={`inline-flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition active:scale-95 ${
                                            activePreset === p.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon className="h-3.5 w-3.5 shrink-0" />
                                        <span className="truncate">
                                            {p.name}
                                            {badgeTemp}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {canReorder && (
                            <button
                                type="button"
                                onClick={() => setReorderMode((v) => !v)}
                                className={`inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                                    reorderMode
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {reorderMode ? (
                                    <>
                                        <Check className="h-3.5 w-3.5" />
                                        Done
                                    </>
                                ) : (
                                    <>
                                        <ArrowUpDown className="h-3.5 w-3.5" />
                                        Reorder
                                    </>
                                )}
                            </button>
                        )}
                    </div>
                )}

                {tab === "comfort" && (
                    <div className="flex w-full justify-end lg:w-auto">
                        <Button
                            variant="primary"
                            size="sm"
                            className="w-full lg:w-auto"
                            onClick={openNewComfort}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            New Comfort Setting
                        </Button>
                    </div>
                )}
            </div>

            {thermostats.length === 0 ? (
                <EmptyState
                    title="No thermostats paired yet"
                    description="Pair your Ecobee locally via its 8-digit HomeKit code in Integrations."
                    action={
                        <Link to="/integrations">
                            <Button variant="primary">Pair Ecobee Thermostat →</Button>
                        </Link>
                    }
                />
            ) : tab === "schedules" ? (
                <DeviceSchedulePanel
                    key={scheduleSeed ? `${scheduleSeed.comfortId}-${scheduleSeed.nonce}` : "default"}
                    domain="climate"
                    targets={thermostats}
                    initialComfortId={scheduleSeed?.comfortId}
                    defaultOpen={Boolean(scheduleSeed)}
                />
            ) : tab === "comfort" ? (
                <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {comfortSettings.map((setting) => {
                            const Icon = getComfortIcon(setting.icon);
                            const isApplying = activePreset === setting.id;
                            const hasOverrides =
                                setting.overrides && Object.keys(setting.overrides).length > 0;
                            return (
                                <div
                                    key={setting.id}
                                    className="sentinel-surface-card flex flex-col justify-between gap-4 rounded-2xl p-4"
                                >
                                    <div className="space-y-3">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2.5">
                                                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                                    <Icon className="h-5 w-5" />
                                                </span>
                                                <div>
                                                    <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                                        {setting.name}
                                                    </div>
                                                    <div className="text-[11.5px] text-[var(--text-muted)]">
                                                        Mode:{" "}
                                                        {setting.mode === "keep"
                                                            ? "Keep current"
                                                            : formatModeLabel(setting.mode)}
                                                    </div>
                                                </div>
                                            </div>
                                            {setting.builtin && <Badge tone="neutral">Default</Badge>}
                                        </div>

                                        <div className="grid grid-cols-2 gap-2">
                                            <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/50 px-3 py-2">
                                                <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                                    <Flame className="h-3 w-3" />
                                                    Heat to
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                                    {setting.heatF}°F
                                                </div>
                                            </div>
                                            <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/50 px-3 py-2">
                                                <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                                                    <Snowflake className="h-3 w-3" />
                                                    Cool to
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                                    {setting.coolF}°F
                                                </div>
                                            </div>
                                        </div>

                                        {/* Per-zone custom target badges */}
                                        {hasOverrides && thermostats.length > 0 && (
                                            <div className="space-y-1 rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/50 px-3 py-2 text-[11.5px]">
                                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Per-Zone Targets
                                                </div>
                                                {thermostats.map((t) => {
                                                    const r = resolveThermostatComfortTarget(setting, t.id);
                                                    return (
                                                        <div
                                                            key={t.id}
                                                            className="flex items-center justify-between gap-2"
                                                        >
                                                            <span className="truncate text-[var(--text-secondary)]">
                                                                {t.name}
                                                            </span>
                                                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                                {r.heatF}° / {r.coolF}°
                                                                {r.isCustom ? " ★" : ""}
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)]/60 pt-3">
                                        <Button
                                            variant="primary"
                                            size="sm"
                                            className="flex-1"
                                            onClick={() => void applyComfortSetting(setting)}
                                        >
                                            {isApplying ? (
                                                <Check className="h-3.5 w-3.5" />
                                            ) : (
                                                <Icon className="h-3.5 w-3.5" />
                                            )}
                                            {isApplying ? "Applied!" : "Apply"}
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            title="Schedule this comfort setting"
                                            onClick={() => {
                                                setScheduleSeed({
                                                    comfortId: setting.id,
                                                    nonce: Date.now(),
                                                });
                                                setTab("schedules");
                                            }}
                                        >
                                            <CalendarClock className="h-3.5 w-3.5" />
                                            Schedule
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            aria-label={`Edit ${setting.name}`}
                                            onClick={() => openEditComfort(setting)}
                                        >
                                            <Edit3 className="h-3.5 w-3.5" />
                                        </Button>
                                        {!setting.builtin && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={`Delete ${setting.name}`}
                                                onClick={() => handleDeleteComfort(setting)}
                                                className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <>
                    {/* Reorder helper banner */}
                    {reorderMode && (
                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-4 py-2.5 text-xs text-[var(--accent)]">
                            <span className="font-medium">
                                Drag the grip handles or tap arrows to reorder your thermostats and room
                                sensors. Saved per account.
                            </span>
                            <button
                                type="button"
                                onClick={() => setReorderMode(false)}
                                className="shrink-0 cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 font-semibold text-[var(--accent-fg)]"
                            >
                                Done
                            </button>
                        </div>
                    )}

                    {/* Thermostats Grid (Sortable) */}
                    <DragDropProvider
                        sensors={CLIMATE_DND_SENSORS}
                        onDragEnd={(event) => {
                            if (event.canceled || !isSortableOperation(event.operation)) return;
                            const currentIds = thermostats.map((t) => t.id);
                            const nextIds = move(currentIds, event);
                            const changed =
                                nextIds.length === currentIds.length &&
                                nextIds.some((id, idx) => id !== currentIds[idx]);
                            if (changed) {
                                saveThermostatOrder(nextIds);
                                toast.ok("Thermostat order saved");
                            }
                        }}
                    >
                        <div className="grid gap-5 md:grid-cols-2">
                            {thermostats.map((t, idx) => (
                                <EcobeeConsoleCard
                                    key={t.id}
                                    thermostat={t}
                                    index={idx}
                                    totalCount={thermostats.length}
                                    reorderMode={reorderMode}
                                    onMoveOrder={(delta) => {
                                        const nextIds = moveIdByOffset(
                                            thermostats.map((x) => x.id),
                                            idx,
                                            delta,
                                        );
                                        saveThermostatOrder(nextIds);
                                    }}
                                    isPending={cmdMut.isPending}
                                    onCommand={(command_name, input) =>
                                        cmdMut.mutate({ command_name, resource_id: t.id, input })
                                    }
                                />
                            ))}
                        </div>
                        <DragOverlay dropAnimation={CLIMATE_DROP_ANIMATION}>
                            {(source) => {
                                const dragged = thermostats.find((t) => t.id === String(source.id));
                                if (!dragged) return null;
                                return (
                                    <div className="sentinel-surface-card pointer-events-none flex items-center gap-2.5 rounded-2xl px-4 py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                        <GripVertical className="h-4 w-4 text-[var(--accent)]" />
                                        {dragged.name}
                                    </div>
                                );
                            }}
                        </DragOverlay>
                    </DragDropProvider>

                    {/* Room SmartSensors Grid (Sortable) */}
                    {roomSensors.length > 0 && (
                        <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-0.5">
                                <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                                    Room Sensors
                                </h2>
                                {reorderMode && (
                                    <span className="text-[11.5px] text-[var(--accent)]">
                                        Drag or tap arrows to reorder rooms
                                    </span>
                                )}
                            </div>
                            <DragDropProvider
                                sensors={CLIMATE_DND_SENSORS}
                                onDragEnd={(event) => {
                                    if (event.canceled || !isSortableOperation(event.operation)) {
                                        return;
                                    }
                                    const currentIds = roomSensors.map((s) => s.id);
                                    const nextIds = move(currentIds, event);
                                    const changed =
                                        nextIds.length === currentIds.length &&
                                        nextIds.some((id, idx) => id !== currentIds[idx]);
                                    if (changed) {
                                        saveSensorOrder(nextIds);
                                        toast.ok("Room order saved");
                                    }
                                }}
                            >
                                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                    {roomSensors.map((s, idx) => (
                                        <SortableRoomSensorCard
                                            key={s.id}
                                            sensor={s}
                                            index={idx}
                                            totalCount={roomSensors.length}
                                            avgIndoorF={avgIndoorF}
                                            reorderMode={reorderMode}
                                            onMoveOrder={(delta) => {
                                                const nextIds = moveIdByOffset(
                                                    roomSensors.map((x) => x.id),
                                                    idx,
                                                    delta,
                                                );
                                                saveSensorOrder(nextIds);
                                            }}
                                        />
                                    ))}
                                </div>
                                <DragOverlay dropAnimation={CLIMATE_DROP_ANIMATION}>
                                    {(source) => {
                                        const dragged = roomSensors.find((s) => s.id === String(source.id));
                                        if (!dragged) return null;
                                        return (
                                            <div className="sentinel-surface-card pointer-events-none flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                                <GripVertical className="h-4 w-4 text-[var(--accent)]" />
                                                {dragged.name}
                                            </div>
                                        );
                                    }}
                                </DragOverlay>
                            </DragDropProvider>
                        </div>
                    )}

                    {/* Climate Activity Feed ("Who changed the temps") */}
                    <section className="space-y-2.5 pt-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 px-0.5">
                                <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                                    Climate Activity
                                </h2>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                                <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                                    {(
                                        [
                                            { id: "all", label: "All" },
                                            { id: "person", label: "People" },
                                            { id: "other", label: "Schedules & Wall" },
                                        ] as const
                                    ).map((opt) => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setActivityFilter(opt.id)}
                                            className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                                activityFilter === opt.id
                                                    ? "sentinel-nav-pill-active"
                                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                                {thermostats.length > 1 && (
                                    <select
                                        value={activityThermostatId}
                                        onChange={(e) => setActivityThermostatId(e.target.value)}
                                        aria-label="Filter activity by thermostat"
                                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]"
                                    >
                                        <option value="all">All Zones</option>
                                        {thermostats.map((t) => (
                                            <option key={t.id} value={t.id}>
                                                {t.name}
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </div>
                        </div>

                        {activityFeed.length === 0 ? (
                            <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                                No temperature or mode changes logged yet. Any adjustment made by household
                                members, schedules, or on the Ecobee wall unit appears here.
                            </div>
                        ) : (
                            <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                                {activityFeed.slice(0, 25).map((item) => {
                                    const initial = item.actor.slice(0, 1).toUpperCase();
                                    return (
                                        <div
                                            key={item.id}
                                            className="flex items-center justify-between gap-3 px-4 py-3 text-[13.5px] sm:py-2.5 sm:text-[13px]"
                                        >
                                            <div className="flex min-w-0 items-center gap-2.5">
                                                <span
                                                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                                        item.sourceKind === "person"
                                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    {item.sourceKind === "person" ? (
                                                        initial
                                                    ) : item.sourceKind === "schedule" ? (
                                                        <Clock className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <Thermometer className="h-3.5 w-3.5" />
                                                    )}
                                                </span>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                                            {item.title}
                                                        </span>
                                                        {item.deltaLabel && (
                                                            <span
                                                                className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-bold ${
                                                                    item.direction === "up"
                                                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                                                }`}
                                                            >
                                                                {item.direction === "up" ? (
                                                                    <TrendingUp className="h-2.5 w-2.5" />
                                                                ) : (
                                                                    <TrendingDown className="h-2.5 w-2.5" />
                                                                )}
                                                                {item.deltaLabel}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                        {item.detail}
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="shrink-0 text-right font-mono text-[11px] text-[var(--text-muted)]">
                                                <div>{formatRelativeShort(item.timestamp)}</div>
                                                <div className="text-[10px] opacity-75">
                                                    {new Date(item.timestamp).toLocaleTimeString([], {
                                                        hour: "numeric",
                                                        minute: "2-digit",
                                                    })}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                </>
            )}

            {/* Edit / Create Comfort Setting Modal */}
            <ModalDialog
                open={Boolean(editingComfort)}
                onOpenChange={(open) => {
                    if (!open) setEditingComfort(null);
                }}
                title={editingComfort?.name ? `Edit "${editingComfort.name}"` : "New Comfort Setting"}
                description="Set default Heat/Cool targets and optional per-thermostat overrides."
                size="md"
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setEditingComfort(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={saveComfortMut.isPending}
                            onClick={handleSaveComfortDraft}
                        >
                            {saveComfortMut.isPending ? "Saving…" : "Save Comfort Setting"}
                        </Button>
                    </>
                }
            >
                <div className="space-y-4">
                    <div>
                        <label
                            htmlFor="comfort-name"
                            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                        >
                            Preset Name
                        </label>
                        <input
                            id="comfort-name"
                            type="text"
                            maxLength={32}
                            value={draftName}
                            onChange={(e) => setDraftName(e.target.value)}
                            placeholder="e.g. Home, Sleep, Cozy Evening"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>

                    <div>
                        <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">Icon</div>
                        <div className="grid grid-cols-3 gap-1.5">
                            {COMFORT_ICONS.map(({ id, label, Icon }) => (
                                <button
                                    key={id}
                                    type="button"
                                    onClick={() => setDraftIcon(id)}
                                    className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-xs font-semibold transition ${
                                        draftIcon === id
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-3.5 w-3.5" />
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div className="rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3 text-center">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                Default Heat
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-1">
                                <button
                                    type="button"
                                    onClick={() => setDraftHeatF((v) => Math.max(CLIMATE_MIN_TEMP_F, v - 1))}
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                                >
                                    <Minus className="h-3.5 w-3.5" />
                                </button>
                                <span className="font-mono text-lg font-bold text-[var(--text-primary)]">
                                    {draftHeatF}°F
                                </span>
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDraftHeatF((v) => {
                                            const next = Math.min(CLIMATE_MAX_TEMP_F - 2, v + 1);
                                            if (draftCoolF < next + 2) setDraftCoolF(next + 2);
                                            return next;
                                        })
                                    }
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>

                        <div className="rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3 text-center">
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                                Default Cool
                            </div>
                            <div className="mt-2 flex items-center justify-between gap-1">
                                <button
                                    type="button"
                                    onClick={() =>
                                        setDraftCoolF((v) => {
                                            const next = Math.max(CLIMATE_MIN_TEMP_F + 2, v - 1);
                                            if (draftHeatF > next - 2) setDraftHeatF(next - 2);
                                            return next;
                                        })
                                    }
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                                >
                                    <Minus className="h-3.5 w-3.5" />
                                </button>
                                <span className="font-mono text-lg font-bold text-[var(--text-primary)]">
                                    {draftCoolF}°F
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setDraftCoolF((v) => Math.min(CLIMATE_MAX_TEMP_F, v + 1))}
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>
                    </div>

                    <div>
                        <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                            HVAC Mode When Applied
                        </div>
                        <div className="grid grid-cols-5 gap-1">
                            {(
                                [
                                    ["keep", "Keep"],
                                    ["heat", "Heat"],
                                    ["cool", "Cool"],
                                    ["auto", "Auto"],
                                    ["off", "Off"],
                                ] as const
                            ).map(([id, label]) => (
                                <button
                                    key={id}
                                    type="button"
                                    onClick={() => setDraftMode(id)}
                                    className={`min-h-[36px] cursor-pointer rounded-xl border text-xs font-semibold transition ${
                                        draftMode === id
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Per-Thermostat Target Overrides */}
                    {thermostats.length > 0 && (
                        <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                            <div>
                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                    Per-Thermostat Targets
                                </div>
                                <p className="text-[11px] text-[var(--text-muted)]">
                                    Optional: set different temperatures for individual zones (e.g. cooler
                                    downstairs for Sleep).
                                </p>
                            </div>
                            <div className="space-y-2">
                                {thermostats.map((t) => {
                                    const ov = draftOverrides[t.id];
                                    const isCustom = Boolean(ov);
                                    return (
                                        <div
                                            key={t.id}
                                            className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3"
                                        >
                                            <div className="flex items-center justify-between gap-2">
                                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                                    {t.name}
                                                </span>
                                                <button
                                                    type="button"
                                                    onClick={() => toggleThermostatOverride(t.id)}
                                                    className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                                                        isCustom
                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                            : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    {isCustom ? "Custom" : "Use Default"}
                                                </button>
                                            </div>
                                            {ov && (
                                                <div className="mt-2.5 grid grid-cols-2 gap-2">
                                                    <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)]/75 px-2.5 py-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateThermostatOverride(t.id, {
                                                                    heatF: ov.heatF - 1,
                                                                })
                                                            }
                                                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                        >
                                                            <Minus className="h-3 w-3" />
                                                        </button>
                                                        <div className="text-center">
                                                            <div className="text-[9.5px] font-semibold uppercase text-[var(--accent)]">
                                                                Heat
                                                            </div>
                                                            <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                                                {ov.heatF}°F
                                                            </div>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateThermostatOverride(t.id, {
                                                                    heatF: ov.heatF + 1,
                                                                })
                                                            }
                                                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                        >
                                                            <Plus className="h-3 w-3" />
                                                        </button>
                                                    </div>
                                                    <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)]/75 px-2.5 py-1.5">
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateThermostatOverride(t.id, {
                                                                    coolF: ov.coolF - 1,
                                                                })
                                                            }
                                                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                        >
                                                            <Minus className="h-3 w-3" />
                                                        </button>
                                                        <div className="text-center">
                                                            <div className="text-[9.5px] font-semibold uppercase text-[var(--status-info)]">
                                                                Cool
                                                            </div>
                                                            <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                                                {ov.coolF}°F
                                                            </div>
                                                        </div>
                                                        <button
                                                            type="button"
                                                            onClick={() =>
                                                                updateThermostatOverride(t.id, {
                                                                    coolF: ov.coolF + 1,
                                                                })
                                                            }
                                                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                        >
                                                            <Plus className="h-3 w-3" />
                                                        </button>
                                                    </div>
                                                </div>
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}
                </div>
            </ModalDialog>
        </div>
    );
}
