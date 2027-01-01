import { memo, useState } from "react";
import { Link } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { SentinelQrCode } from "./SentinelQrCode";
import {
    Activity,
    BatteryCharging,
    BookOpen,
    Brain,
    Camera,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronRight,
    Copy,
    Cpu,
    ExternalLink,
    Eye,
    EyeOff,
    FileEdit,
    FileText,
    Flame,
    Gauge,
    Lightbulb,
    ListChecks,
    Loader2,
    Minus,
    Moon,
    Newspaper,
    Play,
    Plug,
    Plus,
    Power,
    QrCode,
    Snowflake,
    Sparkles,
    Sun,
    Thermometer,
    Users,
    Video,
    Volume2,
    Wifi,
    X,
    Zap,
} from "lucide-react";
import { api, type AiToolTrace } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { isPendingApprovalTrace, isRealToolError } from "./AssistantApprovalTray";
import { renderExtendedToolWidget } from "./AssistantWidgetsExt";
import { HapticTapButton } from "./ui";

interface CameraEventCardData {
    event_id?: string;
    resource_id?: string;
    camera_name: string;
    label: string;
    timestamp_ms?: number;
    duration_secs?: number;
    time_local?: string;
    thumbnail_url?: string | null;
    clip_url?: string | null;
    caption?: string | null;
}

function CameraEventCard({ ev }: { ev: CameraEventCardData }) {
    const [playing, setPlaying] = useState(false);
    const [imgFailed, setImgFailed] = useState(false);

    const hasClip = Boolean(ev.clip_url);
    const hasThumb = Boolean(ev.thumbnail_url) && !imgFailed;

    return (
        <div className="group flex w-[252px] shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] shadow-sm sm:w-full">
            {/* 16:9 Snapshot or Inline Playable MP4 Clip */}
            <div className="relative aspect-video w-full overflow-hidden bg-black/90">
                {playing && ev.clip_url ? (
                    <>
                        <video
                            src={ev.clip_url}
                            controls
                            autoPlay
                            playsInline
                            className="h-full w-full object-cover"
                        />
                        <button
                            type="button"
                            onClick={() => setPlaying(false)}
                            aria-label="Close video clip"
                            className="absolute top-2 right-2 z-10 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-black/75 text-white transition hover:bg-black/90"
                        >
                            <X className="h-3.5 w-3.5" />
                        </button>
                    </>
                ) : (
                    <>
                        {hasThumb && ev.thumbnail_url ? (
                            <img
                                src={ev.thumbnail_url}
                                alt={`${ev.label} on ${ev.camera_name}`}
                                loading="lazy"
                                onError={() => setImgFailed(true)}
                                className="h-full w-full object-cover transition duration-300 group-hover:scale-[1.03]"
                            />
                        ) : (
                            <div className="flex h-full w-full flex-col items-center justify-center gap-1.5 bg-[var(--bg-canvas)] text-[var(--text-muted)]">
                                <Video className="h-6 w-6 opacity-50" />
                                <span className="text-[11px]">{ev.camera_name}</span>
                            </div>
                        )}

                        {/* Gradient Scrim */}
                        <div className="pointer-events-none absolute inset-0 bg-gradient-to-t from-black/70 via-black/10 to-black/35" />

                        {/* Detection Label Pill */}
                        <span className="absolute top-2 left-2 inline-flex items-center gap-1 rounded-full bg-black/75 px-2 py-0.5 text-[10.5px] font-semibold text-white">
                            <span className="h-1.5 w-1.5 rounded-full bg-[var(--accent)]" />
                            {ev.label}
                        </span>

                        {/* Duration Pill */}
                        {typeof ev.duration_secs === "number" && ev.duration_secs > 0 && (
                            <span className="absolute top-2 right-2 rounded-full bg-black/75 px-2 py-0.5 font-mono text-[10px] font-semibold text-white/95">
                                {ev.duration_secs}s
                            </span>
                        )}

                        {/* Centered Tap-to-Play Trigger */}
                        {hasClip && (
                            <button
                                type="button"
                                onClick={() => setPlaying(true)}
                                aria-label={`Play ${ev.label} clip from ${ev.camera_name}`}
                                className="absolute inset-0 flex cursor-pointer items-center justify-center"
                            >
                                <span className="flex h-11 w-11 items-center justify-center rounded-full border border-white/30 bg-black/75 text-white shadow-lg transition group-hover:scale-110 group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]">
                                    <Play className="ml-0.5 h-5 w-5 fill-current" />
                                </span>
                            </button>
                        )}
                    </>
                )}
            </div>

            {/* Footer Info */}
            <div className="flex flex-1 flex-col justify-between gap-1.5 px-3 py-2.5">
                <div className="flex items-center justify-between gap-2">
                    <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                        {ev.camera_name}
                    </span>
                    <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                        {ev.time_local ?? ""}
                    </span>
                </div>
                {ev.caption && (
                    <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                        {ev.caption}
                    </p>
                )}
                <div className="flex items-center justify-between pt-0.5">
                    {hasClip ? (
                        <button
                            type="button"
                            onClick={() => setPlaying((p) => !p)}
                            className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                        >
                            <Play className="h-3 w-3 fill-current" />
                            <span>{playing ? "Show thumbnail" : "Play clip"}</span>
                        </button>
                    ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">Recorded event</span>
                    )}
                    <Link
                        to="/security"
                        search={
                            ev.resource_id && ev.timestamp_ms
                                ? { camera: ev.resource_id, t: String(ev.timestamp_ms) }
                                : undefined
                        }
                        className="inline-flex items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                        <span>Timeline</span>
                        <ExternalLink className="h-2.5 w-2.5" />
                    </Link>
                </div>
            </div>
        </div>
    );
}

function LiveSnapshotCard({ data }: { data: Record<string, unknown> }) {
    const [imgFailed, setImgFailed] = useState(false);
    const snapshotUrl = typeof data.snapshot_url === "string" ? data.snapshot_url : null;
    const camName = typeof data.camera_name === "string" ? data.camera_name : "Camera";
    const caption = typeof data.caption === "string" ? data.caption : null;
    const tags = Array.isArray(data.tags) ? (data.tags as string[]) : [];

    return (
        <div className="overflow-hidden rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] shadow-sm">
            {snapshotUrl && !imgFailed && (
                <div className="relative aspect-video w-full overflow-hidden bg-black">
                    <img
                        src={snapshotUrl}
                        alt={`Live view of ${camName}`}
                        onError={() => setImgFailed(true)}
                        className="h-full w-full object-cover"
                    />
                    <span className="absolute top-2.5 left-2.5 inline-flex items-center gap-1.5 rounded-full bg-black/75 px-2.5 py-0.5 text-[10.5px] font-semibold text-white">
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-emerald-400" />
                        LIVE · {camName}
                    </span>
                </div>
            )}
            <div className="space-y-2 p-3">
                <div className="flex items-center justify-between gap-2">
                    <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                        <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                        {camName}
                    </span>
                    <Link
                        to="/security"
                        className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                    >
                        Open Cameras →
                    </Link>
                </div>
                {caption && (
                    <p className="text-[12px] leading-snug text-[var(--text-secondary)]">{caption}</p>
                )}
                {tags.length > 0 && (
                    <div className="flex flex-wrap gap-1">
                        {tags.slice(0, 6).map((t) => (
                            <span
                                key={t}
                                className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]"
                            >
                                {t}
                            </span>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}

function LightActionCard({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const action = typeof data.action === "string" ? data.action : "Updated";
    const targets = Array.isArray(data.targets) ? (data.targets as string[]) : [];
    const details = Array.isArray(data.target_details)
        ? (data.target_details as Array<{ id: string; name: string }>)
        : [];
    const reason = typeof data.resolution_reason === "string" ? data.resolution_reason : null;
    const usedHabit = Boolean(data.used_learned_habit);

    const { data: liveResources } = useQuery({
        queryKey: ["resources"],
        queryFn: () => api.listResources(),
        staleTime: 15_000,
        enabled: details.length > 0,
    });
    const livePrimary =
        details.length > 0 && liveResources ? liveResources.find((r) => r.id === details[0]?.id) : undefined;
    const liveState = (livePrimary?.state ?? {}) as Record<string, unknown>;

    const initialOn =
        typeof liveState.on === "boolean"
            ? liveState.on
            : typeof data.on === "boolean"
              ? data.on
              : !action.toLowerCase().includes("off");
    const initialBri =
        typeof liveState.brightness === "number"
            ? Math.round(liveState.brightness)
            : typeof data.brightness === "number"
              ? Math.round(data.brightness)
              : initialOn
                ? 80
                : 0;
    const initialKelvin =
        typeof liveState.color_temp_k === "number"
            ? Math.round(liveState.color_temp_k)
            : typeof data.kelvin === "number"
              ? Math.round(data.kelvin)
              : null;

    const [optimisticOn, setOptimisticOn] = useState<boolean | null>(null);
    const [dragBri, setDragBri] = useState<number | null>(null);
    const [optimisticKelvin, setOptimisticKelvin] = useState<number | null>(null);

    const isOn = optimisticOn ?? initialOn;
    const brightness = dragBri ?? initialBri;
    const kelvin = optimisticKelvin ?? initialKelvin;

    const toggleMut = useMutation({
        mutationFn: async (nextOn: boolean) => {
            await Promise.all(
                details.map((d) =>
                    api.executeCommand({
                        resource_id: d.id,
                        command_name: "switch.set_state",
                        input: { on: nextOn },
                    }),
                ),
            );
            return nextOn;
        },
        onSuccess: (nextOn) => {
            hapticTap("light");
            setOptimisticOn(nextOn);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Turned ${nextOn ? "on" : "off"} ${targets.join(", ")}`);
        },
        onError: () => toast.err("Could not toggle lights"),
    });

    const briMut = useMutation({
        mutationFn: async (pct: number) => {
            await Promise.all(
                details.map((d) =>
                    api.executeCommand({
                        resource_id: d.id,
                        command_name: "light.set_brightness",
                        input: { brightness: pct },
                    }),
                ),
            );
            return pct;
        },
        onSuccess: (pct) => {
            hapticTap("light");
            setOptimisticOn(pct > 0);
            setDragBri(pct);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: () => toast.err("Could not adjust brightness"),
    });

    const kelvinMut = useMutation({
        mutationFn: async (k: number) => {
            await Promise.all(
                details.map((d) =>
                    api.executeCommand({
                        resource_id: d.id,
                        command_name: "light.set_color_temp",
                        input: { color_temp_k: k },
                    }),
                ),
            );
            return k;
        },
        onSuccess: (k) => {
            hapticTap("light");
            setOptimisticKelvin(k);
            setOptimisticOn(true);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: () => toast.err("Could not adjust color temperature"),
    });

    const kelvinPresets: Array<{ label: string; k: number }> = [
        { label: "Warm", k: 2700 },
        { label: "Neutral", k: 4000 },
        { label: "Daylight", k: 5500 },
    ];

    return (
        <div className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                            isOn
                                ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        <Lightbulb className="h-4.5 w-4.5" />
                    </div>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                {targets.join(", ") || "Lights"}
                            </span>
                            {usedHabit && (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                    <Sparkles className="h-2.5 w-2.5" />
                                    Habit
                                </span>
                            )}
                        </div>
                        <div className="font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
                            {isOn ? "On" : "Off"}
                            {isOn ? ` · ${brightness}%` : ""}
                            {kelvin ? ` · ${kelvin}K` : ""}
                        </div>
                    </div>
                </div>

                {details.length > 0 && (
                    <button
                        type="button"
                        disabled={toggleMut.isPending}
                        onClick={() => toggleMut.mutate(!isOn)}
                        className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                            isOn
                                ? "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                : "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                        }`}
                    >
                        {toggleMut.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                            <Power className="h-3 w-3" />
                        )}
                        <span>{isOn ? "Turn off" : "Turn on"}</span>
                    </button>
                )}
            </div>

            {details.length > 0 && (
                <div className="space-y-2 border-t border-[var(--border-subtle)]/55 pt-2.5">
                    <div className="flex items-center gap-2.5">
                        <Sun className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <input
                            type="range"
                            min={1}
                            max={100}
                            value={Math.max(1, Math.min(100, brightness || 1))}
                            aria-label="Brightness"
                            onChange={(e) => setDragBri(Number(e.target.value))}
                            onPointerUp={(e) => briMut.mutate(Number((e.target as HTMLInputElement).value))}
                            onKeyUp={(e) => briMut.mutate(Number((e.target as HTMLInputElement).value))}
                            className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                        />
                        <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {brightness}%
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {kelvinPresets.map((preset) => {
                            const active = kelvin !== null && Math.abs(kelvin - preset.k) < 350;
                            return (
                                <button
                                    key={preset.k}
                                    type="button"
                                    disabled={kelvinMut.isPending}
                                    onClick={() => kelvinMut.mutate(preset.k)}
                                    className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium transition active:scale-95 ${
                                        active
                                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {preset.label} · {preset.k}K
                                </button>
                            );
                        })}
                    </div>
                </div>
            )}

            {reason && (
                <div className="border-t border-[var(--border-subtle)]/50 pt-2 text-[11px] text-[var(--text-muted)]">
                    {reason}
                </div>
            )}
        </div>
    );
}

interface ThermostatData {
    id: string;
    name: string;
    current_temp_f?: number | null;
    target_heat_f?: number | null;
    target_cool_f?: number | null;
    humidity?: number | null;
    hvac_mode?: string | null;
}

interface RoomSensorData {
    id: string;
    name: string;
    current_temp_f?: number | null;
    humidity?: number | null;
    occupied?: boolean | null;
    assigned_to?: string[];
}

function RoomSensorsStrip({
    sensors,
    matchedMember,
}: {
    sensors: RoomSensorData[];
    matchedMember?: string | null;
}) {
    if (sensors.length === 0) return null;
    return (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {sensors.map((s) => {
                const temp = typeof s.current_temp_f === "number" ? s.current_temp_f.toFixed(1) : "—";
                const owners = Array.isArray(s.assigned_to) ? s.assigned_to : [];
                return (
                    <Link
                        key={s.id}
                        to="/resources/$resourceId"
                        params={{ resourceId: s.id }}
                        className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-3 shadow-sm transition hover:border-[var(--accent)]/55"
                    >
                        <div className="flex min-w-0 items-center gap-2.5">
                            <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Thermometer className="h-4.5 w-4.5" />
                            </div>
                            <div className="min-w-0">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        {s.name}
                                    </span>
                                    {(matchedMember || owners.length > 0) && (
                                        <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                            {matchedMember || owners.join(", ")}
                                        </span>
                                    )}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    {s.occupied === true
                                        ? "Occupied"
                                        : s.occupied === false
                                          ? "Clear"
                                          : "Room Sensor"}
                                    {typeof s.humidity === "number" ? ` · ${Math.round(s.humidity)}% RH` : ""}
                                </div>
                            </div>
                        </div>
                        <span className="shrink-0 font-mono text-[20px] font-bold tabular-nums text-[var(--text-primary)]">
                            {temp}°
                        </span>
                    </Link>
                );
            })}
        </div>
    );
}

function GuestWifiQrCard({ data }: { data: Record<string, unknown> }) {
    const ssid = typeof data.ssid === "string" ? data.ssid : "Not configured";
    const password = typeof data.password === "string" ? data.password : "";
    const qrPayload = typeof data.qr_payload === "string" ? data.qr_payload : "";
    const enabled = data.enabled !== false;
    const clients = typeof data.connected_clients === "number" ? data.connected_clients : 0;
    const configured = data.configured === true && Boolean(qrPayload);

    const [showPass, setShowPass] = useState(false);
    const [copied, setCopied] = useState(false);

    if (!configured) return null;

    const copyPassword = async () => {
        if (!password) return;
        try {
            await navigator.clipboard.writeText(password);
            setCopied(true);
            toast.ok("Copied Guest Wi-Fi password");
            window.setTimeout(() => setCopied(false), 1800);
        } catch {
            toast.err("Could not copy password");
        }
    };

    return (
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-4 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <QrCode className="h-4 w-4 text-[var(--accent)]" />
                    <span>Guest Wi-Fi QR Code</span>
                </div>
                <div className="flex items-center gap-1.5">
                    <span
                        className={`rounded-full px-2 py-0.5 text-[10.5px] font-semibold ${
                            enabled
                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                    >
                        {enabled ? "Live" : "Paused"}
                    </span>
                    <Link
                        to="/network"
                        className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                    >
                        Manage →
                    </Link>
                </div>
            </div>

            <div className="flex flex-col items-center gap-3 sm:flex-row sm:items-center">
                <div className="shrink-0">
                    <SentinelQrCode
                        value={qrPayload}
                        sizeClass="h-36 w-36 sm:h-32 sm:w-32"
                        ariaLabel={`QR code for ${ssid} Wi-Fi`}
                        compact
                    />
                </div>

                <div className="w-full min-w-0 flex-1 space-y-2 text-center sm:text-left">
                    <div>
                        <div className="text-[10.5px] font-medium tracking-wide text-[var(--text-muted)] uppercase">
                            Network (SSID)
                        </div>
                        <div className="truncate font-mono text-[15px] font-bold text-[var(--text-primary)]">
                            {ssid}
                        </div>
                    </div>

                    {password && (
                        <div>
                            <div className="text-[10.5px] font-medium tracking-wide text-[var(--text-muted)] uppercase">
                                Password
                            </div>
                            <div className="mt-0.5 flex items-center justify-center gap-1.5 sm:justify-start">
                                <span className="truncate rounded-lg bg-[var(--bg-canvas)] px-2.5 py-1 font-mono text-[13px] font-semibold text-[var(--text-primary)]">
                                    {showPass ? password : "•".repeat(Math.min(12, password.length))}
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setShowPass((v) => !v)}
                                    aria-label={showPass ? "Hide password" : "Show password"}
                                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                >
                                    {showPass ? (
                                        <EyeOff className="h-3.5 w-3.5" />
                                    ) : (
                                        <Eye className="h-3.5 w-3.5" />
                                    )}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => void copyPassword()}
                                    aria-label="Copy password"
                                    className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--accent)]"
                                >
                                    {copied ? (
                                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            </div>
                        </div>
                    )}

                    <div className="text-[11px] text-[var(--text-muted)]">
                        Point any phone camera at the QR code to join
                        {clients > 0 ? ` · ${clients} guest${clients === 1 ? "" : "s"} online` : ""}
                    </div>
                </div>
            </div>
        </div>
    );
}

function ClimateCard({ thermostats }: { thermostats: ThermostatData[] }) {
    const qc = useQueryClient();
    const [overrides, setOverrides] = useState<Record<string, number>>({});
    const [modeOverrides, setModeOverrides] = useState<Record<string, string>>({});

    const { data: liveResources } = useQuery({
        queryKey: ["resources"],
        queryFn: () => api.listResources(),
        staleTime: 15_000,
        enabled: thermostats.length > 0,
    });

    const nudgeMut = useMutation({
        mutationFn: async ({ id, temp }: { id: string; temp: number }) => {
            await api.executeCommand({
                resource_id: id,
                command_name: "climate.set_target_temperature",
                input: { target_temp_f: temp },
            });
            return { id, temp };
        },
        onSuccess: ({ id, temp }) => {
            hapticTap("light");
            setOverrides((prev) => ({ ...prev, [id]: temp }));
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Thermostat set to ${temp}°F`);
        },
        onError: () => toast.err("Could not adjust thermostat"),
    });

    const modeMut = useMutation({
        mutationFn: async ({ id, mode }: { id: string; mode: string }) => {
            await api.executeCommand({
                resource_id: id,
                command_name: "climate.set_mode",
                input: { mode },
            });
            return { id, mode };
        },
        onSuccess: ({ id, mode }) => {
            hapticTap("light");
            setModeOverrides((prev) => ({ ...prev, [id]: mode }));
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`HVAC mode set to ${mode}`);
        },
        onError: () => toast.err("Could not change HVAC mode"),
    });

    return (
        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
            {thermostats.map((t) => {
                const live = liveResources?.find((r) => r.id === t.id);
                const ls = (live?.state ?? {}) as Record<string, unknown>;
                const liveMode = typeof ls.hvac_mode === "string" ? ls.hvac_mode : t.hvac_mode;
                const mode = (modeOverrides[t.id] ?? liveMode ?? "off").toLowerCase();
                const liveTemp =
                    typeof ls.current_temperature_f === "number"
                        ? ls.current_temperature_f
                        : t.current_temp_f;
                const liveTarget =
                    typeof ls.target_temperature_f === "number" ? ls.target_temperature_f : null;
                const baseTarget =
                    liveTarget ??
                    (mode === "cool"
                        ? (t.target_cool_f ?? t.target_heat_f ?? liveTemp ?? 70)
                        : (t.target_heat_f ?? t.target_cool_f ?? liveTemp ?? 70));
                const target = Math.round(overrides[t.id] ?? baseTarget);
                const current = typeof liveTemp === "number" ? Math.round(liveTemp) : "—";
                const isHeat = mode.includes("heat");
                const isCool = mode.includes("cool");

                return (
                    <div
                        key={t.id}
                        className="flex flex-col gap-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm"
                    >
                        <div className="flex items-center justify-between gap-3">
                            <div className="flex min-w-0 items-center gap-2.5">
                                <div
                                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                                        isHeat
                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : isCool
                                              ? "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                              : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                    }`}
                                >
                                    {isHeat ? (
                                        <Flame className="h-5 w-5" />
                                    ) : isCool ? (
                                        <Snowflake className="h-5 w-5" />
                                    ) : (
                                        <Thermometer className="h-5 w-5" />
                                    )}
                                </div>
                                <div className="min-w-0">
                                    <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                        {t.name}
                                    </div>
                                    <div className="flex items-baseline gap-1.5">
                                        <span className="font-mono text-[18px] font-bold text-[var(--text-primary)] tabular-nums">
                                            {current}°
                                        </span>
                                        <span className="text-[11px] tabular-nums text-[var(--text-muted)]">
                                            → {target}° · {mode}
                                            {typeof t.humidity === "number"
                                                ? ` · ${Math.round(t.humidity)}%`
                                                : ""}
                                        </span>
                                    </div>
                                </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-1">
                                <button
                                    type="button"
                                    disabled={nudgeMut.isPending}
                                    onClick={() => nudgeMut.mutate({ id: t.id, temp: target - 1 })}
                                    aria-label="Decrease target temperature"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <Minus className="h-3.5 w-3.5" />
                                </button>
                                <button
                                    type="button"
                                    disabled={nudgeMut.isPending}
                                    onClick={() => nudgeMut.mutate({ id: t.id, temp: target + 1 })}
                                    aria-label="Increase target temperature"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <Plus className="h-3.5 w-3.5" />
                                </button>
                            </div>
                        </div>
                        <div className="flex flex-wrap items-center gap-1 border-t border-[var(--border-subtle)]/55 pt-2">
                            {(["heat", "cool", "auto", "off"] as const).map((m) => (
                                <button
                                    key={m}
                                    type="button"
                                    disabled={modeMut.isPending}
                                    onClick={() => modeMut.mutate({ id: t.id, mode: m })}
                                    className={`cursor-pointer rounded-full border px-2.5 py-0.5 text-[10.5px] font-medium capitalize transition active:scale-95 ${
                                        mode === m
                                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {m}
                                </button>
                            ))}
                        </div>
                    </div>
                );
            })}
        </div>
    );
}

function EnergyCard({ data }: { data: Record<string, unknown> }) {
    const currency = typeof data.currency === "string" ? data.currency : "$";
    const liveWatts = typeof data.live_watts === "number" ? data.live_watts : 0;
    const poeWatts = typeof data.rack_poe_watts === "number" ? data.rack_poe_watts : 0;
    const monthlyKwh = typeof data.projected_monthly_kwh === "number" ? data.projected_monthly_kwh : 0;
    const monthlyCost = typeof data.projected_monthly_cost === "number" ? data.projected_monthly_cost : 0;

    return (
        <div className="rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="mb-2.5 flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Live Power &amp; Projected Bill
                </span>
                <Link to="/stats" className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                    Energy Details →
                </Link>
            </div>
            <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] font-medium text-[var(--text-muted)] uppercase">
                        Live Draw
                    </div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                        {liveWatts.toFixed(1)}W
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] font-medium text-[var(--text-muted)] uppercase">Rack PoE</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                        {poeWatts.toFixed(1)}W
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--accent-soft)]/55 px-2.5 py-2">
                    <div className="text-[10px] font-semibold text-[var(--accent)] uppercase">Est. / Mo</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--accent)] tabular-nums">
                        {currency}
                        {monthlyCost.toFixed(2)}
                    </div>
                    <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                        {monthlyKwh.toFixed(0)} kWh
                    </div>
                </div>
            </div>
        </div>
    );
}

function RssStoriesCard({ articles }: { articles: Array<Record<string, unknown>> }) {
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3 shadow-sm">
            <div className="flex items-center justify-between px-0.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Newspaper className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Unread Stories
                </span>
                <Link to="/reader" className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                    Open Reader →
                </Link>
            </div>
            <div className="space-y-1.5">
                {articles.slice(0, 4).map((a, idx) => {
                    const url = typeof a.url === "string" ? a.url : undefined;
                    const title = typeof a.title === "string" ? a.title : "Untitled";
                    const feed = typeof a.feed_title === "string" ? a.feed_title : "Feed";
                    const summary = typeof a.summary === "string" ? a.summary : "";
                    return (
                        <a
                            key={typeof a.id === "string" ? a.id : idx}
                            href={url}
                            target="_blank"
                            rel="noreferrer"
                            className="block rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/75 px-3 py-2 transition hover:border-[var(--accent)]/55"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="truncate text-[10.5px] font-semibold text-[var(--accent)]">
                                    {feed}
                                </span>
                                <ExternalLink className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                            </div>
                            <div className="mt-0.5 line-clamp-1 text-[12.5px] font-semibold text-[var(--text-primary)]">
                                {title}
                            </div>
                            {summary && (
                                <p className="mt-0.5 line-clamp-1 text-[11px] text-[var(--text-muted)]">
                                    {summary}
                                </p>
                            )}
                        </a>
                    );
                })}
            </div>
        </div>
    );
}

function HouseManualsCard({ hits }: { hits: Array<Record<string, unknown>> }) {
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3 shadow-sm">
            <div className="flex items-center justify-between px-0.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <BookOpen className="h-3.5 w-3.5 text-[var(--accent)]" />
                    House Manuals
                </span>
                <Link
                    to="/house/manuals"
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    All Manuals →
                </Link>
            </div>
            <div className="space-y-1.5">
                {hits.slice(0, 3).map((h, idx) => (
                    <div
                        key={idx}
                        className="rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/75 px-3 py-2"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <span className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                {typeof h.document_title === "string" ? h.document_title : "Manual"}
                            </span>
                            {typeof h.page_number === "number" && (
                                <span className="shrink-0 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-mono text-[10px] font-semibold text-[var(--accent)]">
                                    p. {h.page_number}
                                </span>
                            )}
                        </div>
                        {typeof h.snippet === "string" && (
                            <p className="mt-1 line-clamp-2 text-[11.5px] leading-snug text-[var(--text-secondary)]">
                                {h.snippet}
                            </p>
                        )}
                    </div>
                ))}
            </div>
        </div>
    );
}

function ApplianceActionCard({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const id = typeof data.resource_id === "string" ? data.resource_id : null;
    const name = typeof data.name === "string" ? data.name : "Device";
    const [isOn, setIsOn] = useState(Boolean(data.on));

    const toggleMut = useMutation({
        mutationFn: async (nextOn: boolean) => {
            if (!id) return nextOn;
            await api.executeCommand({
                resource_id: id,
                command_name: "switch.set_state",
                input: { on: nextOn },
            });
            return nextOn;
        },
        onSuccess: (nextOn) => {
            setIsOn(nextOn);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Turned ${nextOn ? "on" : "off"} ${name}`);
        },
        onError: () => toast.err("Could not toggle device"),
    });

    return (
        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex min-w-0 items-center gap-2.5">
                <div
                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                        isOn
                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                >
                    <Plug className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0">
                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                        {name}
                    </div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                        {isOn ? "Running / On" : "Off"}
                    </div>
                </div>
            </div>
            {id && (
                <button
                    type="button"
                    disabled={toggleMut.isPending}
                    onClick={() => toggleMut.mutate(!isOn)}
                    className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                        isOn
                            ? "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                            : "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                    }`}
                >
                    {toggleMut.isPending ? (
                        <Loader2 className="h-3 w-3 animate-spin" />
                    ) : (
                        <Power className="h-3 w-3" />
                    )}
                    <span>{isOn ? "Turn off" : "Turn on"}</span>
                </button>
            )}
        </div>
    );
}

function NetworkStatusCard({ data }: { data: Record<string, unknown> }) {
    const totalClients = typeof data.total_clients === "number" ? data.total_clients : 0;
    const wifiClients = typeof data.wifi_clients === "number" ? data.wifi_clients : 0;
    const wiredClients = typeof data.wired_clients === "number" ? data.wired_clients : 0;
    const poe = typeof data.total_poe_watts === "number" ? data.total_poe_watts : 0;
    const offline = Array.isArray(data.offline_devices) ? (data.offline_devices as string[]) : [];
    const clients = Array.isArray(data.clients) ? (data.clients as Array<Record<string, unknown>>) : [];

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Local Network
                </span>
                <Link
                    to="/network"
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    Topology →
                </Link>
            </div>
            <div className="grid grid-cols-3 gap-2">
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] font-medium text-[var(--text-muted)] uppercase">Clients</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                        {totalClients}
                    </div>
                    <div className="font-mono text-[9.5px] text-[var(--text-muted)]">
                        {wifiClients}W · {wiredClients}E
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] font-medium text-[var(--text-muted)] uppercase">Rack PoE</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)] tabular-nums">
                        {poe.toFixed(1)}W
                    </div>
                </div>
                <div
                    className={`rounded-xl px-2.5 py-2 ${
                        offline.length > 0 ? "bg-[var(--status-warn-bg)]" : "bg-[var(--status-ok-bg)]"
                    }`}
                >
                    <div className="text-[10px] font-medium text-[var(--text-muted)] uppercase">Health</div>
                    <div
                        className={`mt-0.5 font-mono text-[13px] font-bold ${
                            offline.length > 0 ? "text-[var(--status-warn)]" : "text-[var(--status-ok)]"
                        }`}
                    >
                        {offline.length > 0 ? `${offline.length} Offline` : "All Online"}
                    </div>
                </div>
            </div>
            {offline.length > 0 && (
                <div className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-warn)]">
                    Offline gear: {offline.join(", ")}
                </div>
            )}
            {clients.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {clients.slice(0, 6).map((c, i) => (
                        <span
                            key={i}
                            className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/75 px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                        >
                            <span className="max-w-[130px] truncate font-medium text-[var(--text-primary)]">
                                {typeof c.name === "string" ? c.name : "Client"}
                            </span>
                            {typeof c.ip === "string" && (
                                <span className="font-mono text-[10px] text-[var(--text-muted)]">{c.ip}</span>
                            )}
                        </span>
                    ))}
                </div>
            )}
        </div>
    );
}

function DailyBriefingCard({ data }: { data: Record<string, unknown> }) {
    const roomsLit = Array.isArray(data.lights_on_rooms) ? (data.lights_on_rooms as string[]) : [];
    const offline = Array.isArray(data.offline_devices) ? (data.offline_devices as string[]) : [];
    const clients = typeof data.network_clients === "number" ? data.network_clients : 0;
    const unread = typeof data.unread_rss_count === "number" ? data.unread_rss_count : 0;
    const poe = typeof data.rack_poe_watts === "number" ? data.rack_poe_watts : 0;
    const pendingMaint = Array.isArray(data.pending_maintenance)
        ? (data.pending_maintenance as string[])
        : [];

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                    <Sun className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Home Briefing
                </span>
                <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                    {typeof data.generated_at === "string" ? data.generated_at : "Live"}
                </span>
            </div>
            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)] uppercase">Rooms Lit</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)]">
                        {roomsLit.length}
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)] uppercase">Network</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)]">
                        {clients}
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)] uppercase">Rack PoE</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--text-primary)]">
                        {poe.toFixed(0)}W
                    </div>
                </div>
                <div className="rounded-xl bg-[var(--bg-canvas)]/80 px-2.5 py-2">
                    <div className="text-[10px] text-[var(--text-muted)] uppercase">Unread RSS</div>
                    <div className="mt-0.5 font-mono text-[15px] font-bold text-[var(--accent)]">
                        {unread}
                    </div>
                </div>
            </div>
            {offline.length > 0 && (
                <div className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2.5 py-1.5 text-[11.5px] text-[var(--status-warn)]">
                    Offline ({offline.length}): {offline.slice(0, 4).join(", ")}
                </div>
            )}
            {pendingMaint.length > 0 && (
                <div className="text-[11.5px] text-[var(--text-secondary)]">
                    Maintenance due: <strong>{pendingMaint.slice(0, 2).join(" · ")}</strong>
                </div>
            )}
        </div>
    );
}

function RecentActivityCard({ data }: { data: Record<string, unknown> }) {
    const cmds = Array.isArray(data.recent_commands)
        ? (data.recent_commands as Array<Record<string, unknown>>)
        : [];
    if (cmds.length === 0) return null;
    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3 shadow-sm">
            <div className="flex items-center justify-between px-0.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Verified Command Audit
                </span>
                <Link
                    to="/activity"
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    Full Log →
                </Link>
            </div>
            <div className="space-y-1">
                {cmds.slice(0, 6).map((c, i) => (
                    <div
                        key={i}
                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 text-[11.5px]"
                    >
                        <div className="min-w-0 truncate">
                            <span className="font-semibold text-[var(--text-primary)]">
                                {typeof c.device === "string" ? c.device : "Device"}
                            </span>{" "}
                            <span className="font-mono text-[10.5px] text-[var(--accent)]">
                                {typeof c.command === "string" ? c.command : ""}
                            </span>{" "}
                            <span className="text-[var(--text-muted)]">
                                · {typeof c.actor === "string" ? c.actor : ""}
                            </span>
                        </div>
                        <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                            {typeof c.time_local === "string" ? c.time_local : ""}
                        </span>
                    </div>
                ))}
            </div>
        </div>
    );
}

interface InventoryDeviceRow {
    id: string;
    name: string;
    kind?: string;
    health?: string;
    on?: boolean | null;
    brightness?: number | null;
    current_temp_f?: number | null;
    occupied?: boolean | null;
    appliance_type?: string | null;
    sound?: string | null;
    volume?: number | null;
    assigned_to?: string[];
}

function DeviceInventoryCard({ data }: { data: Record<string, unknown> }) {
    const [showAll, setShowAll] = useState(false);
    const devices = Array.isArray(data.devices) ? (data.devices as InventoryDeviceRow[]) : [];
    const kindFilter = typeof data.kind_filter === "string" ? data.kind_filter.toLowerCase() : "";
    if (devices.length === 0) return null;

    const headerTitle = kindFilter.includes("sensor")
        ? "Sensors"
        : kindFilter.includes("light")
          ? "Lights"
          : kindFilter.includes("camera")
            ? "Cameras"
            : kindFilter.includes("sound_machine") || kindFilter.includes("hatch")
              ? "Sound Machines"
              : kindFilter.includes("outlet") || kindFilter.includes("plug")
                ? "Plugs & Switches"
                : kindFilter.includes("appliance")
                  ? "Appliances"
                  : "Devices";

    const destination: "/climate" | "/lights" | "/security" | "/appliances" | "/resources" =
        kindFilter.includes("sensor")
            ? "/climate"
            : kindFilter.includes("light")
              ? "/lights"
              : kindFilter.includes("camera")
                ? "/security"
                : kindFilter.includes("appliance") || kindFilter.includes("hatch")
                  ? "/appliances"
                  : "/resources";

    const visible = showAll ? devices : devices.slice(0, 10);

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Cpu className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>{headerTitle}</span>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {devices.length}
                    </span>
                </span>
                <Link
                    to={destination}
                    className="text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    Open Page →
                </Link>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {visible.map((d) => {
                    const kind = (d.kind ?? "").toLowerCase();
                    const isSoundMachine = d.appliance_type === "sound_machine";
                    const isOffline =
                        d.health === "offline" || d.health === "error" || d.health === "unreachable";
                    const owners = Array.isArray(d.assigned_to) ? d.assigned_to : [];

                    let statusBadge: React.ReactNode = null;
                    if (isOffline) {
                        statusBadge = (
                            <span className="shrink-0 rounded-full bg-[var(--status-err-bg)] px-2 py-0.5 text-[10px] font-semibold text-[var(--status-err)]">
                                Offline
                            </span>
                        );
                    } else if (typeof d.current_temp_f === "number") {
                        statusBadge = (
                            <span className="shrink-0 font-mono text-[12.5px] font-bold text-[var(--text-primary)] tabular-nums">
                                {d.current_temp_f.toFixed(1)}°
                            </span>
                        );
                    } else if (isSoundMachine) {
                        statusBadge = (
                            <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                    d.on
                                        ? "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                            >
                                {d.on ? (typeof d.volume === "number" ? `On · ${d.volume}%` : "On") : "Off"}
                            </span>
                        );
                    } else if (typeof d.on === "boolean") {
                        statusBadge = (
                            <span
                                className={`shrink-0 rounded-full px-2 py-0.5 text-[10px] font-semibold ${
                                    d.on
                                        ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                            >
                                {d.on
                                    ? typeof d.brightness === "number"
                                        ? `On · ${d.brightness}%`
                                        : "On"
                                    : "Off"}
                            </span>
                        );
                    }

                    const Icon =
                        kind.includes("sensor") || kind.includes("thermostat")
                            ? Thermometer
                            : kind.includes("light") || kind.includes("floodlight")
                              ? Lightbulb
                              : kind.includes("camera") || kind.includes("doorbell")
                                ? Camera
                                : isSoundMachine
                                  ? Volume2
                                  : Plug;

                    return (
                        <Link
                            key={d.id}
                            to="/resources/$resourceId"
                            params={{ resourceId: d.id }}
                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/75 px-2.5 py-2 transition hover:border-[var(--accent)]/55"
                        >
                            <div className="flex min-w-0 items-center gap-2">
                                <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                <div className="min-w-0">
                                    <div className="truncate text-[12px] font-semibold text-[var(--text-primary)]">
                                        {d.name}
                                    </div>
                                    <div className="flex flex-wrap items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                        {owners.length > 0 ? (
                                            <span className="truncate font-medium text-[var(--accent)]">
                                                {owners.join(", ")}
                                            </span>
                                        ) : (
                                            <span className="capitalize">{kind.replace(/_/g, " ")}</span>
                                        )}
                                        {d.occupied === true && <span>· Occupied</span>}
                                        {isSoundMachine && d.sound && <span>· {d.sound}</span>}
                                    </div>
                                </div>
                            </div>
                            {statusBadge}
                        </Link>
                    );
                })}
            </div>
            {devices.length > 10 && (
                <button
                    type="button"
                    onClick={() => setShowAll((v) => !v)}
                    className="w-full cursor-pointer rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/60 py-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                >
                    {showAll ? "Show fewer" : `Show all ${devices.length} items`}
                </button>
            )}
        </div>
    );
}

interface HouseholdMemberRow {
    id: string;
    name: string;
    member_kind?: string;
    has_account?: boolean;
    avatar_emoji?: string | null;
    nicknames?: string[];
    assigned_devices?: string[];
}

function HouseholdMembersCard({ data }: { data: Record<string, unknown> }) {
    const members = Array.isArray(data.members) ? (data.members as HouseholdMemberRow[]) : [];
    if (members.length === 0) return null;

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2 px-0.5">
                <span className="inline-flex items-center gap-1.5 text-[12px] font-semibold text-[var(--text-primary)]">
                    <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Household Members</span>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        {members.length}
                    </span>
                </span>
                <Link to="/system" className="text-[11px] font-semibold text-[var(--accent)] hover:underline">
                    Manage Family →
                </Link>
            </div>
            <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {members.map((m) => {
                    const devices = Array.isArray(m.assigned_devices) ? m.assigned_devices : [];
                    const kindLabel = m.has_account
                        ? "Account"
                        : m.member_kind
                          ? m.member_kind.charAt(0).toUpperCase() + m.member_kind.slice(1)
                          : "Member";
                    return (
                        <div
                            key={m.id}
                            className="space-y-1.5 rounded-xl border border-[var(--border-subtle)]/65 bg-[var(--bg-canvas)]/75 p-2.5"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <div className="flex min-w-0 items-center gap-2">
                                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[13px] font-semibold text-[var(--accent)]">
                                        {m.avatar_emoji || m.name.slice(0, 1).toUpperCase()}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                                            {m.name}
                                        </div>
                                        {Array.isArray(m.nicknames) && m.nicknames.length > 0 && (
                                            <div className="truncate text-[10px] text-[var(--text-muted)]">
                                                aka {m.nicknames.join(", ")}
                                            </div>
                                        )}
                                    </div>
                                </div>
                                <span className="shrink-0 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-secondary)]">
                                    {kindLabel}
                                </span>
                            </div>
                            {devices.length > 0 ? (
                                <div className="flex flex-wrap gap-1">
                                    {devices.slice(0, 4).map((dev) => (
                                        <span
                                            key={dev}
                                            className="rounded-full bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[10px] font-medium text-[var(--accent)]"
                                        >
                                            {dev}
                                        </span>
                                    ))}
                                    {devices.length > 4 && (
                                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] text-[var(--text-muted)]">
                                            +{devices.length - 4}
                                        </span>
                                    )}
                                </div>
                            ) : (
                                <div className="text-[10.5px] text-[var(--text-muted)]">
                                    No assigned rooms or devices yet
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </div>
    );
}

function HatchActionCard({ data }: { data: Record<string, unknown> }) {
    const qc = useQueryClient();
    const id = typeof data.resource_id === "string" ? data.resource_id : null;
    const name = typeof data.name === "string" ? data.name : "Sound Machine";
    const summary = typeof data.summary === "string" ? data.summary : "Updated sound machine";
    const action = typeof data.action === "string" ? data.action : "";

    const { data: liveResources } = useQuery({
        queryKey: ["resources"],
        queryFn: () => api.listResources(),
        staleTime: 15_000,
        enabled: Boolean(id),
    });
    const live = id ? liveResources?.find((r) => r.id === id) : undefined;
    const ls = (live?.state ?? {}) as Record<string, unknown>;

    const initialOn = typeof ls.on === "boolean" ? ls.on : !action.includes("off") && action !== "stop_sound";
    const initialVol =
        typeof ls.volume === "number"
            ? Math.round(ls.volume)
            : typeof data.volume === "number"
              ? Math.round(data.volume)
              : 40;

    const [optimisticOn, setOptimisticOn] = useState<boolean | null>(null);
    const [dragVol, setDragVol] = useState<number | null>(null);
    const isOn = optimisticOn ?? initialOn;
    const volume = dragVol ?? initialVol;

    const toggleMut = useMutation({
        mutationFn: async (nextOn: boolean) => {
            if (!id) return nextOn;
            await api.executeCommand({
                resource_id: id,
                command_name: "switch.set_state",
                input: { on: nextOn },
            });
            return nextOn;
        },
        onSuccess: (nextOn) => {
            hapticTap("light");
            setOptimisticOn(nextOn);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Turned ${nextOn ? "on" : "off"} ${name}`);
        },
        onError: () => toast.err("Could not toggle sound machine"),
    });

    const volMut = useMutation({
        mutationFn: async (vol: number) => {
            if (!id) return vol;
            await api.executeCommand({
                resource_id: id,
                command_name: "hatch.set_volume",
                input: { volume: vol },
            });
            return vol;
        },
        onSuccess: (vol) => {
            hapticTap("light");
            setDragVol(vol);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: () => toast.err("Could not adjust Hatch volume"),
    });

    const soundMut = useMutation({
        mutationFn: async (sound: string) => {
            if (!id) return sound;
            await api.executeCommand({
                resource_id: id,
                command_name: "hatch.set_sound",
                input: { sound },
            });
            return sound;
        },
        onSuccess: (sound) => {
            hapticTap("light");
            setOptimisticOn(true);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Sound set to ${sound}`);
        },
        onError: () => toast.err("Could not switch Hatch sound"),
    });

    return (
        <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-3">
                <div className="flex min-w-0 items-center gap-2.5">
                    <div
                        className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl transition-colors ${
                            isOn
                                ? "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        {isOn ? <Volume2 className="h-4.5 w-4.5" /> : <Moon className="h-4.5 w-4.5" />}
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-2">
                            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                {name}
                            </span>
                            <Link
                                to="/appliances"
                                className="shrink-0 text-[10.5px] font-semibold text-[var(--accent)] hover:underline"
                            >
                                Controls →
                            </Link>
                        </div>
                        <div className="truncate text-[11.5px] text-[var(--text-muted)]">{summary}</div>
                    </div>
                </div>
                {id && (
                    <button
                        type="button"
                        disabled={toggleMut.isPending}
                        onClick={() => toggleMut.mutate(!isOn)}
                        className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                            isOn
                                ? "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                : "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                        }`}
                    >
                        {toggleMut.isPending ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                        ) : (
                            <Power className="h-3 w-3" />
                        )}
                        <span>{isOn ? "Turn off" : "Turn on"}</span>
                    </button>
                )}
            </div>

            {id && (
                <div className="space-y-2 border-t border-[var(--border-subtle)]/55 pt-2.5">
                    <div className="flex items-center gap-2.5">
                        <Volume2 className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <input
                            type="range"
                            min={0}
                            max={100}
                            value={Math.max(0, Math.min(100, volume))}
                            aria-label="Sound machine volume"
                            onChange={(e) => setDragVol(Number(e.target.value))}
                            onPointerUp={(e) => volMut.mutate(Number((e.target as HTMLInputElement).value))}
                            onKeyUp={(e) => volMut.mutate(Number((e.target as HTMLInputElement).value))}
                            className="h-1.5 w-full cursor-pointer accent-[var(--accent)]"
                        />
                        <span className="w-9 shrink-0 text-right font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                            {volume}%
                        </span>
                    </div>
                    <div className="flex flex-wrap items-center gap-1.5">
                        {["White Noise", "Rain", "Ocean", "Wind"].map((preset) => (
                            <button
                                key={preset}
                                type="button"
                                disabled={soundMut.isPending}
                                onClick={() => soundMut.mutate(preset)}
                                className="cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)] active:scale-95"
                            >
                                {preset}
                            </button>
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

function RunbookPagesCard({ data }: { data: Record<string, unknown> }) {
    const pages = Array.isArray(data.pages) ? (data.pages as Array<Record<string, unknown>>) : [];
    if (pages.length === 0) return null;

    return (
        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] p-3.5 shadow-sm">
            <div className="flex items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <BookOpen className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                        Infrastructure Runbook
                    </span>
                    <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                        {pages.length} {pages.length === 1 ? "page" : "pages"}
                    </span>
                </div>
                <Link
                    to="/runbook"
                    className="inline-flex items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Browse All</span>
                    <ExternalLink className="h-3 w-3" />
                </Link>
            </div>
            <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                {pages.slice(0, 6).map((p, i) => {
                    const slug = typeof p.slug === "string" ? p.slug : "home";
                    const title = typeof p.title === "string" ? p.title : slug;
                    const category = typeof p.category === "string" ? p.category : "Docs";
                    const updated = typeof p.updated === "string" ? p.updated : "";
                    const desc =
                        (typeof p.snippet === "string" && p.snippet.trim()) ||
                        (typeof p.summary === "string" && p.summary.trim()) ||
                        "";
                    return (
                        <Link
                            key={`${slug}-${i}`}
                            to="/runbook/$slug"
                            params={{ slug }}
                            className="group flex min-w-0 flex-col gap-0.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 px-2.5 py-2 transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-canvas)]"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex min-w-0 items-center gap-1.5">
                                    <FileText className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                    <span className="truncate text-[12px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                        {title}
                                    </span>
                                </span>
                                <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                    {category}
                                </span>
                            </div>
                            {desc && (
                                <p className="m-0 line-clamp-1 text-[11px] text-[var(--text-muted)]">
                                    {desc}
                                </p>
                            )}
                            {updated && (
                                <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]/80">
                                    Updated {updated}
                                </span>
                            )}
                        </Link>
                    );
                })}
            </div>
        </div>
    );
}

function RunbookPageCard({ data }: { data: Record<string, unknown> }) {
    const slug = typeof data.slug === "string" ? data.slug : "home";
    const title = typeof data.title === "string" ? data.title : slug;
    const filename = typeof data.filename === "string" ? data.filename : "";
    const category = typeof data.category === "string" ? data.category : "Runbook";
    const updated = typeof data.updated === "string" ? data.updated : "";
    const summary = typeof data.summary === "string" ? data.summary : "";

    return (
        <Link
            to="/runbook/$slug"
            params={{ slug }}
            className="group flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
        >
            <div className="flex min-w-0 items-center gap-2.5">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                    <BookOpen className="h-4 w-4" />
                </span>
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                            {title}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                            {category}
                        </span>
                    </div>
                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                        {summary || filename}
                        {updated ? ` · Updated ${updated}` : ""}
                    </div>
                </div>
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                <span>Open</span>
                <ExternalLink className="h-3 w-3" />
            </span>
        </Link>
    );
}

function RunbookUpdateCard({
    trace,
    messageId,
    traceIndex,
    onApproved,
}: {
    trace: AiToolTrace;
    messageId?: string;
    traceIndex?: number;
    onApproved?: () => void;
}) {
    const qc = useQueryClient();
    const data = trace.result ?? {};
    const isPendingInitially = trace.status === "pending_approval" || data.pending_approval === true;
    const [savedSlug, setSavedSlug] = useState<string | null>(
        !isPendingInitially && data.ok === true && typeof data.slug === "string" ? data.slug : null,
    );
    const [savedUpdated, setSavedUpdated] = useState<string | null>(
        typeof data.updated === "string" ? data.updated : null,
    );
    const [previewOpen, setPreviewOpen] = useState(false);

    const slug = savedSlug ?? (typeof data.slug === "string" && data.slug ? data.slug : "home");
    const title = typeof data.title === "string" && data.title ? data.title : slug;
    const category = typeof data.category === "string" && data.category ? data.category : "Runbook";
    const filename = typeof data.filename === "string" ? data.filename : "";
    const changeNote = typeof data.change_note === "string" ? data.change_note : "";
    const bodyPreview = typeof data.body_preview === "string" ? data.body_preview : "";
    const isUpdate = data.is_update === true;

    const saveMut = useMutation({
        mutationFn: () => {
            const args = (data.arguments as Record<string, unknown> | undefined) ?? trace.arguments ?? {};
            return api.executeAgentAction("runbook_upsert", args, { messageId, traceIndex });
        },
        onSuccess: (res) => {
            if (res.error) {
                toast.err(String(res.error));
                return;
            }
            const nextSlug = typeof res.slug === "string" ? res.slug : slug;
            setSavedSlug(nextSlug);
            if (typeof res.updated === "string") setSavedUpdated(res.updated);
            hapticTap("success");
            toast.ok(`Saved Runbook page “${title}” to NAS`);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void qc.invalidateQueries({ queryKey: ["runbook-page", nextSlug] });
            onApproved?.();
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save Runbook update"),
    });

    const isSaved = Boolean(savedSlug) || (!isPendingInitially && data.ok === true);

    return (
        <div
            className={`space-y-2.5 rounded-2xl border p-3.5 shadow-sm ${
                isSaved
                    ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]/35"
                    : "border-[var(--accent)]/45 bg-[var(--bg-surface)]"
            }`}
        >
            <div className="flex flex-wrap items-start justify-between gap-2.5">
                <div className="flex min-w-0 items-start gap-2.5">
                    <span
                        className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl ${
                            isSaved
                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--accent-soft)] text-[var(--accent)]"
                        }`}
                    >
                        {isSaved ? <CheckCircle2 className="h-4 w-4" /> : <FileEdit className="h-4 w-4" />}
                    </span>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                                {isSaved
                                    ? `Saved to Runbook: ${title}`
                                    : isUpdate
                                      ? `Proposed Update: ${title}`
                                      : `Proposed New Page: ${title}`}
                            </span>
                            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                                {category}
                            </span>
                        </div>
                        {changeNote && (
                            <p className="mt-0.5 text-[12px] leading-snug text-[var(--text-secondary)]">
                                {changeNote}
                            </p>
                        )}
                        <div className="mt-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                            {filename || `${slug}.md`}
                            {savedUpdated ? ` · Updated ${savedUpdated}` : ""}
                        </div>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                    {isSaved ? (
                        <Link
                            to="/runbook/$slug"
                            params={{ slug }}
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                        >
                            <span>Open Page</span>
                            <ExternalLink className="h-3 w-3" />
                        </Link>
                    ) : (
                        <HapticTapButton
                            scrollSafe
                            hapticStyle="medium"
                            disabled={saveMut.isPending}
                            onClick={() => saveMut.mutate()}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                        >
                            {saveMut.isPending ? (
                                <>
                                    <Loader2 className="h-3.5 w-3.5 animate-spin" />
                                    <span>Saving…</span>
                                </>
                            ) : (
                                <>
                                    <Check className="h-3.5 w-3.5" />
                                    <span>Approve & Save to NAS</span>
                                </>
                            )}
                        </HapticTapButton>
                    )}
                </div>
            </div>

            {bodyPreview && !isSaved && (
                <div>
                    <button
                        type="button"
                        onClick={() => setPreviewOpen((v) => !v)}
                        className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                    >
                        {previewOpen ? (
                            <ChevronDown className="h-3 w-3" />
                        ) : (
                            <ChevronRight className="h-3 w-3" />
                        )}
                        <span>{previewOpen ? "Hide proposed Markdown" : "Preview proposed Markdown"}</span>
                    </button>
                    {previewOpen && (
                        <pre className="mt-1.5 max-h-56 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3 font-mono text-[11px] leading-relaxed whitespace-pre-wrap text-[var(--text-secondary)]">
                            {bodyPreview}
                        </pre>
                    )}
                </div>
            )}
        </div>
    );
}

function TelemetrySummaryCard({ data }: { data: Record<string, unknown> }) {
    const scraper = (data.scraper_health ?? {}) as Record<string, unknown>;
    const hosts = Array.isArray(data.hosts) ? (data.hosts as Array<Record<string, unknown>>) : [];
    const net = (data.network ?? {}) as Record<string, unknown>;
    const upsUnits = Array.isArray(data.ups_units) ? (data.ups_units as Array<Record<string, unknown>>) : [];
    const primaryUps = upsUnits[0];
    const up = typeof scraper.up === "number" ? scraper.up : 0;
    const total = typeof scraper.total === "number" ? scraper.total : 0;

    return (
        <Link
            to="/telemetry"
            className="group flex flex-wrap items-center justify-between gap-2.5 rounded-2xl border border-[var(--border-subtle)]/90 bg-[var(--bg-surface)] px-3.5 py-2.5 shadow-sm transition hover:border-[var(--accent)]/60"
        >
            <div className="flex flex-wrap items-center gap-3 text-[12px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <Gauge className="h-4 w-4 text-[var(--accent)]" />
                    <span>Telemetry</span>
                    {total > 0 && (
                        <span className="rounded-full bg-[var(--status-ok-bg)] px-2 py-0.5 font-mono text-[10.5px] font-semibold tabular-nums text-[var(--status-ok)]">
                            {up}/{total} UP
                        </span>
                    )}
                </span>
                {hosts.slice(0, 3).map((h, i) => (
                    <span
                        key={i}
                        className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[var(--text-muted)]"
                    >
                        <Cpu className="h-3 w-3" />
                        {String(h.host ?? "host")}{" "}
                        {typeof h.cpu_pct === "number" ? `${Math.round(h.cpu_pct)}%` : "—"}
                    </span>
                ))}
                {typeof net.wan_rx_mbps === "number" && (
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        ↓{net.wan_rx_mbps.toFixed(1)} ↑
                        {typeof net.wan_tx_mbps === "number" ? net.wan_tx_mbps.toFixed(1) : "0"} Mbps
                    </span>
                )}
                {primaryUps && (
                    <span className="inline-flex items-center gap-1 font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        <BatteryCharging className="h-3 w-3 text-[var(--status-ok)]" />
                        UPS{" "}
                        {typeof primaryUps.battery_charge_pct === "number"
                            ? `${Math.round(primaryUps.battery_charge_pct)}%`
                            : String(primaryUps.status ?? "OK")}
                    </span>
                )}
            </div>
            <span className="inline-flex shrink-0 items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)]">
                <span>Dashboard</span>
                <ExternalLink className="h-3 w-3" />
            </span>
        </Link>
    );
}

function BatchApprovePendingBar({
    pendingItems,
    messageId,
    onApproved,
}: {
    pendingItems: Array<{ trace: AiToolTrace; traceIndex: number }>;
    messageId?: string;
    onApproved?: () => void;
}) {
    const qc = useQueryClient();
    const [running, setRunning] = useState(false);
    const [doneCount, setDoneCount] = useState<number | null>(null);

    if (pendingItems.length < 2) return null;

    const handleApproveAll = async () => {
        if (running || doneCount !== null) return;
        setRunning(true);
        let okCount = 0;
        try {
            for (const { trace: tr, traceIndex } of pendingItems) {
                const r = tr.result ?? {};
                const toolName = typeof r.tool_name === "string" ? r.tool_name : tr.tool;
                const args = (r.arguments as Record<string, unknown> | undefined) ?? tr.arguments ?? {};
                const res = await api.executeAgentAction(toolName, args, { messageId, traceIndex });
                if (!res.error) okCount += 1;
            }
            setDoneCount(okCount);
            hapticTap("success");
            toast.ok(`Executed ${okCount}/${pendingItems.length} approved actions`);
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["uptime-summary"] });
            void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
            onApproved?.();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Batch execution failed");
        } finally {
            setRunning(false);
        }
    };

    return (
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/35 px-3.5 py-2">
            <span className="inline-flex items-center gap-2 text-[12px] font-semibold text-[var(--text-primary)]">
                <ListChecks className="h-4 w-4 text-[var(--accent)]" />
                <span>
                    {doneCount !== null
                        ? `Completed ${doneCount}/${pendingItems.length} planned actions`
                        : `${pendingItems.length} guarded actions ready to run`}
                </span>
            </span>
            {doneCount === null ? (
                <HapticTapButton
                    scrollSafe
                    hapticStyle="medium"
                    disabled={running}
                    onClick={() => void handleApproveAll()}
                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 active:scale-95 disabled:opacity-50"
                >
                    {running ? (
                        <>
                            <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            <span>Running all…</span>
                        </>
                    ) : (
                        <>
                            <Check className="h-3.5 w-3.5" />
                            <span>Approve All ({pendingItems.length})</span>
                        </>
                    )}
                </HapticTapButton>
            ) : (
                <span className="inline-flex items-center gap-1 font-mono text-[11px] font-semibold text-[var(--status-ok)]">
                    <CheckCircle2 className="h-3.5 w-3.5" />
                    <span>All Done</span>
                </span>
            )}
        </div>
    );
}

export const AssistantRichCards = memo(function AssistantRichCards({
    traces,
    messageId,
    dockedApprovals = false,
    onOpenMemory,
    onApproved,
}: {
    traces: AiToolTrace[];
    messageId?: string;
    dockedApprovals?: boolean;
    onOpenMemory: () => void;
    onApproved?: () => void;
}) {
    if (!traces || traces.length === 0) return null;

    const pendingItems = traces
        .map((trace, traceIndex) => ({ trace, traceIndex }))
        .filter(({ trace: tr }) => isPendingApprovalTrace(tr));
    const cards: React.ReactNode[] = [];

    traces.forEach((tr, idx) => {
        if (isRealToolError(tr) || !tr.result) return;
        const r = tr.result;

        // When the full-page docked Approval Tray handles confirmations right above the composer,
        // omit duplicate inline approval cards/buttons inside the chat thread completely.
        if (dockedApprovals && isPendingApprovalTrace(tr)) {
            return;
        }

        // Interactive Runbook Update / Proposal Card (inline when not docked; compact saved pill when already saved!)
        if (tr.tool === "runbook_upsert" || tr.tool === "propose_runbook_patch") {
            if (dockedApprovals && r.ok === true) {
                const slug = typeof r.slug === "string" && r.slug ? r.slug : "home";
                const title = typeof r.title === "string" && r.title ? r.title : slug;
                cards.push(
                    <Link
                        key={`rb-saved-${idx}`}
                        to="/runbook/$slug"
                        params={{ slug }}
                        className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)]/40 px-3 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--status-ok)]/60"
                    >
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                        <span className="truncate">Saved to Runbook: {title}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 text-[var(--status-ok)]" />
                    </Link>,
                );
                return;
            }
            if (tr.tool === "propose_runbook_patch") {
                return;
            }
            cards.push(
                <RunbookUpdateCard
                    key={`rb-upsert-${idx}`}
                    trace={tr}
                    messageId={messageId}
                    traceIndex={idx}
                    onApproved={onApproved}
                />,
            );
            return;
        }

        if (tr.status === "pending_approval") {
            const extPending = renderExtendedToolWidget(tr, idx, onOpenMemory, onApproved, messageId);
            if (extPending) cards.push(extPending);
            return;
        }

        if (tr.tool === "runbook_list" || tr.tool === "runbook_search") {
            cards.push(<RunbookPagesCard key={`rb-list-${idx}`} data={r} />);
        } else if (tr.tool === "runbook_read" && r.ok) {
            cards.push(<RunbookPageCard key={`rb-read-${idx}`} data={r} />);
        } else if (tr.tool === "telemetry_summary" && r.ok) {
            cards.push(<TelemetrySummaryCard key={`tel-${idx}`} data={r} />);
        } else if (tr.tool === "task_loop_summary") {
            // Step-by-step execution waterfall now lives quietly inside Thought disclosure & Turn Activity Graph.
            return;
        } else if (tr.tool === "list_devices") {
            cards.push(<DeviceInventoryCard key={`inv-${idx}`} data={r} />);
        } else if (tr.tool === "list_household_members") {
            cards.push(<HouseholdMembersCard key={`members-${idx}`} data={r} />);
        } else if (tr.tool === "control_hatch" && r.ok) {
            cards.push(<HatchActionCard key={`hatch-${idx}`} data={r} />);
        } else if (tr.tool === "search_camera_events") {
            const events = Array.isArray(r.events) ? (r.events as CameraEventCardData[]) : [];
            if (events.length > 0) {
                cards.push(
                    <div key={`cam-ev-${idx}`} className="space-y-1.5">
                        <div className="no-scrollbar -mx-1 flex snap-x snap-mandatory gap-2.5 overflow-x-auto px-1 pb-1 sm:mx-0 sm:grid sm:grid-cols-2 sm:overflow-visible sm:px-0">
                            {events.slice(0, 6).map((ev, eIdx) => (
                                <CameraEventCard key={`${ev.event_id ?? ev.timestamp_ms ?? eIdx}`} ev={ev} />
                            ))}
                        </div>
                    </div>,
                );
            }
        } else if (tr.tool === "analyze_camera_live") {
            cards.push(<LiveSnapshotCard key={`cam-live-${idx}`} data={r} />);
        } else if (tr.tool === "control_lights" && r.ok) {
            cards.push(<LightActionCard key={`lights-${idx}`} data={r} />);
        } else if (tr.tool === "get_climate_status") {
            const focused = Array.isArray(r.focused_sensors) ? (r.focused_sensors as RoomSensorData[]) : [];
            const sensors = Array.isArray(r.sensors) ? (r.sensors as RoomSensorData[]) : [];
            const thermos = Array.isArray(r.thermostats) ? (r.thermostats as ThermostatData[]) : [];
            const matchedMember = typeof r.matched_member === "string" ? r.matched_member : null;
            const unmatched = typeof r.unmatched_message === "string" && r.unmatched_message.length > 0;
            if (focused.length > 0) {
                cards.push(
                    <RoomSensorsStrip
                        key={`climate-focused-${idx}`}
                        sensors={focused}
                        matchedMember={matchedMember}
                    />,
                );
            } else if (!unmatched) {
                if (thermos.length > 0) {
                    cards.push(<ClimateCard key={`climate-${idx}`} thermostats={thermos} />);
                }
                if (sensors.length > 0) {
                    cards.push(<RoomSensorsStrip key={`climate-sensors-${idx}`} sensors={sensors} />);
                }
            }
        } else if (tr.tool === "get_guest_wifi") {
            cards.push(<GuestWifiQrCard key={`guest-wifi-${idx}`} data={r} />);
        } else if (tr.tool === "get_energy_and_cost" && typeof r.live_watts === "number") {
            cards.push(<EnergyCard key={`energy-${idx}`} data={r} />);
        } else if (tr.tool === "search_rss_articles") {
            const articles = Array.isArray(r.articles) ? (r.articles as Array<Record<string, unknown>>) : [];
            if (articles.length > 0) {
                cards.push(<RssStoriesCard key={`rss-${idx}`} articles={articles} />);
            }
        } else if (tr.tool === "search_house_manuals") {
            const hits = Array.isArray(r.hits) ? (r.hits as Array<Record<string, unknown>>) : [];
            if (hits.length > 0) {
                cards.push(<HouseManualsCard key={`manuals-${idx}`} hits={hits} />);
            }
        } else if (tr.tool === "control_appliance" && r.ok) {
            cards.push(<ApplianceActionCard key={`app-${idx}`} data={r} />);
        } else if (tr.tool === "get_network_status") {
            cards.push(<NetworkStatusCard key={`net-${idx}`} data={r} />);
        } else if (tr.tool === "get_daily_briefing") {
            cards.push(<DailyBriefingCard key={`brief-${idx}`} data={r} />);
        } else if (tr.tool === "get_recent_activity") {
            cards.push(<RecentActivityCard key={`act-${idx}`} data={r} />);
        } else if (tr.tool === "remember_fact" && r.saved) {
            const mem = r.memory as Record<string, unknown> | undefined;
            cards.push(
                <button
                    key={`mem-${idx}`}
                    type="button"
                    onClick={onOpenMemory}
                    className="flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/45 px-3.5 py-2.5 text-left transition hover:bg-[var(--accent-soft)]/70"
                >
                    <span className="flex min-w-0 items-center gap-2">
                        <Brain className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                        <span className="truncate text-[12.5px] font-semibold text-[var(--text-primary)]">
                            Remembered: {typeof mem?.content === "string" ? mem.content : "Saved"}
                        </span>
                    </span>
                    <span className="shrink-0 text-[11px] font-semibold text-[var(--accent)]">Manage →</span>
                </button>,
            );
        } else {
            const extCard = renderExtendedToolWidget(tr, idx, onOpenMemory, onApproved, messageId);
            if (extCard) {
                cards.push(extCard);
            }
        }
    });

    if (cards.length === 0) return null;
    return (
        <div className="space-y-2.5 pt-1">
            {!dockedApprovals && pendingItems.length >= 2 && (
                <BatchApprovePendingBar
                    pendingItems={pendingItems}
                    messageId={messageId}
                    onApproved={onApproved}
                />
            )}
            {cards}
        </div>
    );
});
