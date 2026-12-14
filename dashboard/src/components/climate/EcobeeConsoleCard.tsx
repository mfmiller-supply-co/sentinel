import { useSortable } from "@dnd-kit/react/sortable";
import { Link } from "@tanstack/react-router";
import {
    ArrowUpRight,
    ChevronLeft,
    ChevronRight,
    Droplets,
    Flame,
    GripVertical,
    Minus,
    Plus,
    Power,
    RotateCcw,
    Snowflake,
    Sparkles,
    Wind,
} from "lucide-react";
import type { Resource } from "../../api/client";
import { CLIMATE_MAX_TEMP_F, CLIMATE_MIN_TEMP_F } from "../../climate/comfortSettings";
import { useOptimisticValue } from "../../hooks/useOptimisticValue";
import { ClimateOrbDial } from "../ClimateOrbDial";
import { hasCap } from "../LightControls";
import {
    CLIMATE_SORTABLE_TRANSITION,
    asBool,
    asNum,
    asState,
    asStr,
    formatModeLabel,
} from "./climateHelpers";

export function EcobeeConsoleCard({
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
    const curF = asNum(st.temp_f) ?? asNum(st.current_temp_f);
    const serverTargetF = asNum(st.target_temp_f) ?? curF ?? 70;
    const serverHeatF = Math.round(asNum(st.heat_setpoint_f) ?? 68);
    const serverCoolF = Math.round(asNum(st.cool_setpoint_f) ?? 74);
    const humidity = asNum(st.humidity_pct);
    const airQuality = asStr(st.air_quality);
    const occupied = asBool(st.occupied);
    const mode = (asStr(st.mode) ?? "heat").toLowerCase();
    const hvacState = (asStr(st.hvac_state) ?? "idle").toLowerCase();
    const comfortMode = asStr(st.comfort_mode) ?? asStr(st.ecobee_mode);
    const holdActive = asBool(st.hold_active);
    const hasScheduleCap = hasCap(thermostat, "climate_schedule");
    const supportsNativeComfort =
        asBool(st.supports_native_comfort) === true || (hasScheduleCap && Boolean(comfortMode));
    const supportsResumeSchedule = asBool(st.supports_resume_schedule) === true || hasScheduleCap;

    const serverTargetRounded = Math.round(serverTargetF);
    const [displayTargetF, setOptTarget] = useOptimisticValue<number>(serverTargetRounded, 3000);
    const [displayHeatF, setOptHeat] = useOptimisticValue<number>(serverHeatF, 3000);
    const [displayCoolF, setOptCool] = useOptimisticValue<number>(serverCoolF, 3000);
    const [activeMode, setOptMode] = useOptimisticValue<string>(mode, 3000);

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

    const commitTarget = (finalTemp: number) => {
        setOptTarget(finalTemp);
        onCommand("climate.set_target_temperature", { target_temp_f: finalTemp });
    };

    const stepTarget = (delta: number) => {
        const next = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F, displayTargetF + delta));
        commitTarget(next);
    };

    const stepHeatBand = (delta: number) => {
        const next = Math.max(CLIMATE_MIN_TEMP_F, Math.min(displayCoolF - 2, displayHeatF + delta));
        setOptHeat(next);
        onCommand("climate.set_target_temperature", { heat_setpoint_f: next });
    };

    const stepCoolBand = (delta: number) => {
        const next = Math.max(displayHeatF + 2, Math.min(CLIMATE_MAX_TEMP_F, displayCoolF + delta));
        setOptCool(next);
        onCommand("climate.set_target_temperature", { cool_setpoint_f: next });
    };

    const selectMode = (nextMode: string) => {
        setOptMode(nextMode);
        onCommand("climate.set_mode", { mode: nextMode });
    };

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
                            {comfortMode && (
                                <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-2 py-0.5 text-[10.5px] font-semibold capitalize text-[var(--text-secondary)]">
                                    {comfortMode}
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

            {/* 3D Sculpted SVG Thermal Orb Dial + Live Heating/Cooling Particles */}
            <ClimateOrbDial
                name={thermostat.name}
                currentTempF={curF}
                targetTempF={displayTargetF}
                heatSetpointF={displayHeatF}
                coolSetpointF={displayCoolF}
                mode={activeMode}
                hvacState={hvacState}
                disabled={isPending}
                reorderMode={reorderMode}
                onCommitTarget={commitTarget}
                onStepTarget={stepTarget}
            />

            {/* Comfort Schedule & Hold Strip (gated on climate_schedule capability) */}
            {(hasScheduleCap || supportsResumeSchedule || holdActive || supportsNativeComfort) &&
                !reorderMode && (
                    <div className="mb-3 flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-3 py-2 text-xs">
                        {supportsNativeComfort ? (
                            <div className="flex items-center gap-1">
                                {(["home", "sleep", "away"] as const).map((cm) => {
                                    const selected = comfortMode?.toLowerCase() === cm;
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
                                {holdActive ? "Temporary hold active" : "Active comfort schedule"}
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
