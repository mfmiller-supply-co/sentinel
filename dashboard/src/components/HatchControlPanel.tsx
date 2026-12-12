import { useMemo, useState } from "react";
import {
    CalendarClock,
    Clock,
    Lightbulb,
    Lock,
    Minus,
    Moon,
    Play,
    Plus,
    RefreshCw,
    Sparkles,
    Square,
    Sun,
    Unlock,
    Volume2,
    VolumeX,
} from "lucide-react";
import { IosSwitch } from "./ui";

export interface HatchRoutineStep {
    index: number;
    name?: string | null;
    sound_id?: number | null;
    sound_name?: string | null;
    volume?: number | null;
    color_name?: string | null;
    rgb?: [number, number, number] | null;
    brightness?: number | null;
    duration_minutes?: number | null;
}

export interface HatchRoutineDetail {
    id: number;
    name: string;
    display_name?: string;
    routine_type?: string;
    active?: boolean;
    enabled?: boolean;
    has_schedule?: boolean;
    start_time?: string | null;
    end_time?: string | null;
    days_of_week?: number | null;
    days_label?: string | null;
    sound_id?: number | null;
    sound_name?: string | null;
    volume?: number | null;
    color_name?: string | null;
    rgb?: [number, number, number] | null;
    brightness?: number | null;
    duration_minutes?: number | null;
    steps?: HatchRoutineStep[];
}

interface HatchSoundOption {
    id?: number;
    key: string;
    label: string;
}

const DEFAULT_HATCH_SOUNDS: HatchSoundOption[] = [
    { key: "white_noise", label: "White Noise" },
    { key: "brown_noise", label: "Brown Noise" },
    { key: "ocean", label: "Ocean" },
    { key: "rain", label: "Rain" },
    { key: "thunderstorm", label: "Thunderstorm" },
    { key: "water", label: "Water" },
    { key: "wind", label: "Wind" },
    { key: "fan", label: "Fan" },
    { key: "dryer", label: "Dryer" },
    { key: "heartbeat", label: "Heartbeat" },
    { key: "crickets", label: "Crickets" },
    { key: "birds", label: "Birds" },
];

const SLEEP_COLOR_PRESETS = [
    { label: "Red", r: 255, g: 30, b: 10, hex: "#ef4444" },
    { label: "Amber", r: 255, g: 135, b: 25, hex: "#f59e0b" },
    { label: "Warm", r: 255, g: 205, b: 130, hex: "#fde68a" },
    { label: "Peach", r: 255, g: 145, b: 120, hex: "#fb928c" },
    { label: "Sage", r: 90, g: 200, b: 140, hex: "#4ade80" },
    { label: "Blue", r: 70, g: 145, b: 255, hex: "#3b82f6" },
    { label: "Lavender", r: 165, g: 120, b: 255, hex: "#a78bfa" },
];

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function parseRgb(raw: unknown): [number, number, number] | null {
    if (!Array.isArray(raw) || raw.length < 3) return null;
    const [r, g, b] = raw;
    if (typeof r !== "number" || typeof g !== "number" || typeof b !== "number") return null;
    return [
        Math.max(0, Math.min(255, Math.round(r))),
        Math.max(0, Math.min(255, Math.round(g))),
        Math.max(0, Math.min(255, Math.round(b))),
    ];
}

function rgbToHex([r, g, b]: [number, number, number]): string {
    return `#${[r, g, b].map((c) => c.toString(16).padStart(2, "0")).join("")}`;
}

function hexToRgb(hex: string): [number, number, number] | null {
    const clean = hex.replace("#", "").trim();
    if (clean.length !== 6) return null;
    const r = Number.parseInt(clean.slice(0, 2), 16);
    const g = Number.parseInt(clean.slice(2, 4), 16);
    const b = Number.parseInt(clean.slice(4, 6), 16);
    if (Number.isNaN(r) || Number.isNaN(g) || Number.isNaN(b)) return null;
    return [r, g, b];
}

function formatDuration(mins: number): string {
    if (mins < 60) return `${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `${h}h ${m}m` : `${h}h`;
}

function formatRoutineMetaLine(rt: HatchRoutineDetail): string {
    const parts: string[] = [];
    if (rt.sound_name) {
        parts.push(typeof rt.volume === "number" ? `${rt.sound_name} · ${rt.volume}%` : rt.sound_name);
    }
    if (rt.color_name) {
        parts.push(
            typeof rt.brightness === "number" ? `${rt.color_name} · ${rt.brightness}%` : rt.color_name,
        );
    } else if (typeof rt.brightness === "number" && rt.brightness > 0) {
        parts.push(`Light · ${rt.brightness}%`);
    }
    if (typeof rt.duration_minutes === "number" && rt.duration_minutes > 0) {
        parts.push(formatDuration(rt.duration_minutes));
    }
    return parts.join(" · ") || "Preset playback";
}

function formatScheduleWindow(rt: HatchRoutineDetail): string | null {
    if (rt.start_time && rt.end_time) return `${rt.start_time} – ${rt.end_time}`;
    if (rt.start_time) return rt.start_time;
    if (rt.end_time) return `Until ${rt.end_time}`;
    return null;
}

export function HatchControlPanel({
    state,
    busy,
    onCommand,
    defaultTab = "playback",
}: {
    state: Record<string, unknown>;
    busy?: boolean;
    onCommand: (commandName: string, input: Record<string, unknown>) => void;
    defaultTab?: "playback" | "routines" | "schedules";
}) {
    const [activeTab, setActiveTab] = useState<"playback" | "routines" | "schedules">(defaultTab);

    const product = asStr(state.product) ?? "riot";
    const hasLight = product !== "restMini";
    const isOn = asBool(state.on) ?? false;
    const isPlaying = asBool(state.is_playing) ?? false;
    const isLightOn = asBool(state.is_light_on) ?? false;
    const volume = Math.round(asNum(state.volume) ?? 0);
    const brightness = Math.round(asNum(state.brightness) ?? 0);
    const soundName = asStr(state.sound_name) ?? "Off";
    const soundId = asNum(state.sound_id);
    const rgb = parseRgb(state.rgb) ?? [255, 170, 90];
    const playingSource = asStr(state.playing_source) ?? (isOn ? "remote" : "none");
    const currentRoutineId = asNum(state.current_routine_id);
    const currentStep = asNum(state.current_step);
    const activeRoutineName = asStr(state.active_routine_name);
    const toddlerLock = asBool(state.toddler_lock) ?? false;
    const clockOn = asBool(state.clock_on) ?? false;
    const clockBrightness = Math.round(asNum(state.clock_brightness) ?? 50);

    const availableSounds: HatchSoundOption[] = useMemo(() => {
        const raw = state.available_sounds;
        if (!Array.isArray(raw) || raw.length === 0) return DEFAULT_HATCH_SOUNDS;
        const parsed: HatchSoundOption[] = [];
        for (const item of raw) {
            if (!item || typeof item !== "object") continue;
            const rec = item as Record<string, unknown>;
            const label = asStr(rec.label);
            const key = asStr(rec.key);
            if (!label || !key) continue;
            parsed.push({
                id: asNum(rec.id) ?? undefined,
                key,
                label,
            });
        }
        return parsed.length > 0 ? parsed : DEFAULT_HATCH_SOUNDS;
    }, [state.available_sounds]);

    const routines: HatchRoutineDetail[] = useMemo(() => {
        const primary = Array.isArray(state.routines) ? state.routines : [];
        const fallback = Array.isArray(state.favorites) ? state.favorites : [];
        const source = primary.length > 0 ? primary : fallback;
        const seen = new Set<number>();
        const out: HatchRoutineDetail[] = [];
        for (const item of source) {
            if (!item || typeof item !== "object") continue;
            const r = item as HatchRoutineDetail;
            if (typeof r.id !== "number" || seen.has(r.id)) continue;
            seen.add(r.id);
            out.push(r);
        }
        return out;
    }, [state.favorites, state.routines]);

    const schedules: HatchRoutineDetail[] = useMemo(() => {
        const explicit = Array.isArray(state.schedules) ? (state.schedules as HatchRoutineDetail[]) : [];
        if (explicit.length > 0) return explicit;
        return routines.filter(
            (r) =>
                Boolean(r.has_schedule) ||
                Boolean(r.start_time) ||
                (typeof r.days_of_week === "number" && r.days_of_week > 0),
        );
    }, [routines, state.schedules]);

    const activeRoutineObj = useMemo(
        () =>
            currentRoutineId !== null
                ? (routines.find((r) => r.id === currentRoutineId) ??
                  schedules.find((r) => r.id === currentRoutineId) ??
                  null)
                : null,
        [currentRoutineId, routines, schedules],
    );

    const liveColorHex = rgbToHex(rgb);

    return (
        <div className="mt-4 space-y-3">
            {/* Live Now Playing Status Bar */}
            <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2.5">
                    <span
                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/15 transition"
                        style={
                            isLightOn
                                ? {
                                      backgroundColor: `rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.25)`,
                                      boxShadow: `0 0 14px rgba(${rgb[0]}, ${rgb[1]}, ${rgb[2]}, 0.45)`,
                                      color: liveColorHex,
                                  }
                                : undefined
                        }
                    >
                        {isLightOn ? (
                            <Sun className="h-4 w-4" />
                        ) : isPlaying ? (
                            <Volume2 className="h-4 w-4 text-[var(--accent)]" />
                        ) : (
                            <Moon className="h-4 w-4 text-[var(--text-muted)]" />
                        )}
                    </span>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                {!isOn
                                    ? "Standby"
                                    : activeRoutineName
                                      ? activeRoutineName
                                      : playingSource === "remote"
                                        ? "Custom Playback"
                                        : "Active Routine"}
                            </span>
                            {isOn &&
                                currentStep !== null &&
                                activeRoutineObj?.steps &&
                                activeRoutineObj.steps.length > 1 && (
                                    <span className="rounded-full bg-[var(--accent-soft)] px-1.5 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                                        Step {currentStep}/{activeRoutineObj.steps.length}
                                    </span>
                                )}
                        </div>
                        <div className="flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span>{isPlaying ? `${soundName} · ${volume}%` : "Sound off"}</span>
                            {hasLight && (
                                <>
                                    <span>·</span>
                                    <span className="inline-flex items-center gap-1">
                                        {isLightOn && (
                                            <span
                                                className="inline-block h-2 w-2 rounded-full border border-white/30"
                                                style={{ backgroundColor: liveColorHex }}
                                            />
                                        )}
                                        {isLightOn ? `Light ${brightness}%` : "Light off"}
                                    </span>
                                </>
                            )}
                        </div>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                    {isPlaying && (
                        <button
                            type="button"
                            disabled={busy}
                            title="Stop sound (keep light)"
                            onClick={() => onCommand("appliance.control", { action: "stop_sound" })}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            <VolumeX className="h-3 w-3" />
                            <span>Mute</span>
                        </button>
                    )}
                    {isLightOn && hasLight && (
                        <button
                            type="button"
                            disabled={busy}
                            title="Turn light off (keep sound)"
                            onClick={() => onCommand("appliance.control", { action: "turn_light_off" })}
                            className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        >
                            <Lightbulb className="h-3 w-3" />
                            <span>Dark</span>
                        </button>
                    )}
                    <button
                        type="button"
                        disabled={busy}
                        title="Refresh routines & schedules from Hatch Cloud"
                        aria-label="Refresh routines and schedules"
                        onClick={() => onCommand("appliance.control", { action: "refresh_routines" })}
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                    >
                        <RefreshCw className={`h-3 w-3 ${busy ? "animate-spin" : ""}`} />
                    </button>
                </div>
            </div>

            {/* Segmented Section Tabs */}
            <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--bg-subtle)]/85 p-1">
                {(
                    [
                        { id: "playback", label: "Playback" },
                        {
                            id: "routines",
                            label: routines.length > 0 ? `Routines (${routines.length})` : "Routines",
                        },
                        {
                            id: "schedules",
                            label: schedules.length > 0 ? `Schedules (${schedules.length})` : "Schedules",
                        },
                    ] as const
                ).map((tab) => {
                    const selected = activeTab === tab.id;
                    return (
                        <button
                            key={tab.id}
                            type="button"
                            onClick={() => setActiveTab(tab.id)}
                            className={`h-8 cursor-pointer truncate rounded-xl px-2 text-[11.5px] font-semibold transition ${
                                selected
                                    ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {tab.label}
                        </button>
                    );
                })}
            </div>

            {/* TAB 1: CUSTOM PLAYBACK CONTROLS */}
            {activeTab === "playback" && (
                <div className="space-y-3">
                    {/* Sound Volume */}
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between gap-2 text-[11px] font-medium text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1">
                                <Volume2 className="h-3 w-3 text-[var(--accent)]" />
                                Sound Volume
                            </span>
                            <div className="flex items-center gap-1">
                                <button
                                    type="button"
                                    disabled={busy || volume <= 0}
                                    aria-label="Decrease volume by 5%"
                                    onClick={() =>
                                        onCommand("appliance.control", {
                                            action: "set_volume",
                                            volume: Math.max(0, volume - 5),
                                        })
                                    }
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                >
                                    <Minus className="h-3 w-3" />
                                </button>
                                <span className="min-w-[34px] text-center font-mono text-[11.5px] font-semibold text-[var(--text-primary)] tabular-nums">
                                    {volume}%
                                </span>
                                <button
                                    type="button"
                                    disabled={busy || volume >= 100}
                                    aria-label="Increase volume by 5%"
                                    onClick={() =>
                                        onCommand("appliance.control", {
                                            action: "set_volume",
                                            volume: Math.min(100, volume + 5),
                                        })
                                    }
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)] disabled:opacity-35"
                                >
                                    <Plus className="h-3 w-3" />
                                </button>
                            </div>
                        </div>
                        <div className="grid grid-cols-5 gap-1 rounded-2xl bg-[var(--bg-subtle)]/80 p-1">
                            {[15, 30, 45, 65, 85].map((pct) => {
                                const active = isPlaying && Math.abs(volume - pct) <= 7;
                                return (
                                    <button
                                        key={pct}
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                            onCommand("appliance.control", {
                                                action: "set_volume",
                                                volume: pct,
                                            })
                                        }
                                        className={`h-7 cursor-pointer rounded-xl font-mono text-[11px] font-semibold transition ${
                                            active
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {pct}%
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Sound Track Catalog */}
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                            <span>Sound Track</span>
                            <span className="truncate text-[var(--text-secondary)]">{soundName}</span>
                        </div>
                        <div className="no-scrollbar flex flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
                            {availableSounds.map((snd) => {
                                const active =
                                    isPlaying &&
                                    ((snd.id !== undefined && soundId === snd.id) ||
                                        soundName.toLowerCase() === snd.label.toLowerCase());
                                return (
                                    <button
                                        key={`${snd.id ?? snd.key}`}
                                        type="button"
                                        disabled={busy}
                                        onClick={() =>
                                            onCommand("appliance.control", {
                                                action: "set_sound",
                                                sound: snd.key,
                                                ...(snd.id !== undefined ? { sound_id: snd.id } : {}),
                                            })
                                        }
                                        className={`h-7 shrink-0 cursor-pointer rounded-full border px-2.5 text-[11px] font-semibold transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {snd.label}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Nightlight Color + Custom RGB + Brightness */}
                    {hasLight && (
                        <div className="space-y-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                            <div className="flex items-center justify-between text-[11px] font-medium text-[var(--text-muted)]">
                                <span className="inline-flex items-center gap-1">
                                    <Sun className="h-3 w-3 text-[var(--accent)]" />
                                    Nightlight Color &amp; Brightness
                                </span>
                                <span className="font-mono text-[var(--text-secondary)]">
                                    {isLightOn ? `${brightness}%` : "Off"}
                                </span>
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    {SLEEP_COLOR_PRESETS.map((sw) => (
                                        <button
                                            key={sw.label}
                                            type="button"
                                            disabled={busy}
                                            title={`${sw.label} nightlight`}
                                            onClick={() =>
                                                onCommand("appliance.control", {
                                                    action: "set_color",
                                                    r: sw.r,
                                                    g: sw.g,
                                                    b: sw.b,
                                                    brightness: brightness > 0 ? brightness : 35,
                                                })
                                            }
                                            style={{ backgroundColor: sw.hex }}
                                            className="h-6 w-6 cursor-pointer rounded-full border border-white/25 shadow-xs transition hover:scale-110 active:scale-95"
                                        />
                                    ))}
                                    <label
                                        title="Pick custom RGB nightlight color"
                                        className="relative inline-flex h-6 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                    >
                                        <span
                                            className="h-2.5 w-2.5 rounded-full border border-white/30"
                                            style={{ backgroundColor: liveColorHex }}
                                        />
                                        <span>Custom</span>
                                        <input
                                            type="color"
                                            disabled={busy}
                                            value={liveColorHex}
                                            onChange={(e) => {
                                                const parsed = hexToRgb(e.target.value);
                                                if (!parsed) return;
                                                onCommand("appliance.control", {
                                                    action: "set_color",
                                                    r: parsed[0],
                                                    g: parsed[1],
                                                    b: parsed[2],
                                                    brightness: brightness > 0 ? brightness : 35,
                                                });
                                            }}
                                            className="sr-only"
                                        />
                                    </label>
                                </div>
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                        onCommand("appliance.control", { action: "turn_light_off" })
                                    }
                                    className="h-6 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-[10.5px] font-semibold text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    Off
                                </button>
                            </div>

                            <div className="grid grid-cols-5 gap-1 rounded-2xl bg-[var(--bg-subtle)]/80 p-1">
                                {[10, 25, 50, 75, 100].map((pct) => {
                                    const active = isLightOn && Math.abs(brightness - pct) <= 8;
                                    return (
                                        <button
                                            key={pct}
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                                onCommand("light.set_brightness", { brightness: pct })
                                            }
                                            className={`h-7 cursor-pointer rounded-xl font-mono text-[11px] font-semibold transition ${
                                                active
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {pct}%
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Device Toggles: Clock Display & Toddler Lock */}
                    <div className="grid grid-cols-2 gap-1.5 border-t border-[var(--border-subtle)]/60 pt-2.5">
                        <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                                onCommand("appliance.control", {
                                    action: "set_clock",
                                    enabled: !clockOn,
                                    brightness: clockBrightness || 50,
                                })
                            }
                            className={`flex h-9 cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 text-[11.5px] font-semibold transition ${
                                clockOn
                                    ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/45 text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span className="inline-flex items-center gap-1.5 truncate">
                                <Clock className="h-3.5 w-3.5 shrink-0" />
                                <span className="truncate">Clock</span>
                            </span>
                            <span className="font-mono text-[10px]">{clockOn ? "ON" : "OFF"}</span>
                        </button>

                        <button
                            type="button"
                            disabled={busy}
                            onClick={() =>
                                onCommand("appliance.control", {
                                    action: "set_toddler_lock",
                                    enabled: !toddlerLock,
                                })
                            }
                            className={`flex h-9 cursor-pointer items-center justify-between gap-2 rounded-xl border px-2.5 text-[11.5px] font-semibold transition ${
                                toddlerLock
                                    ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span className="inline-flex items-center gap-1.5 truncate">
                                {toddlerLock ? (
                                    <Lock className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                    <Unlock className="h-3.5 w-3.5 shrink-0" />
                                )}
                                <span className="truncate">Toddler Lock</span>
                            </span>
                            <span className="font-mono text-[10px]">{toddlerLock ? "LOCKED" : "OFF"}</span>
                        </button>
                    </div>
                </div>
            )}

            {/* TAB 2: ROUTINES & FAVORITES (WITH FULL CUSTOM PLAYBACK DETAILS) */}
            {activeTab === "routines" && (
                <div className="space-y-2">
                    {routines.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-5 text-center">
                            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                            <p className="text-xs text-[var(--text-muted)]">
                                No Hatch routines or favorites synced yet.
                            </p>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => onCommand("appliance.control", { action: "refresh_routines" })}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                                <RefreshCw className="h-3.5 w-3.5" />
                                Refresh from Hatch
                            </button>
                        </div>
                    ) : (
                        routines.map((rt) => {
                            const isCurrent = isOn && currentRoutineId === rt.id;
                            const rtRgb = parseRgb(rt.rgb);
                            const schedWindow = formatScheduleWindow(rt);
                            const metaLine = formatRoutineMetaLine(rt);
                            const steps = Array.isArray(rt.steps) ? rt.steps : [];

                            return (
                                <div
                                    key={rt.id}
                                    className={`space-y-2 rounded-2xl border p-3 transition ${
                                        isCurrent
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/35"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75"
                                    }`}
                                >
                                    <div className="flex items-start justify-between gap-2.5">
                                        <div className="flex min-w-0 items-start gap-2.5">
                                            <span
                                                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-white/15"
                                                style={
                                                    rtRgb
                                                        ? {
                                                              backgroundColor: `rgba(${rtRgb[0]}, ${rtRgb[1]}, ${rtRgb[2]}, 0.25)`,
                                                              boxShadow: `0 0 10px rgba(${rtRgb[0]}, ${rtRgb[1]}, ${rtRgb[2]}, 0.35)`,
                                                          }
                                                        : undefined
                                                }
                                            >
                                                <span
                                                    className="h-2.5 w-2.5 rounded-full"
                                                    style={{
                                                        backgroundColor: rtRgb
                                                            ? rgbToHex(rtRgb)
                                                            : "var(--accent)",
                                                    }}
                                                />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                        {rt.display_name || rt.name}
                                                    </span>
                                                    {isCurrent && (
                                                        <span className="rounded-full bg-[var(--status-ok-bg)] px-1.5 py-0.5 text-[9.5px] font-semibold text-[var(--status-ok)]">
                                                            Playing
                                                        </span>
                                                    )}
                                                    {rt.routine_type && (
                                                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium capitalize text-[var(--text-muted)]">
                                                            {rt.routine_type}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-0.5 text-[11px] text-[var(--text-secondary)]">
                                                    {metaLine}
                                                </div>
                                                {(schedWindow || rt.days_label) && (
                                                    <div className="mt-1 inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                                        <CalendarClock className="h-3 w-3 text-[var(--accent)]" />
                                                        <span>
                                                            {[schedWindow, rt.days_label]
                                                                .filter(Boolean)
                                                                .join(" · ")}
                                                        </span>
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <button
                                            type="button"
                                            disabled={busy}
                                            onClick={() =>
                                                onCommand(
                                                    "appliance.control",
                                                    isCurrent
                                                        ? { action: "turn_off" }
                                                        : {
                                                              action: "play_routine",
                                                              routine_id: rt.id,
                                                          },
                                                )
                                            }
                                            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border px-3 text-[11px] font-semibold transition active:scale-95 ${
                                                isCurrent
                                                    ? "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                                    : "border-[var(--accent)]/45 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                                            }`}
                                        >
                                            {isCurrent ? (
                                                <>
                                                    <Square className="h-2.5 w-2.5 fill-current" />
                                                    <span>Stop</span>
                                                </>
                                            ) : (
                                                <>
                                                    <Play className="h-3 w-3 fill-current" />
                                                    <span>Play</span>
                                                </>
                                            )}
                                        </button>
                                    </div>

                                    {steps.length > 0 && (
                                        <div className="space-y-1 border-t border-[var(--border-subtle)]/55 pt-2">
                                            {steps.map((step) => {
                                                const stepRgb = parseRgb(step.rgb);
                                                const stepParts: string[] = [];
                                                if (step.sound_name) {
                                                    stepParts.push(
                                                        typeof step.volume === "number"
                                                            ? `${step.sound_name} ${step.volume}%`
                                                            : step.sound_name,
                                                    );
                                                }
                                                if (step.color_name) {
                                                    stepParts.push(
                                                        typeof step.brightness === "number"
                                                            ? `${step.color_name} ${step.brightness}%`
                                                            : step.color_name,
                                                    );
                                                } else if (
                                                    typeof step.brightness === "number" &&
                                                    step.brightness > 0
                                                ) {
                                                    stepParts.push(`Light ${step.brightness}%`);
                                                }
                                                if (
                                                    typeof step.duration_minutes === "number" &&
                                                    step.duration_minutes > 0
                                                ) {
                                                    stepParts.push(formatDuration(step.duration_minutes));
                                                }
                                                return (
                                                    <div
                                                        key={step.index}
                                                        className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)]/75 px-2.5 py-1 text-[10.5px]"
                                                    >
                                                        <span className="flex min-w-0 items-center gap-1.5">
                                                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                                                {step.index}.
                                                            </span>
                                                            {stepRgb && (
                                                                <span
                                                                    className="h-2 w-2 shrink-0 rounded-full border border-white/25"
                                                                    style={{
                                                                        backgroundColor: rgbToHex(stepRgb),
                                                                    }}
                                                                />
                                                            )}
                                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                                {step.name || `Step ${step.index}`}
                                                            </span>
                                                        </span>
                                                        <span className="shrink-0 truncate text-[var(--text-muted)]">
                                                            {stepParts.join(" · ") || "Active"}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            )}

            {/* TAB 3: SCHEDULES & ALARMS */}
            {activeTab === "schedules" && (
                <div className="space-y-2">
                    {schedules.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] px-4 py-5 text-center">
                            <CalendarClock className="h-4 w-4 text-[var(--accent)]" />
                            <div className="text-xs font-semibold text-[var(--text-primary)]">
                                No Hatch Schedules Synced Yet
                            </div>
                            <p className="max-w-xs text-[11px] leading-snug text-[var(--text-muted)]">
                                Time-for-Bed, Time-to-Rise, and scheduled routines configured in the Hatch
                                Sleep app appear here automatically. Tap refresh to pull the latest schedules
                                now.
                            </p>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => onCommand("appliance.control", { action: "refresh_routines" })}
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                            >
                                <RefreshCw className={`h-3.5 w-3.5 ${busy ? "animate-spin" : ""}`} />
                                Sync Schedules from Hatch
                            </button>
                        </div>
                    ) : (
                        schedules.map((sc) => {
                            const isEnabled = sc.enabled !== false;
                            const isCurrent = isOn && currentRoutineId === sc.id;
                            const scRgb = parseRgb(sc.rgb);
                            const schedWindow = formatScheduleWindow(sc) ?? "Scheduled";
                            const metaLine = formatRoutineMetaLine(sc);
                            const steps = Array.isArray(sc.steps) ? sc.steps : [];
                            return (
                                <div
                                    key={sc.id}
                                    className={`space-y-2 rounded-2xl border p-3 transition ${
                                        isCurrent
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/35"
                                            : isEnabled
                                              ? "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75"
                                              : "border-[var(--border-subtle)]/50 bg-[var(--bg-canvas)]/40 opacity-70"
                                    }`}
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex min-w-0 items-start gap-2.5">
                                            <span
                                                className="mt-0.5 flex h-7 w-7 shrink-0 items-center justify-center rounded-xl border border-white/15"
                                                style={
                                                    scRgb
                                                        ? {
                                                              backgroundColor: `rgba(${scRgb[0]}, ${scRgb[1]}, ${scRgb[2]}, 0.25)`,
                                                          }
                                                        : undefined
                                                }
                                            >
                                                <CalendarClock
                                                    className="h-3.5 w-3.5"
                                                    style={{
                                                        color: scRgb ? rgbToHex(scRgb) : "var(--accent)",
                                                    }}
                                                />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="font-mono text-[13px] font-bold text-[var(--text-primary)]">
                                                        {schedWindow}
                                                    </span>
                                                    {sc.days_label && (
                                                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                                            {sc.days_label}
                                                        </span>
                                                    )}
                                                </div>
                                                <div className="mt-0.5 truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                                    {sc.display_name || sc.name}
                                                </div>
                                                <div className="text-[11px] text-[var(--text-muted)]">
                                                    {metaLine}
                                                </div>
                                            </div>
                                        </div>

                                        <div className="flex shrink-0 items-center gap-2">
                                            <button
                                                type="button"
                                                disabled={busy}
                                                title={`Play ${sc.name} now`}
                                                aria-label={`Play ${sc.name} now`}
                                                onClick={() =>
                                                    onCommand("appliance.control", {
                                                        action: "play_routine",
                                                        routine_id: sc.id,
                                                    })
                                                }
                                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--accent)] hover:border-[var(--accent)]"
                                            >
                                                <Play className="h-3.5 w-3.5 fill-current" />
                                            </button>
                                            <IosSwitch
                                                checked={isEnabled}
                                                disabled={busy}
                                                ariaLabel={`Toggle schedule ${sc.name}`}
                                                onChange={(next) =>
                                                    onCommand("appliance.control", {
                                                        action: "set_routine_enabled",
                                                        routine_id: sc.id,
                                                        enabled: next,
                                                    })
                                                }
                                            />
                                        </div>
                                    </div>

                                    {steps.length > 0 && (
                                        <div className="space-y-1 border-t border-[var(--border-subtle)]/55 pt-2">
                                            {steps.map((step) => {
                                                const stepRgb = parseRgb(step.rgb);
                                                const stepParts: string[] = [];
                                                if (step.sound_name) {
                                                    stepParts.push(
                                                        typeof step.volume === "number"
                                                            ? `${step.sound_name} ${step.volume}%`
                                                            : step.sound_name,
                                                    );
                                                }
                                                if (step.color_name) {
                                                    stepParts.push(
                                                        typeof step.brightness === "number"
                                                            ? `${step.color_name} ${step.brightness}%`
                                                            : step.color_name,
                                                    );
                                                } else if (
                                                    typeof step.brightness === "number" &&
                                                    step.brightness > 0
                                                ) {
                                                    stepParts.push(`Light ${step.brightness}%`);
                                                }
                                                if (
                                                    typeof step.duration_minutes === "number" &&
                                                    step.duration_minutes > 0
                                                ) {
                                                    stepParts.push(formatDuration(step.duration_minutes));
                                                }
                                                return (
                                                    <div
                                                        key={step.index}
                                                        className="flex items-center justify-between gap-2 rounded-lg bg-[var(--bg-surface)]/75 px-2.5 py-1 text-[10.5px]"
                                                    >
                                                        <span className="flex min-w-0 items-center gap-1.5">
                                                            <span className="font-mono text-[10px] text-[var(--text-muted)]">
                                                                {step.index}.
                                                            </span>
                                                            {stepRgb && (
                                                                <span
                                                                    className="h-2 w-2 shrink-0 rounded-full border border-white/25"
                                                                    style={{
                                                                        backgroundColor: rgbToHex(stepRgb),
                                                                    }}
                                                                />
                                                            )}
                                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                                {step.name || `Step ${step.index}`}
                                                            </span>
                                                        </span>
                                                        <span className="shrink-0 truncate text-[var(--text-muted)]">
                                                            {stepParts.join(" · ") || "Active"}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            );
                        })
                    )}
                </div>
            )}
        </div>
    );
}
