import { useEffect, useState } from "react";
import {
    Camera,
    CircleDot,
    Flame,
    Ghost,
    Pause,
    Play,
    Radio,
    RotateCcw,
    Snowflake,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import { computeSantaTrackerStatus, formatEventActionLabel, sampleEventActorPose } from "./twinEventsRig";
import type { TwinSeasonalEvent } from "./twinTypes";

export interface TwinEventsBarProps {
    events: ReadonlyArray<TwinSeasonalEvent>;
    activeEvent: TwinSeasonalEvent;
    /** Imperative getter for TwinEngine's live 60fps clock so scrubbing never re-renders HouseTwinPage */
    getTimeSec: () => number;
    isPlaying: boolean;
    isRecording: boolean;
    santaRadarEnabled: boolean;
    fullscreen?: boolean;
    onSelectEvent: (ev: TwinSeasonalEvent) => void;
    onTimeChange: (tSec: number) => void;
    onTogglePlay: () => void;
    onRestart: () => void;
    onReframeCamera: () => void;
    onToggleRecordClip: () => void;
    onToggleSantaRadar: () => void;
    onClose: () => void;
}

function eventShortLabel(ev: TwinSeasonalEvent): string {
    if (ev.event_id.includes("santa_roof")) return "Santa Roof";
    if (ev.event_id.includes("santa_yard")) return "Santa Yard";
    if (ev.event_id.includes("halloween")) return "Halloween";
    if (ev.event_id.includes("fireflies")) return "Fireflies";
    if (ev.event_id.includes("fireworks")) return "Fireworks";
    return ev.title;
}

function EventSeasonIcon({ ev, className = "h-3.5 w-3.5" }: { ev: TwinSeasonalEvent; className?: string }) {
    if (ev.category === "santa_tracker" || ev.season === "winter_holiday") {
        return <Snowflake className={className} />;
    }
    if (ev.season === "autumn") {
        return <Ghost className={className} />;
    }
    if (ev.season === "summer") {
        return <Flame className={className} />;
    }
    return <Sparkles className={className} />;
}

function eventAccentClass(ev: TwinSeasonalEvent): string {
    if (ev.category === "santa_tracker" || ev.season === "winter_holiday") {
        return "border-[var(--status-err)]/65 bg-[var(--status-err-bg)] text-[var(--status-err)]";
    }
    if (ev.season === "autumn") {
        return "border-[var(--chart-4)]/65 bg-[var(--chart-4)]/15 text-[var(--chart-4)]";
    }
    if (ev.season === "summer") {
        return "border-[var(--status-warn)]/65 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
    }
    return "border-[var(--status-ok)]/65 bg-[var(--status-ok-bg)] text-[var(--status-ok)]";
}

export function TwinEventsBar({
    events,
    activeEvent,
    getTimeSec,
    isPlaying,
    isRecording,
    santaRadarEnabled,
    fullscreen = false,
    onSelectEvent,
    onTimeChange,
    onTogglePlay,
    onRestart,
    onReframeCamera,
    onToggleRecordClip,
    onToggleSantaRadar,
    onClose,
}: TwinEventsBarProps) {
    const [radarNowMs, setRadarNowMs] = useState(() => Date.now());
    const [timeSec, setTimeSec] = useState(0);

    // Lightweight local scrubber poll (~7Hz) isolated inside this tiny bar — zero parent or 3D viewport re-renders!
    useEffect(() => {
        if (!isPlaying) return;
        const id = window.setInterval(() => {
            setTimeSec(getTimeSec());
        }, 140);
        return () => window.clearInterval(id);
    }, [isPlaying, getTimeSec]);

    useEffect(() => {
        if (!santaRadarEnabled) return;
        const id = window.setInterval(() => setRadarNowMs(Date.now()), 1000);
        return () => window.clearInterval(id);
    }, [santaRadarEnabled]);

    const santaStatus = computeSantaTrackerStatus(new Date(radarNowMs));
    const primaryActor = activeEvent.actors[0];
    const sampledPose = primaryActor ? sampleEventActorPose(primaryActor, timeSec) : null;
    const actionLabel = formatEventActionLabel(sampledPose?.action);
    const duration = Math.max(1, activeEvent.duration_s);
    const pct = Math.max(0, Math.min(100, (timeSec / duration) * 100));

    return (
        <div
            aria-label="Seasonal Events & Santa Tracker Player"
            className={`pointer-events-none absolute inset-x-2.5 z-20 flex flex-col items-center gap-2 md:inset-x-6 ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:bottom-5"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:bottom-5"
            }`}
        >
            {/* Optional Live Santa Tracker Radar Pill */}
            {santaRadarEnabled && (
                <div className="sentinel-canvas-hud pointer-events-auto flex w-full max-w-[680px] items-center justify-between gap-2.5 rounded-2xl border border-[var(--status-err)]/55 px-3.5 py-2 text-xs text-[var(--text-primary)] shadow-xl">
                    <div className="flex min-w-0 items-center gap-2.5">
                        <span className="relative flex h-2.5 w-2.5 shrink-0">
                            <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-[var(--status-err)] opacity-75" />
                            <span className="relative inline-flex h-2.5 w-2.5 rounded-full bg-[var(--status-err)]" />
                        </span>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2 font-semibold">
                                <span className="truncate">Live Santa Tracker Radar</span>
                                <span className="shrink-0 rounded-full bg-[var(--status-err-bg)] px-2 py-0.5 font-mono text-[10px] font-bold text-[var(--status-err)]">
                                    {santaStatus.etaShort}
                                </span>
                            </div>
                            <div className="truncate text-[10.5px] text-[var(--text-secondary)]">
                                {santaStatus.statusLine}
                            </div>
                        </div>
                    </div>
                    <span className="hidden shrink-0 font-mono text-sm font-bold tracking-wider text-[var(--status-warn)] sm:inline">
                        {santaStatus.countdownLabel}
                    </span>
                </div>
            )}

            {/* Main Glass Seasonal Events Deck */}
            <div className="sentinel-canvas-hud pointer-events-auto w-full max-w-[680px] space-y-2.5 rounded-2xl border border-[var(--border-strong)]/80 p-3 shadow-2xl">
                {/* Top Row: Event Selector Pills + Close */}
                <div className="flex items-center justify-between gap-2">
                    <div className="flex min-w-0 flex-1 items-center gap-1.5 overflow-x-auto pb-0.5">
                        {events.map((ev) => {
                            const selected = ev.event_id === activeEvent.event_id;
                            return (
                                <button
                                    key={ev.event_id}
                                    type="button"
                                    aria-pressed={selected}
                                    onClick={() => onSelectEvent(ev)}
                                    className={`inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-semibold transition active:scale-95 ${
                                        selected
                                            ? eventAccentClass(ev)
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <EventSeasonIcon ev={ev} className="h-3 w-3 shrink-0" />
                                    <span className="whitespace-nowrap">{eventShortLabel(ev)}</span>
                                </button>
                            );
                        })}
                    </div>

                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Exit seasonal events"
                        className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>

                {/* Middle Row: Scrubber Bar + Title + Live Action Phase */}
                <div className="space-y-1">
                    <div className="flex items-center justify-between gap-2 text-[11px]">
                        <div className="flex min-w-0 items-center gap-2">
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                                {activeEvent.title}
                            </span>
                            <span className="hidden shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)] sm:inline">
                                {actionLabel}
                            </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            {timeSec.toFixed(1)}s / {duration.toFixed(0)}s
                        </span>
                    </div>

                    <div className="relative flex items-center">
                        <input
                            type="range"
                            min={0}
                            max={duration}
                            step={0.05}
                            value={Math.min(duration, Math.max(0, timeSec))}
                            onChange={(e) => {
                                const next = Number(e.target.value);
                                setTimeSec(next);
                                onTimeChange(next);
                            }}
                            aria-label="Seasonal event timeline scrubber"
                            className="h-1.5 w-full cursor-pointer appearance-none rounded-full bg-[var(--bg-subtle)] accent-[var(--accent)]"
                            style={{
                                background: `linear-gradient(to right, var(--accent) 0%, var(--accent) ${pct}%, var(--bg-subtle) ${pct}%, var(--bg-subtle) 100%)`,
                            }}
                        />
                    </div>
                </div>

                {/* Bottom Controls Row: Play/Pause, Restart, Reframe, Santa Radar, Record Clip */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            onClick={onTogglePlay}
                            aria-label={isPlaying ? "Pause event" : "Play event"}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-xs font-semibold text-[var(--accent-fg)] shadow-sm transition active:scale-95"
                        >
                            {isPlaying ? <Pause className="h-3.5 w-3.5" /> : <Play className="h-3.5 w-3.5" />}
                            <span>{isPlaying ? "Pause" : "Play"}</span>
                        </button>

                        <button
                            type="button"
                            onClick={() => {
                                setTimeSec(0);
                                onRestart();
                            }}
                            title="Restart from beginning"
                            aria-label="Restart event"
                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                        >
                            <RotateCcw className="h-3.5 w-3.5" />
                        </button>

                        {activeEvent.camera_preset && (
                            <button
                                type="button"
                                onClick={onReframeCamera}
                                title="Glide camera to cinematic angle"
                                className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <Camera className="h-3.5 w-3.5" />
                                <span className="hidden sm:inline">Reframe</span>
                            </button>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5">
                        <button
                            type="button"
                            aria-pressed={santaRadarEnabled}
                            onClick={onToggleSantaRadar}
                            title="Toggle Live Dec 24 Santa Tracker Radar"
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-2.5 text-[11px] font-semibold transition active:scale-95 ${
                                santaRadarEnabled
                                    ? "border-[var(--status-err)]/70 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Radio className="h-3.5 w-3.5" />
                            <span className="hidden sm:inline">Santa Radar</span>
                        </button>

                        <button
                            type="button"
                            onClick={onToggleRecordClip}
                            title={
                                isRecording
                                    ? "Stop recording & save video clip"
                                    : "Record full 3D event clip with title card"
                            }
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-[11px] font-semibold transition active:scale-95 ${
                                isRecording
                                    ? "animate-pulse border-[var(--status-err)]/80 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                            }`}
                        >
                            {isRecording ? (
                                <>
                                    <Square className="h-3 w-3 fill-current" />
                                    <span>Stop & Save</span>
                                </>
                            ) : (
                                <>
                                    <CircleDot className="h-3.5 w-3.5 text-[var(--status-err)]" />
                                    <span>Record Clip</span>
                                </>
                            )}
                        </button>
                    </div>
                </div>
            </div>
        </div>
    );
}
