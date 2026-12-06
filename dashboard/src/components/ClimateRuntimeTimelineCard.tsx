import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Flame, History, Snowflake } from "lucide-react";
import { api, type HvacRuntimeSegment, type ThermostatRuntimeTimeline } from "../api/client";

const WINDOW_CHOICES = [
    { hours: 24, label: "24h" },
    { hours: 72, label: "3d" },
    { hours: 168, label: "7d" },
] as const;

function formatMinutes(mins: number): string {
    const rounded = Math.round(mins);
    if (rounded < 1) return mins > 0.1 ? "<1m" : "0m";
    if (rounded < 60) return `${rounded}m`;
    const h = Math.floor(rounded / 60);
    const m = rounded % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatClock(iso: string, includeDay = false): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    if (includeDay) {
        return d.toLocaleString([], {
            weekday: "short",
            hour: "numeric",
            minute: "2-digit",
        });
    }
    return d.toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

function formatSpan(startIso: string, endIso: string, multiDay: boolean): string {
    const s = new Date(startIso);
    const e = new Date(endIso);
    if (Number.isNaN(s.getTime()) || Number.isNaN(e.getTime())) return "";
    const sameDay = s.toDateString() === e.toDateString();
    const startText = formatClock(startIso, multiDay);
    const endText = formatClock(endIso, multiDay && !sameDay);
    return `${startText}–${endText}`;
}

function buildTimeAxisTicks(startIso: string, endIso: string, hours: number): string[] {
    const startMs = Date.parse(startIso);
    const endMs = Date.parse(endIso);
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || endMs <= startMs) {
        return [`-${hours}h`, "Now"];
    }
    const count = 4;
    const labels: string[] = [];
    for (let i = 0; i < count; i++) {
        const ms = startMs + ((endMs - startMs) * i) / count;
        const d = new Date(ms);
        labels.push(
            hours > 24
                ? d.toLocaleDateString([], { weekday: "short", hour: "numeric" })
                : d.toLocaleTimeString([], { hour: "numeric" }),
        );
    }
    labels.push("Now");
    return labels;
}

function lastActiveSummary(tl: ThermostatRuntimeTimeline, hours: number): string {
    const multiDay = hours > 24;
    const heatEnd = tl.last_heated_end ? Date.parse(tl.last_heated_end) : 0;
    const coolEnd = tl.last_cooled_end ? Date.parse(tl.last_cooled_end) : 0;

    if (tl.current_hvac_state === "heating") {
        return `Heating now · ${formatMinutes(tl.heating_minutes)} in ${hours === 24 ? "24h" : `${Math.round(hours / 24)}d`}`;
    }
    if (tl.current_hvac_state === "cooling") {
        return `Cooling now · ${formatMinutes(tl.cooling_minutes)} in ${hours === 24 ? "24h" : `${Math.round(hours / 24)}d`}`;
    }

    if (heatEnd === 0 && coolEnd === 0) {
        return `Idle for the past ${hours === 24 ? "24 hours" : `${Math.round(hours / 24)} days`}`;
    }

    if (heatEnd >= coolEnd && tl.last_heated_start && tl.last_heated_end) {
        const cycleLabel = tl.heating_cycles === 1 ? "1 cycle" : `${tl.heating_cycles} cycles`;
        return `Last heated ${formatSpan(tl.last_heated_start, tl.last_heated_end, multiDay)} · ${cycleLabel} (${formatMinutes(tl.heating_minutes)})`;
    }

    if (tl.last_cooled_start && tl.last_cooled_end) {
        const cycleLabel = tl.cooling_cycles === 1 ? "1 cycle" : `${tl.cooling_cycles} cycles`;
        return `Last cooled ${formatSpan(tl.last_cooled_start, tl.last_cooled_end, multiDay)} · ${cycleLabel} (${formatMinutes(tl.cooling_minutes)})`;
    }

    return "Idle";
}

export function ClimateRuntimeTimelineCard({ orderedThermostatIds }: { orderedThermostatIds?: string[] }) {
    const [hours, setHours] = useState<number>(24);
    const [selectedSeg, setSelectedSeg] = useState<{
        thermostatName: string;
        seg: HvacRuntimeSegment;
    } | null>(null);

    const { data: report, isLoading } = useQuery({
        queryKey: ["climate-runtime", hours],
        queryFn: () => api.getClimateRuntime(hours),
        staleTime: 30_000,
        refetchInterval: 60_000,
    });

    const orderedTimelines = useMemo(() => {
        if (!report?.thermostats) return [];
        if (!orderedThermostatIds || orderedThermostatIds.length === 0) {
            return report.thermostats;
        }
        const orderIndex = new Map(orderedThermostatIds.map((id, idx) => [id, idx]));
        return [...report.thermostats].sort(
            (a, b) => (orderIndex.get(a.resource_id) ?? 999) - (orderIndex.get(b.resource_id) ?? 999),
        );
    }, [report, orderedThermostatIds]);

    const axisTicks = useMemo(
        () =>
            report
                ? buildTimeAxisTicks(report.window_start, report.window_end, report.hours)
                : [`-${hours}h`, "Now"],
        [report, hours],
    );

    const totalWindowMs = useMemo(() => {
        if (!report) return hours * 3_600_000;
        const diff = Date.parse(report.window_end) - Date.parse(report.window_start);
        return diff > 0 ? diff : hours * 3_600_000;
    }, [report, hours]);

    const hasAnyActive =
        (report?.total_heating_minutes ?? 0) > 0.1 || (report?.total_cooling_minutes ?? 0) > 0.1;

    return (
        <section className="space-y-2.5 pt-1">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 px-0.5">
                    <History className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                        HVAC Runtime Timeline
                    </h2>
                    {report && hasAnyActive && (
                        <div className="flex items-center gap-1.5 text-[11px] font-mono">
                            {report.total_heating_minutes > 0.1 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent)]">
                                    <Flame className="h-3 w-3" />
                                    {formatMinutes(report.total_heating_minutes)}
                                </span>
                            )}
                            {report.total_cooling_minutes > 0.1 && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--status-info-bg)] px-2 py-0.5 font-semibold text-[var(--status-info)]">
                                    <Snowflake className="h-3 w-3" />
                                    {formatMinutes(report.total_cooling_minutes)}
                                </span>
                            )}
                        </div>
                    )}
                </div>

                <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                    {WINDOW_CHOICES.map((opt) => (
                        <button
                            key={opt.hours}
                            type="button"
                            onClick={() => {
                                setHours(opt.hours);
                                setSelectedSeg(null);
                            }}
                            className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                hours === opt.hours
                                    ? "sentinel-nav-pill-active"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>
            </div>

            <div className="sentinel-surface-card space-y-4 rounded-[22px] p-4 sm:p-5">
                {isLoading && orderedTimelines.length === 0 ? (
                    <div className="space-y-3 py-1">
                        <div className="h-3 w-40 animate-pulse rounded-full bg-[var(--bg-subtle)]" />
                        <div className="h-4 w-full animate-pulse rounded-full bg-[var(--bg-subtle)]" />
                        <div className="h-4 w-full animate-pulse rounded-full bg-[var(--bg-subtle)]" />
                    </div>
                ) : orderedTimelines.length === 0 ? (
                    <p className="py-2 text-center text-[13px] text-[var(--text-muted)]">
                        No thermostat runtime telemetry recorded yet.
                    </p>
                ) : (
                    <>
                        <div className="space-y-4">
                            {orderedTimelines.map((tl) => {
                                const isHeatNow = tl.current_hvac_state === "heating";
                                const isCoolNow = tl.current_hvac_state === "cooling";
                                const rangeLabel =
                                    tl.min_temp_f !== null && tl.max_temp_f !== null
                                        ? `${tl.min_temp_f.toFixed(0)}°–${tl.max_temp_f.toFixed(0)}°F`
                                        : null;

                                return (
                                    <div key={tl.resource_id} className="space-y-1.5">
                                        <div className="flex flex-wrap items-baseline justify-between gap-2">
                                            <div className="flex min-w-0 items-center gap-2">
                                                <span
                                                    className={`h-2 w-2 shrink-0 rounded-full ${
                                                        isHeatNow || isCoolNow ? "animate-pulse" : ""
                                                    }`}
                                                    style={{
                                                        backgroundColor: isHeatNow
                                                            ? "var(--accent)"
                                                            : isCoolNow
                                                              ? "var(--status-info)"
                                                              : "var(--border-strong)",
                                                    }}
                                                />
                                                <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {tl.name}
                                                </span>
                                                {rangeLabel && (
                                                    <span className="rounded-full bg-[var(--bg-subtle)]/80 px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                        {rangeLabel}
                                                    </span>
                                                )}
                                            </div>
                                            <span className="text-[11.5px] text-[var(--text-secondary)]">
                                                {lastActiveSummary(tl, hours)}
                                            </span>
                                        </div>

                                        {/* Proportional Segmented Timeline Bar */}
                                        <div
                                            className="relative flex h-4 w-full overflow-hidden rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/80"
                                            role="img"
                                            aria-label={`${tl.name} HVAC runtime over the past ${hours} hours`}
                                        >
                                            {tl.segments.map((seg, idx) => {
                                                const startMs = Date.parse(seg.start);
                                                const endMs = Date.parse(seg.end);
                                                const durMs = Math.max(0, endMs - startMs);
                                                const pct = Math.max(0, (durMs / totalWindowMs) * 100);
                                                const isHeat = seg.state === "heating";
                                                const isCool = seg.state === "cooling";
                                                const isActive = isHeat || isCool;
                                                const isPicked =
                                                    selectedSeg?.thermostatName === tl.name &&
                                                    selectedSeg.seg.start === seg.start;

                                                if (pct <= 0.01 && !isActive) return null;

                                                return (
                                                    <button
                                                        key={`${seg.start}-${idx}`}
                                                        type="button"
                                                        onClick={() =>
                                                            setSelectedSeg(
                                                                isActive
                                                                    ? {
                                                                          thermostatName: tl.name,
                                                                          seg,
                                                                      }
                                                                    : null,
                                                            )
                                                        }
                                                        onMouseEnter={() => {
                                                            if (isActive) {
                                                                setSelectedSeg({
                                                                    thermostatName: tl.name,
                                                                    seg,
                                                                });
                                                            }
                                                        }}
                                                        title={`${isHeat ? "Heating" : isCool ? "Cooling" : "Idle"} · ${formatSpan(seg.start, seg.end, hours > 24)} (${formatMinutes(seg.duration_minutes)})`}
                                                        style={{
                                                            width: `${pct}%`,
                                                            minWidth: isActive ? "5px" : undefined,
                                                            background: isHeat
                                                                ? "linear-gradient(180deg, color-mix(in srgb, var(--accent) 95%, white 10%), var(--accent))"
                                                                : isCool
                                                                  ? "linear-gradient(180deg, color-mix(in srgb, var(--status-info) 95%, white 10%), var(--status-info))"
                                                                  : "transparent",
                                                        }}
                                                        className={`h-full shrink-0 transition-opacity ${
                                                            isActive
                                                                ? "cursor-pointer hover:opacity-90"
                                                                : "cursor-default"
                                                        } ${
                                                            isPicked ? "ring-2 ring-inset ring-white/80" : ""
                                                        }`}
                                                    />
                                                );
                                            })}
                                        </div>
                                    </div>
                                );
                            })}
                        </div>

                        {/* Time Axis + Legend / Active Segment Inspection */}
                        <div className="space-y-2 border-t border-[var(--border-subtle)]/55 pt-2.5">
                            <div className="flex items-center justify-between font-mono text-[10px] text-[var(--text-muted)]">
                                {axisTicks.map((tick, idx) => (
                                    <span key={`${tick}-${idx}`}>{tick}</span>
                                ))}
                            </div>
                            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
                                <div className="flex items-center gap-3 text-[var(--text-muted)]">
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--accent)]" />
                                        Heating
                                    </span>
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="h-2.5 w-2.5 rounded-full bg-[var(--status-info)]" />
                                        Cooling
                                    </span>
                                    <span className="inline-flex items-center gap-1.5">
                                        <span className="h-2.5 w-2.5 rounded-full border border-[var(--border-strong)] bg-[var(--bg-canvas)]" />
                                        Idle
                                    </span>
                                </div>
                                {selectedSeg ? (
                                    <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-0.5 font-medium text-[var(--text-primary)]">
                                        {selectedSeg.seg.state === "heating" ? (
                                            <Flame className="h-3 w-3 text-[var(--accent)]" />
                                        ) : (
                                            <Snowflake className="h-3 w-3 text-[var(--status-info)]" />
                                        )}
                                        {selectedSeg.thermostatName}{" "}
                                        {selectedSeg.seg.state === "heating" ? "heated" : "cooled"}{" "}
                                        {formatSpan(selectedSeg.seg.start, selectedSeg.seg.end, hours > 24)} (
                                        {formatMinutes(selectedSeg.seg.duration_minutes)})
                                    </span>
                                ) : (
                                    <span className="text-[var(--text-muted)]">
                                        Tap any colored bar to inspect a cycle
                                    </span>
                                )}
                            </div>
                        </div>
                    </>
                )}
            </div>
        </section>
    );
}
