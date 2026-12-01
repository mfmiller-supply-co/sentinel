import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    BookmarkPlus,
    Clock,
    MessageSquare,
    Mic,
    Radio,
    RotateCcw,
    Send,
    Square,
    Trash2,
    Volume2,
} from "lucide-react";
import { api, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { DeviceSchedulePanel } from "./DeviceSchedulePanel";
import { Button, ModalDialog } from "./ui";

export interface DoorbellLcdState {
    type?: string | null;
    text?: string | null;
    reset_at?: number | null;
}

const DURATION_OPTIONS = [
    { label: "Until cleared", minutes: 0 },
    { label: "15m", minutes: 15 },
    { label: "30m", minutes: 30 },
    { label: "1h", minutes: 60 },
    { label: "2h", minutes: 120 },
    { label: "8h", minutes: 480 },
] as const;

const VOICE_OPTIONS = [
    { id: "en-US-AndrewNeural", label: "Andrew" },
    { id: "en-US-AriaNeural", label: "Aria" },
    { id: "en-US-GuyNeural", label: "Guy" },
    { id: "en-US-JennyNeural", label: "Jenny" },
    { id: "en-US-EmmaNeural", label: "Emma" },
] as const;

const DEFAULT_LCD_TEMPLATES = ["Be right there!", "Leave by side door", "Baby sleeping", "Back in 10 mins"];

const DEFAULT_VOICE_TEMPLATES = [
    "Hi! We will be right there.",
    "Please leave the package at the door. Thank you!",
    "No soliciting please. Have a great day.",
    "Coming down right now!",
];

export function readDoorbellLcd(cam: Resource): DoorbellLcdState | null {
    const st = (cam.state ?? {}) as Record<string, unknown>;
    const raw = st.lcd_message;
    if (!raw || typeof raw !== "object") return null;
    const obj = raw as Record<string, unknown>;
    const type = typeof obj.type === "string" && obj.type.length > 0 ? obj.type : null;
    const text = typeof obj.text === "string" && obj.text.length > 0 ? obj.text : null;
    const reset_at = typeof obj.reset_at === "number" && Number.isFinite(obj.reset_at) ? obj.reset_at : null;
    if (!type && !text) return null;
    return { type, text, reset_at };
}

export function formatLcdSummary(lcd: DoorbellLcdState | null): string | null {
    if (!lcd) return null;
    if (lcd.text) return lcd.text;
    switch (lcd.type?.toUpperCase()) {
        case "LEAVE_PACKAGE_AT_DOOR":
            return "Leave package at door";
        case "DO_NOT_DISTURB":
            return "Do not disturb";
        case "WELCOME":
            return "Welcome";
        default:
            return lcd.type ?? null;
    }
}

export function formatRemainingTime(resetAtMs: number | null | undefined, nowMs: number): string | null {
    if (!resetAtMs || resetAtMs <= nowMs) return null;
    const mins = Math.max(1, Math.round((resetAtMs - nowMs) / 60_000));
    if (mins < 60) return `${mins}m left`;
    const hours = Math.floor(mins / 60);
    const rem = mins % 60;
    return rem > 0 ? `${hours}h ${rem}m left` : `${hours}h left`;
}

export function resourceSupportsMessages(cam: Resource): boolean {
    if ((cam.kind as string) === "doorbell") return true;
    const st = (cam.state ?? {}) as Record<string, unknown>;
    if (st.has_lcd_screen === true || st.has_speaker === true) return true;
    return cam.capabilities.some(
        (c) => (c.kind as string) === "doorbell" || (c.kind as string) === "two_way_audio",
    );
}

function blobToBase64(blob: Blob): Promise<string> {
    return new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onloadend = () => {
            const result = typeof reader.result === "string" ? reader.result : "";
            const comma = result.indexOf(",");
            resolve(comma >= 0 ? result.slice(comma + 1) : result);
        };
        reader.onerror = () => reject(new Error("Failed to read audio recording"));
        reader.readAsDataURL(blob);
    });
}

export function DoorbellMessageSheet({
    open,
    onOpenChange,
    doorbells,
    initialTargetId,
    initialTab = "screen",
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    doorbells: Resource[];
    initialTargetId?: string;
    initialTab?: "screen" | "voice" | "timers";
}) {
    const instanceKey = `${open ? "1" : "0"}-${initialTargetId ?? "default"}-${initialTab}`;
    return (
        <DoorbellMessageSheetBody
            key={instanceKey}
            open={open}
            onOpenChange={onOpenChange}
            doorbells={doorbells}
            initialTargetId={initialTargetId}
            initialTab={initialTab}
        />
    );
}

function DoorbellMessageSheetBody({
    open,
    onOpenChange,
    doorbells,
    initialTargetId,
    initialTab = "screen",
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    doorbells: Resource[];
    initialTargetId?: string;
    initialTab?: "screen" | "voice" | "timers";
}) {
    const qc = useQueryClient();
    const [tab, setTab] = useState<"screen" | "voice" | "timers">(initialTab);
    const [targetId, setTargetId] = useState<string>(initialTargetId ?? doorbells[0]?.id ?? "all");
    const [customText, setCustomText] = useState("");
    const [durationMinutes, setDurationMinutes] = useState<number>(60);
    const [voiceText, setVoiceText] = useState("");
    const [voiceId, setVoiceId] = useState<string>(VOICE_OPTIONS[0].id);
    const [recording, setRecording] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());
    const [volDraft, setVolDraft] = useState<number | null>(null);
    const recorderRef = useRef<MediaRecorder | null>(null);
    const chunksRef = useRef<Blob[]>([]);

    useEffect(() => {
        if (!open) return;
        const id = window.setInterval(() => setNowMs(Date.now()), 30_000);
        return () => window.clearInterval(id);
    }, [open]);

    const { data: lcdPref } = useQuery({
        queryKey: ["preference", "doorbell_lcd_templates"],
        queryFn: () => api.getPreference("doorbell_lcd_templates") as Promise<{ items?: string[] }>,
        enabled: open,
        staleTime: 60_000,
    });

    const { data: voicePref } = useQuery({
        queryKey: ["preference", "doorbell_voice_templates"],
        queryFn: () => api.getPreference("doorbell_voice_templates") as Promise<{ items?: string[] }>,
        enabled: open,
        staleTime: 60_000,
    });

    const saveLcdTemplatesMut = useMutation({
        mutationFn: (items: string[]) => api.putPreference("doorbell_lcd_templates", { items }),
        onSuccess: (_data, items) => {
            qc.setQueryData(["preference", "doorbell_lcd_templates"], { items });
        },
    });

    const saveVoiceTemplatesMut = useMutation({
        mutationFn: (items: string[]) => api.putPreference("doorbell_voice_templates", { items }),
        onSuccess: (_data, items) => {
            qc.setQueryData(["preference", "doorbell_voice_templates"], { items });
        },
    });

    const nvrTemplates = useMemo(() => {
        const set = new Set<string>();
        for (const db of doorbells) {
            const st = (db.state ?? {}) as Record<string, unknown>;
            if (Array.isArray(st.saved_lcd_messages)) {
                for (const m of st.saved_lcd_messages) {
                    if (typeof m === "string" && m.trim().length > 0) set.add(m.trim());
                }
            }
        }
        return Array.from(set);
    }, [doorbells]);

    const savedLcdTemplates = useMemo(() => {
        const stored = Array.isArray(lcdPref?.items) ? lcdPref.items : DEFAULT_LCD_TEMPLATES;
        const merged = new Set<string>([...stored, ...nvrTemplates]);
        return Array.from(merged);
    }, [lcdPref, nvrTemplates]);

    const savedVoiceTemplates = useMemo(() => {
        return Array.isArray(voicePref?.items) ? voicePref.items : DEFAULT_VOICE_TEMPLATES;
    }, [voicePref]);

    const selectedTargets = useMemo(() => {
        if (targetId === "all") return doorbells;
        const found = doorbells.find((d) => d.id === targetId);
        return found ? [found] : doorbells.slice(0, 1);
    }, [doorbells, targetId]);

    const primaryTarget = selectedTargets[0] ?? null;
    const primaryLcd = primaryTarget ? readDoorbellLcd(primaryTarget) : null;
    const primaryLcdText = formatLcdSummary(primaryLcd);
    const primaryRemaining = formatRemainingTime(primaryLcd?.reset_at, nowMs);
    const primaryVolume = (() => {
        const st = (primaryTarget?.state ?? {}) as Record<string, unknown>;
        return typeof st.speaker_volume === "number" ? st.speaker_volume : 80;
    })();
    const displayedVolume = volDraft ?? primaryVolume;

    const lcdMut = useMutation({
        mutationFn: async (payload: { message_type: string; text?: string; duration_minutes?: number }) => {
            const targets = selectedTargets;
            if (targets.length === 0) throw new Error("No doorbell selected");
            await Promise.all(
                targets.map((t) =>
                    api.executeCommand({
                        command_name: "camera.set_lcd_message",
                        resource_id: t.id,
                        input: {
                            message_type: payload.message_type,
                            text: payload.text,
                            duration_minutes: payload.duration_minutes ?? 0,
                        },
                    }),
                ),
            );
            return targets.length;
        },
        onSuccess: (count, vars) => {
            const label =
                vars.message_type === "RESET"
                    ? "Screen reset"
                    : `Displayed on ${count === 1 ? (primaryTarget?.name ?? "doorbell") : `all ${count} doorbells`}`;
            toast.ok(label);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to update doorbell screen");
        },
    });

    const speakMut = useMutation({
        mutationFn: async (payload: {
            text?: string;
            voice?: string;
            audio_base64?: string;
            audio_mime?: string;
            volume?: number;
        }) => {
            const targets = selectedTargets;
            if (targets.length === 0) throw new Error("No speaker camera selected");
            await Promise.all(
                targets.map((t) =>
                    api.executeCommand({
                        command_name: "camera.speak",
                        resource_id: t.id,
                        input: payload,
                    }),
                ),
            );
            return targets.length;
        },
        onSuccess: (count) => {
            toast.ok(
                `Played on ${count === 1 ? (primaryTarget?.name ?? "doorbell") : `all ${count} doorbells`}`,
            );
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to play voice message");
        },
    });

    const volumeMut = useMutation({
        mutationFn: async (volume: number) => {
            await Promise.all(
                selectedTargets.map((t) =>
                    api.executeCommand({
                        command_name: "camera.set_speaker_volume",
                        resource_id: t.id,
                        input: { volume },
                    }),
                ),
            );
        },
        onSuccess: () => {
            setVolDraft(null);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            setVolDraft(null);
            toast.err(err instanceof Error ? err.message : "Failed to set volume");
        },
    });

    const handleSendCustomLcd = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = customText.trim().slice(0, 30);
        if (!trimmed) return;
        lcdMut.mutate({
            message_type: "CUSTOM_MESSAGE",
            text: trimmed,
            duration_minutes: durationMinutes,
        });
    };

    const handleSaveLcdTemplate = () => {
        const trimmed = customText.trim().slice(0, 30);
        if (!trimmed) return;
        const base = Array.isArray(lcdPref?.items) ? lcdPref.items : DEFAULT_LCD_TEMPLATES;
        if (base.includes(trimmed)) {
            toast.info("Already saved");
            return;
        }
        saveLcdTemplatesMut.mutate([trimmed, ...base]);
        toast.ok("Saved screen message");
    };

    const handleDeleteLcdTemplate = (text: string) => {
        const base = Array.isArray(lcdPref?.items) ? lcdPref.items : DEFAULT_LCD_TEMPLATES;
        saveLcdTemplatesMut.mutate(base.filter((item) => item !== text));
    };

    const handleSpeakCustom = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = voiceText.trim();
        if (!trimmed) return;
        speakMut.mutate({
            text: trimmed,
            voice: voiceId,
            volume: displayedVolume,
        });
    };

    const handleSaveVoiceTemplate = () => {
        const trimmed = voiceText.trim();
        if (!trimmed) return;
        if (savedVoiceTemplates.includes(trimmed)) {
            toast.info("Already saved");
            return;
        }
        saveVoiceTemplatesMut.mutate([trimmed, ...savedVoiceTemplates]);
        toast.ok("Saved voice phrase");
    };

    const handleDeleteVoiceTemplate = (phrase: string) => {
        saveVoiceTemplatesMut.mutate(savedVoiceTemplates.filter((item) => item !== phrase));
    };

    const canRecordMic =
        typeof window !== "undefined" &&
        window.isSecureContext &&
        typeof navigator !== "undefined" &&
        Boolean(navigator.mediaDevices?.getUserMedia) &&
        typeof MediaRecorder !== "undefined";

    const toggleRecording = async () => {
        if (recording) {
            recorderRef.current?.stop();
            setRecording(false);
            return;
        }
        if (!canRecordMic) {
            toast.err("Live microphone requires HTTPS — use voice announcements below anytime.");
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
            const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
                ? "audio/webm;codecs=opus"
                : MediaRecorder.isTypeSupported("audio/mp4")
                  ? "audio/mp4"
                  : "";
            const recorder = mimeType ? new MediaRecorder(stream, { mimeType }) : new MediaRecorder(stream);
            chunksRef.current = [];
            recorder.ondataavailable = (ev) => {
                if (ev.data.size > 0) chunksRef.current.push(ev.data);
            };
            recorder.onstop = () => {
                for (const track of stream.getTracks()) track.stop();
                const blob = new Blob(chunksRef.current, { type: recorder.mimeType || "audio/webm" });
                void blobToBase64(blob).then((b64) => {
                    if (b64.length > 0) {
                        speakMut.mutate({
                            audio_base64: b64,
                            audio_mime: blob.type || "audio/webm",
                            volume: displayedVolume,
                        });
                    }
                });
            };
            recorderRef.current = recorder;
            recorder.start();
            setRecording(true);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Microphone access denied");
        }
    };

    return (
        <ModalDialog
            open={open}
            onOpenChange={(next) => {
                if (!next && recording) {
                    recorderRef.current?.stop();
                    setRecording(false);
                }
                onOpenChange(next);
            }}
            title="Doorbell Messages"
            size="md"
        >
            <div className="space-y-4">
                {/* Target Selector: Single Doorbell or Broadcast All */}
                {doorbells.length > 1 && (
                    <div className="flex flex-wrap gap-1.5">
                        {doorbells.map((db) => {
                            const active = targetId === db.id;
                            return (
                                <button
                                    key={db.id}
                                    type="button"
                                    onClick={() => {
                                        setTargetId(db.id);
                                        setVolDraft(null);
                                    }}
                                    className={`min-h-[36px] cursor-pointer rounded-full border px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {db.name}
                                </button>
                            );
                        })}
                        <button
                            type="button"
                            onClick={() => {
                                setTargetId("all");
                                setVolDraft(null);
                            }}
                            className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                                targetId === "all"
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Radio className="h-3.5 w-3.5" />
                            All ({doorbells.length})
                        </button>
                    </div>
                )}

                {/* Segmented Tabs: Screen · Voice · Timers */}
                <div className="grid grid-cols-3 gap-1 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-1">
                    {(
                        [
                            { id: "screen", label: "Screen", Icon: MessageSquare },
                            { id: "voice", label: "Voice", Icon: Volume2 },
                            { id: "timers", label: "Timers", Icon: Clock },
                        ] as const
                    ).map(({ id, label, Icon }) => (
                        <button
                            key={id}
                            type="button"
                            onClick={() => setTab(id)}
                            className={`inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl text-[13px] font-semibold transition ${
                                tab === id
                                    ? "sentinel-nav-pill-active"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Icon className="h-3.5 w-3.5" />
                            {label}
                        </button>
                    ))}
                </div>

                {/* ── TAB 1: DOORBELL LCD SCREEN ── */}
                {tab === "screen" && (
                    <div className="space-y-4">
                        {/* Live Doorbell OLED Screen Preview */}
                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--border-strong)]/65 bg-[var(--bg-terminal)] px-4 py-3.5 text-[var(--text-primary)] shadow-[inset_0_1px_0_rgba(255,255,255,0.05)]">
                            <div className="min-w-0">
                                <div className="flex items-center gap-1.5 text-[11px] font-medium text-[var(--text-muted)]">
                                    <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-ok)] shadow-[0_0_6px_var(--status-ok)]" />
                                    <span className="truncate">
                                        {targetId === "all"
                                            ? `Broadcast to all ${doorbells.length} doorbells`
                                            : `${primaryTarget?.name ?? "Doorbell"} screen`}
                                    </span>
                                </div>
                                <div className="mt-1 truncate font-mono text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                    {primaryLcdText ?? "Welcome"}
                                </div>
                                {primaryRemaining && (
                                    <div className="mt-0.5 text-[11px] font-medium text-[var(--accent)]">
                                        Auto-resets · {primaryRemaining}
                                    </div>
                                )}
                            </div>
                            <button
                                type="button"
                                disabled={lcdMut.isPending}
                                onClick={() => lcdMut.mutate({ message_type: "RESET" })}
                                className="inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] px-3 text-[12px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:bg-[var(--accent-soft)] hover:text-[var(--accent)] active:scale-95 disabled:opacity-45"
                            >
                                <RotateCcw className="h-3.5 w-3.5" />
                                Reset
                            </button>
                        </div>

                        {/* Duration Picker */}
                        <div className="space-y-1.5">
                            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                                Display duration
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {DURATION_OPTIONS.map((opt) => (
                                    <button
                                        key={opt.minutes}
                                        type="button"
                                        onClick={() => setDurationMinutes(opt.minutes)}
                                        className={`min-h-[34px] cursor-pointer rounded-full border px-3 text-[12px] font-medium transition active:scale-95 ${
                                            durationMinutes === opt.minutes
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                        </div>

                        {/* Built-in Protect Presets */}
                        <div className="grid grid-cols-3 gap-2">
                            {(
                                [
                                    { type: "RESET", label: "Welcome" },
                                    { type: "LEAVE_PACKAGE_AT_DOOR", label: "Leave Package" },
                                    { type: "DO_NOT_DISTURB", label: "Do Not Disturb" },
                                ] as const
                            ).map((preset) => {
                                const isCurrent =
                                    targetId !== "all" &&
                                    (primaryLcdText ?? "Welcome").toLowerCase() ===
                                        preset.label.toLowerCase();
                                return (
                                    <button
                                        key={preset.type}
                                        type="button"
                                        disabled={lcdMut.isPending}
                                        onClick={() =>
                                            lcdMut.mutate({
                                                message_type: preset.type,
                                                duration_minutes: durationMinutes,
                                            })
                                        }
                                        className={`min-h-[44px] cursor-pointer rounded-2xl border px-2.5 text-[12.5px] font-semibold transition active:scale-[0.97] disabled:opacity-50 ${
                                            isCurrent
                                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                                        }`}
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Custom Message Composer */}
                        <form onSubmit={handleSendCustomLcd} className="space-y-2.5">
                            <div className="flex items-center justify-between text-[12px]">
                                <label
                                    htmlFor="doorbell-lcd-input"
                                    className="font-medium text-[var(--text-secondary)]"
                                >
                                    Custom message
                                </label>
                                <span
                                    className={`font-mono text-[11px] ${
                                        customText.length >= 28
                                            ? "text-[var(--status-warn)]"
                                            : "text-[var(--text-muted)]"
                                    }`}
                                >
                                    {customText.length}/30
                                </span>
                            </div>
                            <div className="flex gap-2">
                                <input
                                    id="doorbell-lcd-input"
                                    type="text"
                                    maxLength={30}
                                    value={customText}
                                    onChange={(e) => setCustomText(e.target.value)}
                                    placeholder="e.g. Leave package by garage"
                                    className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    title="Save as template"
                                    disabled={!customText.trim()}
                                    onClick={handleSaveLcdTemplate}
                                >
                                    <BookmarkPlus className="h-4 w-4" />
                                </Button>
                                <Button
                                    type="submit"
                                    variant="primary"
                                    size="sm"
                                    disabled={lcdMut.isPending || !customText.trim()}
                                >
                                    <Send className="h-3.5 w-3.5" />
                                    Show
                                </Button>
                            </div>
                        </form>

                        {/* Saved Templates */}
                        {savedLcdTemplates.length > 0 && (
                            <div className="space-y-2">
                                <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                                    Saved messages
                                </div>
                                <div className="flex flex-wrap gap-2">
                                    {savedLcdTemplates.map((msg) => (
                                        <div
                                            key={msg}
                                            className="inline-flex items-center overflow-hidden rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] transition hover:border-[var(--border-strong)]"
                                        >
                                            <button
                                                type="button"
                                                disabled={lcdMut.isPending}
                                                onClick={() =>
                                                    lcdMut.mutate({
                                                        message_type: "CUSTOM_MESSAGE",
                                                        text: msg,
                                                        duration_minutes: durationMinutes,
                                                    })
                                                }
                                                className="min-h-[36px] cursor-pointer px-3.5 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.98]"
                                            >
                                                {msg}
                                            </button>
                                            {!nvrTemplates.includes(msg) && (
                                                <button
                                                    type="button"
                                                    aria-label={`Remove ${msg}`}
                                                    onClick={() => handleDeleteLcdTemplate(msg)}
                                                    className="flex h-9 w-8 cursor-pointer items-center justify-center text-[var(--text-muted)] transition hover:text-[var(--status-err)]"
                                                >
                                                    <Trash2 className="h-3 w-3" />
                                                </button>
                                            )}
                                        </div>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* ── TAB 2: DOORBELL SPEAKER & VOICE ANNOUNCEMENTS ── */}
                {tab === "voice" && (
                    <div className="space-y-4">
                        {/* Speaker Volume */}
                        <div className="rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/70 px-4 py-3">
                            <div className="flex items-center justify-between text-[12.5px]">
                                <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                                    <Volume2 className="h-4 w-4 text-[var(--accent)]" />
                                    Speaker Volume
                                </span>
                                <span className="font-mono font-semibold text-[var(--accent)]">
                                    {displayedVolume}%
                                </span>
                            </div>
                            <input
                                type="range"
                                min={0}
                                max={100}
                                step={5}
                                value={displayedVolume}
                                onChange={(e) => setVolDraft(Number(e.target.value))}
                                onPointerUp={(e) =>
                                    volumeMut.mutate(Number((e.target as HTMLInputElement).value))
                                }
                                onKeyUp={(e) =>
                                    volumeMut.mutate(Number((e.target as HTMLInputElement).value))
                                }
                                className="mt-2 w-full accent-[var(--accent)]"
                            />
                        </div>

                        {/* Quick Voice Announcements */}
                        <div className="space-y-2">
                            <div className="text-[12px] font-medium text-[var(--text-secondary)]">
                                Quick announcements
                            </div>
                            <div className="space-y-1.5">
                                {savedVoiceTemplates.map((phrase) => (
                                    <div
                                        key={phrase}
                                        className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/75 px-3.5 py-2.5 transition hover:border-[var(--border-strong)]"
                                    >
                                        <button
                                            type="button"
                                            disabled={speakMut.isPending}
                                            onClick={() =>
                                                speakMut.mutate({
                                                    text: phrase,
                                                    voice: voiceId,
                                                    volume: displayedVolume,
                                                })
                                            }
                                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left text-[13.5px] font-medium text-[var(--text-primary)] hover:text-[var(--accent)] disabled:opacity-50"
                                        >
                                            <Volume2 className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate">{phrase}</span>
                                        </button>
                                        <button
                                            type="button"
                                            aria-label={`Remove ${phrase}`}
                                            onClick={() => handleDeleteVoiceTemplate(phrase)}
                                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        </div>

                        {/* Custom Spoken Announcement */}
                        <form onSubmit={handleSpeakCustom} className="space-y-2.5">
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <label
                                    htmlFor="doorbell-voice-input"
                                    className="text-[12px] font-medium text-[var(--text-secondary)]"
                                >
                                    Say anything
                                </label>
                                <div className="flex flex-wrap gap-1">
                                    {VOICE_OPTIONS.map((v) => (
                                        <button
                                            key={v.id}
                                            type="button"
                                            onClick={() => setVoiceId(v.id)}
                                            className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-semibold transition ${
                                                voiceId === v.id
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {v.label}
                                        </button>
                                    ))}
                                </div>
                            </div>
                            <textarea
                                id="doorbell-voice-input"
                                rows={2}
                                maxLength={500}
                                value={voiceText}
                                onChange={(e) => setVoiceText(e.target.value)}
                                placeholder="Type what you want the doorbell to say out loud…"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <div className="flex items-center justify-between gap-2">
                                <Button
                                    type="button"
                                    variant="secondary"
                                    size="sm"
                                    disabled={!voiceText.trim()}
                                    onClick={handleSaveVoiceTemplate}
                                >
                                    <BookmarkPlus className="h-3.5 w-3.5" />
                                    Save Phrase
                                </Button>
                                <Button
                                    type="submit"
                                    variant="primary"
                                    size="sm"
                                    disabled={speakMut.isPending || !voiceText.trim()}
                                >
                                    <Volume2 className="h-3.5 w-3.5" />
                                    {speakMut.isPending ? "Speaking…" : "Speak Now"}
                                </Button>
                            </div>
                        </form>

                        {/* Live Mic Recording (works over HTTPS / localhost) */}
                        <div className="border-t border-[var(--border-subtle)]/70 pt-3">
                            {canRecordMic ? (
                                <button
                                    type="button"
                                    disabled={speakMut.isPending}
                                    onClick={() => void toggleRecording()}
                                    className={`flex min-h-[46px] w-full cursor-pointer items-center justify-center gap-2 rounded-2xl border text-[14px] font-semibold transition active:scale-[0.98] ${
                                        recording
                                            ? "border-[var(--status-err)] bg-[var(--status-err)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)] text-[var(--text-primary)] hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)]"
                                    }`}
                                >
                                    {recording ? (
                                        <>
                                            <Square className="h-4 w-4 fill-current" />
                                            Tap to Stop &amp; Send Voice
                                        </>
                                    ) : (
                                        <>
                                            <Mic className="h-4 w-4 text-[var(--accent)]" />
                                            Record Voice Message
                                        </>
                                    )}
                                </button>
                            ) : (
                                <p className="text-center text-[12px] text-[var(--text-muted)]">
                                    Live microphone recording requires HTTPS — neural voice announcements
                                    above work anytime.
                                </p>
                            )}
                        </div>
                    </div>
                )}

                {/* ── TAB 3: SCHEDULED DOORBELL MESSAGES ── */}
                {tab === "timers" && (
                    <DeviceSchedulePanel
                        domain="doorbells"
                        targets={doorbells}
                        defaultTargetId={primaryTarget?.id}
                        singleTarget={targetId !== "all" && doorbells.length === 1}
                    />
                )}
            </div>
        </ModalDialog>
    );
}
