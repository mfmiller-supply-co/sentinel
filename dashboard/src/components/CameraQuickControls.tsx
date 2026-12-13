import { useEffect, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowUpRight, BellOff, Eye, EyeOff, Moon, Sparkles, Sun, Volume2, X } from "lucide-react";
import { api, type Resource } from "../api/client";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";

export const CAMERA_SNOOZE_PREF_KEY = "camera_alert_snooze";

export const QUICK_VOICE_REPLIES: Array<{ id: string; label: string; text: string }> = [
    { id: "right-there", label: "Be right there", text: "Hi! We will be right there." },
    {
        id: "leave-door",
        label: "Leave at door",
        text: "Please leave the package at the front door. Thank you!",
    },
    { id: "busy", label: "Can't come", text: "Sorry, we cannot come to the door right now." },
    { id: "no-soliciting", label: "No soliciting", text: "No thank you, we are not interested." },
];

export function useCameraSnoozeMap() {
    const qc = useQueryClient();
    const { data: snoozeRaw } = useQuery({
        queryKey: ["preference", CAMERA_SNOOZE_PREF_KEY],
        queryFn: () => api.getPreference(CAMERA_SNOOZE_PREF_KEY),
        staleTime: 30_000,
    });

    const snoozeMap: Record<string, number> = {};
    if (snoozeRaw && typeof snoozeRaw === "object") {
        for (const [k, v] of Object.entries(snoozeRaw as Record<string, unknown>)) {
            if (typeof v === "number" && Number.isFinite(v)) {
                snoozeMap[k] = v;
            }
        }
    }

    const setSnoozeMut = useMutation({
        mutationFn: (next: Record<string, number>) => api.putPreference(CAMERA_SNOOZE_PREF_KEY, next),
        onSuccess: (_res, next) => {
            qc.setQueryData(["preference", CAMERA_SNOOZE_PREF_KEY], next);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not update alert snooze");
        },
    });

    const setSnoozeForCamera = (cameraId: string, minutes: number) => {
        const next = { ...snoozeMap };
        if (minutes <= 0) {
            delete next[cameraId];
            setSnoozeMut.mutate(next);
            toast.info("Camera alerts resumed");
        } else {
            next[cameraId] = Date.now() + minutes * 60_000;
            setSnoozeMut.mutate(next);
            toast.ok(`Alerts snoozed for ${minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`}`);
        }
    };

    const setSnoozeForCameras = (cameraIds: string[], minutes: number) => {
        if (cameraIds.length === 0) return;
        const next = { ...snoozeMap };
        if (minutes <= 0) {
            for (const id of cameraIds) {
                delete next[id];
            }
            setSnoozeMut.mutate(next);
            toast.info("All camera alerts resumed");
        } else {
            const until = Date.now() + minutes * 60_000;
            for (const id of cameraIds) {
                next[id] = until;
            }
            setSnoozeMut.mutate(next);
            toast.ok(
                `Snoozed ${cameraIds.length} ${cameraIds.length === 1 ? "camera" : "cameras"} for ${
                    minutes >= 60 ? `${minutes / 60}h` : `${minutes}m`
                }`,
            );
        }
    };

    const getSnoozeRemainingMin = (cameraId: string, nowMs = Date.now()): number => {
        const until = snoozeMap[cameraId];
        if (!until || until <= nowMs) return 0;
        return Math.ceil((until - nowMs) / 60_000);
    };

    return {
        snoozeMap,
        setSnoozeForCamera,
        setSnoozeForCameras,
        getSnoozeRemainingMin,
        isSaving: setSnoozeMut.isPending,
    };
}

export function QuickVoiceReplyStrip({
    cameraId,
    cameraName,
    compact = false,
}: {
    cameraId: string;
    cameraName: string;
    compact?: boolean;
}) {
    const qc = useQueryClient();
    const [busyId, setBusyId] = useState<string | null>(null);

    const speakMut = useMutation({
        mutationFn: (reply: { id: string; text: string }) =>
            api.executeCommand({
                command_name: "camera.speak",
                resource_id: cameraId,
                input: { text: reply.text, voice: "en-US-AriaNeural" },
            }),
        onMutate: (reply) => {
            setBusyId(reply.id);
        },
        onSuccess: (_res, reply) => {
            toast.ok(`Spoke on ${cameraName}: "${reply.text}"`);
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not play quick reply");
        },
        onSettled: () => {
            setBusyId(null);
        },
    });

    return (
        <div
            className={`no-scrollbar flex items-center gap-1.5 overflow-x-auto ${
                compact ? "py-0.5" : "px-3 py-1.5 sm:px-5"
            }`}
        >
            <span className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                <Volume2 className="h-3 w-3 text-[var(--accent)]" />
                Quick Reply
            </span>
            {QUICK_VOICE_REPLIES.map((reply) => {
                const isSpeaking = busyId === reply.id;
                return (
                    <button
                        key={reply.id}
                        type="button"
                        disabled={speakMut.isPending}
                        onClick={() => speakMut.mutate(reply)}
                        className={`shrink-0 cursor-pointer rounded-full border px-3 py-1.5 text-[12px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                            isSpeaking
                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border-[var(--border-subtle)]/85 bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                        }`}
                    >
                        {isSpeaking ? "Speaking…" : reply.label}
                    </button>
                );
            })}
        </div>
    );
}

export function CameraHardwareDrawer({
    camera,
    onClose,
    mode = "sheet",
}: {
    camera: Resource;
    onClose: () => void;
    /** `"sheet"` renders a thumb-friendly portaled iOS bottom sheet on mobile and centered/anchored sheet on desktop; `"popover"` anchors inside a fullscreen player. */
    mode?: "sheet" | "popover";
}) {
    const qc = useQueryClient();
    const { setSnoozeForCamera, getSnoozeRemainingMin } = useCameraSnoozeMap();
    const st = (typeof camera.state === "object" && camera.state !== null ? camera.state : {}) as Record<
        string,
        unknown
    >;

    const irMode = typeof st.ir_led_mode === "string" ? st.ir_led_mode : "auto";
    const hdrMode = typeof st.hdr === "string" ? st.hdr : "auto";
    const statusLed = Boolean(st.status_led);
    const privacyMode = Boolean(st.privacy_mode);
    const hasSpeaker = Boolean(st.has_speaker);
    const serverVol = typeof st.speaker_volume === "number" ? st.speaker_volume : 80;
    const [volumeDraft, setVolumeDraft] = useState<number | null>(null);
    const displayVol = volumeDraft ?? serverVol;
    const snoozeMin = getSnoozeRemainingMin(camera.id);

    const swipe = useSwipeToDismiss({
        onDismiss: onClose,
        enabled: mode === "sheet",
        enableDetents: false,
        mobileOnly: false,
    });

    useEffect(() => {
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [onClose]);

    const cmdMut = useMutation({
        mutationFn: (payload: { command_name: string; input: Record<string, unknown>; label: string }) =>
            api
                .executeCommand({
                    command_name: payload.command_name,
                    resource_id: camera.id,
                    input: payload.input,
                })
                .then(() => payload.label),
        onSuccess: (label) => {
            toast.ok(`${camera.name}: ${label}`);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Camera setting failed");
        },
    });

    const controlsBody = (
        <div className="space-y-3.5 text-[var(--text-primary)]">
            {/* Snooze Alerts — surfaced FIRST since it's the #1 everyday action */}
            <div className="space-y-1.5">
                <div className="flex items-center justify-between text-[11.5px]">
                    <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                        <BellOff className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Snooze Alerts
                    </span>
                    {snoozeMin > 0 && (
                        <span className="font-mono text-[11px] font-semibold text-[var(--status-warn)]">
                            {snoozeMin}m left
                        </span>
                    )}
                </div>
                <div className="grid grid-cols-5 gap-1 rounded-xl bg-[var(--bg-canvas)]/75 p-1">
                    {(
                        [
                            { mins: 0, label: "Off" },
                            { mins: 15, label: "15m" },
                            { mins: 30, label: "30m" },
                            { mins: 60, label: "1h" },
                            { mins: 240, label: "4h" },
                        ] as const
                    ).map((opt) => {
                        const active =
                            opt.mins === 0
                                ? snoozeMin === 0
                                : snoozeMin > 0 && Math.abs(snoozeMin - opt.mins) <= 10;
                        return (
                            <button
                                key={opt.mins}
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setSnoozeForCamera(camera.id, opt.mins);
                                }}
                                className={`h-8 cursor-pointer rounded-lg text-[11.5px] font-semibold transition active:scale-95 ${
                                    active
                                        ? opt.mins === 0
                                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                            : "bg-[var(--status-warn-bg)] text-[var(--status-warn)] ring-1 ring-[var(--status-warn)]/45"
                                        : "text-[var(--text-secondary)] hover:bg-[var(--accent-soft)] hover:text-[var(--accent)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        );
                    })}
                </div>
            </div>

            {/* Night Vision IR */}
            <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                    <Moon className="h-3.5 w-3.5 text-[var(--accent)]" />
                    Night Vision IR
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-canvas)]/75 p-1">
                    {(
                        [
                            { id: "auto", label: "Auto" },
                            { id: "on", label: "On" },
                            { id: "off", label: "Off" },
                        ] as const
                    ).map((opt) => (
                        <button
                            key={opt.id}
                            type="button"
                            disabled={cmdMut.isPending}
                            onClick={() => {
                                hapticTap("light");
                                cmdMut.mutate({
                                    command_name: "camera.set_ir_mode",
                                    input: { mode: opt.id },
                                    label: `Night Vision ${opt.label}`,
                                });
                            }}
                            className={`h-8 cursor-pointer rounded-lg text-[12px] font-semibold transition ${
                                irMode === opt.id
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* HDR */}
            <div className="space-y-1.5">
                <div className="flex items-center gap-1.5 text-[11.5px] font-medium text-[var(--text-secondary)]">
                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                    HDR Exposure
                </div>
                <div className="grid grid-cols-3 gap-1 rounded-xl bg-[var(--bg-canvas)]/75 p-1">
                    {(
                        [
                            { id: "auto", label: "Auto" },
                            { id: "normal", label: "On" },
                            { id: "off", label: "Off" },
                        ] as const
                    ).map((opt) => (
                        <button
                            key={opt.id}
                            type="button"
                            disabled={cmdMut.isPending}
                            onClick={() => {
                                hapticTap("light");
                                cmdMut.mutate({
                                    command_name: "camera.set_hdr",
                                    input: { mode: opt.id },
                                    label: `HDR ${opt.label}`,
                                });
                            }}
                            className={`h-8 cursor-pointer rounded-lg text-[12px] font-semibold transition ${
                                hdrMode === opt.id
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {opt.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Status LED & Privacy Mode */}
            <div className="grid grid-cols-2 gap-2">
                <button
                    type="button"
                    disabled={cmdMut.isPending}
                    onClick={() => {
                        hapticTap("light");
                        cmdMut.mutate({
                            command_name: "camera.set_status_led",
                            input: { enabled: !statusLed },
                            label: `Status LED ${!statusLed ? "On" : "Off"}`,
                        });
                    }}
                    className={`flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-[12px] font-semibold transition active:scale-95 ${
                        statusLed
                            ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    }`}
                >
                    <Sun className="h-3.5 w-3.5" />
                    LED {statusLed ? "On" : "Off"}
                </button>
                <button
                    type="button"
                    disabled={cmdMut.isPending}
                    onClick={() => {
                        hapticTap("medium");
                        cmdMut.mutate({
                            command_name: "camera.set_privacy",
                            input: { enabled: !privacyMode },
                            label: `Privacy Mode ${!privacyMode ? "Enabled" : "Disabled"}`,
                        });
                    }}
                    className={`flex h-10 cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-[12px] font-semibold transition active:scale-95 ${
                        privacyMode
                            ? "border-[var(--status-warn)]/60 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                    }`}
                >
                    {privacyMode ? <EyeOff className="h-3.5 w-3.5" /> : <Eye className="h-3.5 w-3.5" />}
                    Privacy {privacyMode ? "On" : "Off"}
                </button>
            </div>

            {/* Speaker Volume */}
            {hasSpeaker && (
                <div className="space-y-1.5">
                    <div className="flex items-center justify-between text-[11.5px]">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                            <Volume2 className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Speaker Volume
                        </span>
                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                            {displayVol}%
                        </span>
                    </div>
                    <input
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        value={displayVol}
                        onChange={(e) => setVolumeDraft(Number(e.target.value))}
                        onPointerUp={() => {
                            if (volumeDraft !== null) {
                                cmdMut.mutate({
                                    command_name: "camera.set_speaker_volume",
                                    input: { volume: volumeDraft },
                                    label: `Speaker ${volumeDraft}%`,
                                });
                                setVolumeDraft(null);
                            }
                        }}
                        className="w-full accent-[var(--accent)]"
                    />
                </div>
            )}

            <div className="flex items-center justify-end border-t border-[var(--border-subtle)]/70 pt-2.5">
                <Link
                    to="/resources/$resourceId"
                    params={{ resourceId: camera.id }}
                    onClick={onClose}
                    className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--accent)] hover:underline"
                >
                    <span>Full Device Settings</span>
                    <ArrowUpRight className="h-3.5 w-3.5" />
                </Link>
            </div>
        </div>
    );

    if (mode === "popover") {
        return (
            <div className="sentinel-elevated-panel absolute top-3 right-3 z-40 w-[min(92vw,340px)] space-y-3.5 rounded-2xl p-4 text-[var(--text-primary)]">
                <div className="flex items-center justify-between gap-2">
                    <div>
                        <div className="text-[13.5px] font-semibold">Camera Controls</div>
                        <div className="text-[11px] text-[var(--text-muted)]">{camera.name}</div>
                    </div>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close camera controls"
                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                </div>
                {controlsBody}
            </div>
        );
    }

    const sheetContent = (
        <div
            className="fixed inset-0 z-[85]"
            role="dialog"
            aria-modal="true"
            aria-label={`Camera controls for ${camera.name}`}
        >
            <div
                ref={swipe.overlayRef}
                className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                onClick={swipe.dismissAnimated}
                aria-hidden="true"
            />
            <div
                ref={swipe.sheetRef}
                className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 mx-auto flex max-h-[85dvh] w-full max-w-[480px] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
            >
                <div
                    ref={swipe.handleRef}
                    style={{ touchAction: "none" }}
                    className="shrink-0 cursor-grab select-none"
                >
                    <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
                        <span className="h-1.5 w-10 rounded-full bg-[var(--border-strong)]" />
                    </div>
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 px-5 py-2.5">
                        <div className="min-w-0">
                            <div className="truncate text-[15.5px] font-semibold text-[var(--text-primary)]">
                                {camera.name}
                            </div>
                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                Alerts, Night Vision &amp; Privacy
                            </div>
                        </div>
                        <button
                            type="button"
                            onClick={swipe.dismissAnimated}
                            aria-label="Close camera controls"
                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)] active:scale-95"
                        >
                            <X className="h-4.5 w-4.5" />
                        </button>
                    </div>
                </div>
                <div ref={swipe.bodyRef} className="min-h-0 flex-1 overflow-y-auto px-5 pt-4 pb-6">
                    {controlsBody}
                </div>
            </div>
        </div>
    );

    if (typeof document === "undefined") return sheetContent;
    return createPortal(sheetContent, document.body);
}
