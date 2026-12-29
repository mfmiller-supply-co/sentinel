import { lazy, Suspense, useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { useNavigate } from "@tanstack/react-router";
import {
    ArrowUp,
    ArrowUpRight,
    Check,
    ChevronRight,
    Moon,
    Pause,
    Play,
    RotateCcw,
    ShieldAlert,
    Sparkles,
    Square,
    X,
} from "lucide-react";
import { api, type AiToolTrace, type Resource, type VisionEventMatchView } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { AgentThoughtTimeline, SmoothStreamingReply } from "./AgentThoughtTimeline";
import { asBool, asNum, asState } from "./LightControls";

const AssistantRichCards = lazy(() =>
    import("./AssistantRichCards").then((m) => ({ default: m.AssistantRichCards })),
);

function renderInlineFormattedText(raw: string): ReactNode[] {
    const out: ReactNode[] = [];
    const rx = /`([^`]+)`|\*\*((?:(?!\*\*).)+?)\*\*/g;
    let last = 0;
    let m: RegExpExecArray | null = rx.exec(raw);
    let idx = 0;
    while (m !== null) {
        if (m.index > last) out.push(raw.slice(last, m.index));
        if (m[1] !== undefined) {
            out.push(
                <code
                    key={`c-${idx++}`}
                    className="rounded border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/80 px-1 py-0.5 font-mono text-[0.86em] text-[var(--text-primary)]"
                >
                    {m[1]}
                </code>,
            );
        } else if (m[2] !== undefined) {
            out.push(
                <strong key={`b-${idx++}`} className="font-semibold text-[var(--text-primary)]">
                    {m[2]}
                </strong>,
            );
        }
        last = m.index + m[0].length;
        m = rx.exec(raw);
    }
    if (last < raw.length) out.push(raw.slice(last));
    return out;
}

function FormattedInlineReply({ text }: { text: string }) {
    const lines = text.replace(/\r\n/g, "\n").split("\n");
    return (
        <div className="space-y-1.5 text-[13px] leading-[1.6] text-[var(--text-primary)]">
            {lines.map((line, i) => {
                const trimmed = line.trim();
                if (!trimmed) return <div key={i} className="h-1" />;
                const bullet = /^[-*•]\s+(.*)$/.exec(trimmed);
                if (bullet) {
                    return (
                        <div key={i} className="flex items-start gap-2 pl-1">
                            <span
                                aria-hidden="true"
                                className="mt-[8px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/80"
                            />
                            <span className="min-w-0 flex-1 break-words">
                                {renderInlineFormattedText(bullet[1] ?? "")}
                            </span>
                        </div>
                    );
                }
                const numbered = /^(\d+)\.\s+(.*)$/.exec(trimmed);
                if (numbered) {
                    return (
                        <div key={i} className="flex items-start gap-2 pl-1">
                            <span className="shrink-0 font-mono text-[11.5px] font-semibold text-[var(--accent)]">
                                {numbered[1]}.
                            </span>
                            <span className="min-w-0 flex-1 break-words">
                                {renderInlineFormattedText(numbered[2] ?? "")}
                            </span>
                        </div>
                    );
                }
                return (
                    <p key={i} className="m-0 break-words">
                        {renderInlineFormattedText(trimmed)}
                    </p>
                );
            })}
        </div>
    );
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

export function formatRelativeAgeMs(tsMs: number): string {
    if (!Number.isFinite(tsMs) || tsMs <= 0) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - tsMs) / 1000));
    if (diffSec < 60) return "just now";
    const diffMin = Math.floor(diffSec / 60);
    if (diffMin < 60) return `${diffMin}m ago`;
    const diffHr = Math.floor(diffMin / 60);
    if (diffHr < 24) return `${diffHr}h ago`;
    return `${Math.floor(diffHr / 24)}d ago`;
}

export interface CameraVisionBadge {
    subjectName: string;
    ageLabel: string;
    kind: string | null;
}

/**
 * Extracts the latest confirmed or auto-matched Visual Memory recognition per camera
 * within the past 18 hours so Home camera previews show live identity pills (e.g. "Matt · 4m ago").
 */
export function buildLatestVisionBadgeByCamera(
    matches: VisionEventMatchView[],
): Map<string, CameraVisionBadge> {
    const out = new Map<string, CameraVisionBadge>();
    const cutoff = Date.now() - 18 * 60 * 60 * 1000;
    for (const m of matches) {
        if (out.has(m.resource_id)) continue;
        if (m.status !== "confirmed" && m.status !== "auto_matched") continue;
        const name = m.subject_name?.trim();
        if (!name) continue;
        const ts = m.event_ts_ms > 0 ? m.event_ts_ms : Date.parse(m.updated_at);
        if (Number.isFinite(ts) && ts < cutoff) continue;
        out.set(m.resource_id, {
            subjectName: name,
            ageLabel: formatRelativeAgeMs(ts),
            kind: m.subject_kind ?? null,
        });
    }
    return out;
}

/**
 * Precision SVG 270° circular mini-gauge for inline Ecobee / thermostat cards.
 * Displays live current temperature inside the arc, tinted dynamically by HVAC state.
 */
export function ThermostatMiniArc({
    currentTemp,
    targetTemp,
    hvacState,
    size = 46,
}: {
    currentTemp: number | null;
    targetTemp: number | null;
    hvacState: string;
    size?: number;
}) {
    const reference = targetTemp ?? currentTemp ?? 70;
    const pct = Math.max(0.08, Math.min(1, (reference - 56) / 26));
    const r = 19;
    const circ = 2 * Math.PI * r;
    const arc = circ * 0.75;
    const fill = arc * pct;

    const lower = hvacState.toLowerCase();
    const strokeColor = lower.includes("heat")
        ? "var(--accent)"
        : lower.includes("cool")
          ? "var(--status-info)"
          : lower.includes("off")
            ? "var(--text-muted)"
            : "var(--status-ok)";

    return (
        <div
            className="relative flex shrink-0 items-center justify-center"
            style={{ width: size, height: size }}
        >
            <svg viewBox="0 0 48 48" className="h-full w-full -rotate-[225deg]" aria-hidden="true">
                <circle
                    cx="24"
                    cy="24"
                    r={r}
                    fill="none"
                    stroke="var(--border-subtle)"
                    strokeWidth="3.8"
                    strokeDasharray={`${arc.toFixed(1)} ${circ.toFixed(1)}`}
                    strokeLinecap="round"
                />
                <circle
                    cx="24"
                    cy="24"
                    r={r}
                    fill="none"
                    stroke={strokeColor}
                    strokeWidth="3.8"
                    strokeDasharray={`${fill.toFixed(1)} ${circ.toFixed(1)}`}
                    strokeLinecap="round"
                    className="transition-[stroke-dasharray] duration-300"
                />
            </svg>
            <span className="absolute font-mono text-[12.5px] font-bold tabular-nums text-[var(--text-primary)]">
                {currentTemp !== null ? `${Math.round(currentTemp)}°` : "—"}
            </span>
        </div>
    );
}

interface HatchRoutineItem {
    id: number;
    name: string;
    soundName: string | null;
    rgb: [number, number, number] | null;
}

function parseRgbTuple(v: unknown): [number, number, number] | null {
    if (!Array.isArray(v) || v.length < 3) return null;
    const r = Number(v[0]);
    const g = Number(v[1]);
    const b = Number(v[2]);
    if (!Number.isFinite(r) || !Number.isFinite(g) || !Number.isFinite(b)) return null;
    if (r === 0 && g === 0 && b === 0) return null;
    return [Math.max(0, Math.min(255, r)), Math.max(0, Math.min(255, g)), Math.max(0, Math.min(255, b))];
}

function extractHatchRoutines(st: Record<string, unknown>): HatchRoutineItem[] {
    const raw =
        Array.isArray(st.favorites) && st.favorites.length > 0
            ? st.favorites
            : Array.isArray(st.routines)
              ? st.routines
              : [];
    const out: HatchRoutineItem[] = [];
    for (const item of raw) {
        if (!item || typeof item !== "object") continue;
        const obj = item as Record<string, unknown>;
        const id = asNum(obj.id);
        if (id === null) continue;
        const displayName = asStr(obj.display_name) ?? asStr(obj.name) ?? `Routine ${id}`;
        const soundName = asStr(obj.sound_name);
        out.push({
            id: Math.round(id),
            name: displayName,
            soundName,
            rgb: parseRgbTuple(obj.rgb),
        });
    }
    return out;
}

/**
 * Tactile Hatch Rest / Sound Machine live card with glowing ambient nightlight ring,
 * animated 4-bar equalizer when active, 1-tap routine cycler, and instant Play/Pause toggle.
 */
export function HatchEqualizerCard({
    resource,
    onTogglePower,
    onPlayRoutine,
    onOpenDetails,
    compact = false,
}: {
    resource: Resource;
    onTogglePower: (nextOn: boolean) => void;
    onPlayRoutine?: (routineId: number, label: string) => void;
    onOpenDetails: () => void;
    compact?: boolean;
}) {
    const st = asState(resource);
    const isPlaying = asBool(st.is_playing) === true || asBool(st.on) === true;
    const volume = Math.round(asNum(st.volume) ?? asNum(st.volume_pct) ?? 40);
    const brightness = asNum(st.brightness);
    const currentRoutineId = asNum(st.current_routine_id);
    const routines = extractHatchRoutines(st);

    const currentRoutine =
        currentRoutineId !== null ? routines.find((rt) => rt.id === Math.round(currentRoutineId)) : null;

    const soundLabel =
        asStr(st.sound_name) ??
        currentRoutine?.soundName ??
        asStr(st.active_routine_name) ??
        asStr(st.active_program) ??
        "Sound";

    const [r, g, b] =
        parseRgbTuple(st.rgb) ?? currentRoutine?.rgb ?? ([254, 154, 46] as [number, number, number]);

    const handleCycleSound = () => {
        if (!onPlayRoutine || routines.length === 0) {
            onOpenDetails();
            return;
        }
        hapticTap("light");
        const curIdx =
            currentRoutineId !== null
                ? routines.findIndex((rt) => rt.id === Math.round(currentRoutineId))
                : -1;
        const next = routines[(curIdx + 1) % routines.length];
        if (next) {
            onPlayRoutine(next.id, next.soundName ?? next.name);
        }
    };

    return (
        <div
            className={`sentinel-surface-card relative flex items-center justify-between gap-2.5 overflow-hidden rounded-2xl border transition-colors ${
                compact ? "min-h-[64px] px-3 py-2" : "min-h-[72px] px-3.5 py-2.5"
            }`}
            style={
                isPlaying
                    ? {
                          borderColor: `rgba(${r},${g},${b},0.48)`,
                          background: `radial-gradient(ellipse at 10% 50%, rgba(${r},${g},${b},0.16), transparent 70%), var(--bg-surface)`,
                      }
                    : undefined
            }
        >
            <button
                type="button"
                onClick={() => {
                    hapticTap("light");
                    onOpenDetails();
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left transition active:opacity-80"
            >
                <span
                    className="flex h-10 w-10 shrink-0 items-center justify-center rounded-2xl border transition-all"
                    style={
                        isPlaying
                            ? {
                                  borderColor: `rgba(${r},${g},${b},0.60)`,
                                  backgroundColor: `rgba(${r},${g},${b},0.20)`,
                                  color: `rgb(${r},${g},${b})`,
                                  boxShadow: `0 0 16px rgba(${r},${g},${b},0.28)`,
                              }
                            : {
                                  borderColor: "var(--border-subtle)",
                                  backgroundColor: "var(--bg-subtle)",
                                  color: "var(--text-muted)",
                              }
                    }
                >
                    {isPlaying ? (
                        <span className="flex h-4 items-end gap-[2.5px]" aria-hidden="true">
                            <span
                                className="sentinel-eq-bar h-3.5 w-[2.5px] rounded-full"
                                style={{ backgroundColor: `rgb(${r},${g},${b})`, animationDelay: "0ms" }}
                            />
                            <span
                                className="sentinel-eq-bar h-2.5 w-[2.5px] rounded-full"
                                style={{ backgroundColor: `rgb(${r},${g},${b})`, animationDelay: "160ms" }}
                            />
                            <span
                                className="sentinel-eq-bar h-4 w-[2.5px] rounded-full"
                                style={{ backgroundColor: `rgb(${r},${g},${b})`, animationDelay: "310ms" }}
                            />
                            <span
                                className="sentinel-eq-bar h-2.5 w-[2.5px] rounded-full"
                                style={{ backgroundColor: `rgb(${r},${g},${b})`, animationDelay: "90ms" }}
                            />
                        </span>
                    ) : (
                        <Moon className="h-4.5 w-4.5" />
                    )}
                </span>

                <span className="min-w-0 flex-1">
                    <span className="flex items-center gap-1.5">
                        <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </span>
                        <span
                            className="shrink-0 rounded-full px-2 py-0.5 font-mono text-[10.5px] font-semibold"
                            style={
                                isPlaying
                                    ? {
                                          backgroundColor: `rgba(${r},${g},${b},0.16)`,
                                          color: `rgb(${r},${g},${b})`,
                                      }
                                    : {
                                          backgroundColor: "var(--bg-subtle)",
                                          color: "var(--text-muted)",
                                      }
                            }
                        >
                            {isPlaying ? soundLabel : "Standby"}
                        </span>
                    </span>
                    <span className="mt-0.5 block truncate font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        {isPlaying
                            ? `Vol ${volume}%${brightness !== null ? ` · Light ${Math.round(brightness)}%` : ""}`
                            : "Tap to configure routines"}
                    </span>
                </span>
                <ChevronRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60"
                />
            </button>

            <div className="flex shrink-0 items-center gap-1.5">
                {routines.length > 1 && onPlayRoutine && (
                    <button
                        type="button"
                        onClick={handleCycleSound}
                        title="Cycle Hatch favorite routine"
                        className="inline-flex h-9 cursor-pointer items-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/80 px-2.5 text-[11.5px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] active:scale-95"
                    >
                        Sound
                    </button>
                )}
                <button
                    type="button"
                    aria-label={isPlaying ? `Pause ${resource.name}` : `Play ${resource.name}`}
                    onClick={() => {
                        hapticTap("medium");
                        onTogglePower(!isPlaying);
                    }}
                    className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl transition active:scale-90 ${
                        isPlaying
                            ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-xs"
                            : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--accent)] hover:border-[var(--accent)]/60"
                    }`}
                >
                    {isPlaying ? (
                        <Pause className="h-4 w-4 fill-current" />
                    ) : (
                        <Play className="h-4 w-4 fill-current" />
                    )}
                </button>
            </div>
        </div>
    );
}

interface InlineAgentRun {
    id: string;
    sessionId: string | null;
    prompt: string;
    startedAtMs: number;
    thinkingMs: number | null;
    status: string;
    thoughts: string[];
    activeTool: { tool: string; label: string } | null;
    traces: AiToolTrace[];
    replyText: string;
    isLive: boolean;
    error: string | null;
}

const QUICK_PROMPTS = [
    {
        label: "Household status",
        prompt: "Give me a quick household status summary across lights, climate, and cameras.",
    },
    {
        label: "Who was outside?",
        prompt: "Summarize recent camera detections and who was spotted outside today.",
    },
    {
        label: "Bedtime check",
        prompt: "Run a quick bedtime check: what lights are on, what are the thermostats set to, and how is the sound machine?",
    },
] as const;

/**
 * Inline conversational Sentinel Agentic Loop bar for both Desktop and Mobile Home.
 * Runs true multi-step autonomous loops (`taskMode: true`), keeps multi-turn follow-ups
 * in the same session, renders live thinking/tool-observation traces + formatted Markdown +
 * rich interactive cards (including QR codes & inline approvals), with 1-tap handoff to `/assistant`.
 */
export function HomeAgentInlineBar({ compact = false }: { compact?: boolean }) {
    const navigate = useNavigate();
    const [draft, setDraft] = useState("");
    const [turns, setTurns] = useState<InlineAgentRun[]>([]);
    const [approvedKeys, setApprovedKeys] = useState<Record<string, boolean>>({});
    const [approvingKey, setApprovingKey] = useState<string | null>(null);
    const abortRef = useRef<AbortController | null>(null);
    const sessionIdRef = useRef<string | null>(null);

    const activeTurn = turns[turns.length - 1] ?? null;
    const isAnyLive = turns.some((t) => t.isLive);

    useEffect(() => {
        return () => {
            abortRef.current?.abort();
        };
    }, []);

    const updateTurn = useCallback((turnId: string, updater: (prev: InlineAgentRun) => InlineAgentRun) => {
        setTurns((prev) => prev.map((t) => (t.id === turnId ? updater(t) : t)));
    }, []);

    const stopStream = useCallback(() => {
        abortRef.current?.abort();
        abortRef.current = null;
        setTurns((prev) => prev.map((t) => (t.isLive ? { ...t, isLive: false, activeTool: null } : t)));
    }, []);

    const resetSession = useCallback(() => {
        stopStream();
        sessionIdRef.current = null;
        setTurns([]);
        setApprovedKeys({});
    }, [stopStream]);

    const handleApprovePending = useCallback(async (turnId: string, traceIdx: number, trace: AiToolTrace) => {
        const key = `${turnId}:${traceIdx}`;
        const res = (trace.result ?? {}) as Record<string, unknown>;
        const toolName = typeof res.tool_name === "string" ? res.tool_name : trace.tool;
        const args =
            res.arguments && typeof res.arguments === "object"
                ? (res.arguments as Record<string, unknown>)
                : {};
        setApprovingKey(key);
        try {
            await api.executeAgentAction(toolName, args);
            setApprovedKeys((prev) => ({ ...prev, [key]: true }));
            toast.ok(`Approved & ran ${toolName.replace(/_/g, " ")}`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not run approved action");
        } finally {
            setApprovingKey(null);
        }
    }, []);

    const sendPrompt = useCallback(
        async (rawText: string) => {
            const text = rawText.trim();
            if (!text) return;

            abortRef.current?.abort();
            const controller = new AbortController();
            abortRef.current = controller;
            setDraft("");
            hapticTap("light");

            const startedAtMs = Date.now();
            const turnId = `turn-${startedAtMs}-${Math.random().toString(36).slice(2, 6)}`;
            const initialTurn: InlineAgentRun = {
                id: turnId,
                sessionId: sessionIdRef.current,
                prompt: text,
                startedAtMs,
                thinkingMs: null,
                status: "Round 1 · Planning steps…",
                thoughts: [],
                activeTool: null,
                traces: [],
                replyText: "",
                isLive: true,
                error: null,
            };
            setTurns((prev) => [...prev.slice(-3), initialTurn]);

            try {
                let sid = sessionIdRef.current;
                if (!sid) {
                    const created = await api.createAiChatSession(text.slice(0, 48));
                    sid = created.id;
                    sessionIdRef.current = sid;
                    updateTurn(turnId, (prev) => ({ ...prev, sessionId: sid }));
                }

                await api.streamAiChatMessage(
                    sid,
                    text,
                    null,
                    (ev) => {
                        if (ev.type === "status") {
                            updateTurn(turnId, (prev) => ({ ...prev, status: ev.message }));
                        } else if (ev.type === "thinking") {
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                thinkingMs: ev.elapsed_ms,
                                thoughts: ev.text.trim() ? [...prev.thoughts, ev.text.trim()] : prev.thoughts,
                            }));
                        } else if (ev.type === "tool_start") {
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                status: ev.label || `Running ${ev.tool}…`,
                                activeTool: { tool: ev.tool, label: ev.label || ev.tool },
                            }));
                        } else if (ev.type === "tool_done") {
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                activeTool: null,
                                traces: [...prev.traces, ev.trace],
                            }));
                        } else if (ev.type === "delta") {
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                thinkingMs: prev.thinkingMs ?? Date.now() - prev.startedAtMs,
                                replyText: prev.replyText + ev.text,
                            }));
                        } else if (ev.type === "done") {
                            const assistantMsg = ev.response.assistant_message;
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                isLive: false,
                                activeTool: null,
                                thinkingMs: prev.thinkingMs ?? Date.now() - prev.startedAtMs,
                                replyText: prev.replyText || assistantMsg.content,
                                traces:
                                    Array.isArray(assistantMsg.tool_calls) &&
                                    assistantMsg.tool_calls.length > 0
                                        ? assistantMsg.tool_calls
                                        : prev.traces,
                            }));
                        } else if (ev.type === "error") {
                            updateTurn(turnId, (prev) => ({
                                ...prev,
                                isLive: false,
                                activeTool: null,
                                error: ev.message,
                            }));
                        }
                    },
                    controller.signal,
                    undefined,
                    true,
                );
            } catch (err) {
                if (controller.signal.aborted) return;
                const msg = err instanceof Error ? err.message : "Could not reach Sentinel Agent";
                updateTurn(turnId, (prev) => ({
                    ...prev,
                    isLive: false,
                    activeTool: null,
                    error: msg,
                }));
                toast.err(msg);
            } finally {
                updateTurn(turnId, (prev) => ({ ...prev, isLive: false, activeTool: null }));
            }
        },
        [updateTurn],
    );

    return (
        <section
            aria-label="Ask Sentinel Agent"
            className={`sentinel-surface-card rounded-2xl border border-[var(--border-subtle)] transition-colors focus-within:border-[var(--accent)]/60 ${
                compact ? "space-y-2 p-3" : "space-y-2.5 px-4 py-3"
            }`}
        >
            <div className="flex flex-wrap items-center gap-2">
                <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                    <Sparkles className="h-4 w-4" />
                </span>

                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        void sendPrompt(draft);
                    }}
                    className="flex min-w-[180px] flex-1 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-3 py-1.5 focus-within:border-[var(--accent)]/55"
                >
                    <input
                        type="text"
                        value={draft}
                        onChange={(e) => setDraft(e.target.value)}
                        placeholder={
                            turns.length > 0
                                ? "Ask a follow-up or run the next step…"
                                : compact
                                  ? "Ask Sentinel anything…"
                                  : "Ask Sentinel to investigate, check your Runbook, or run a multi-step routine…"
                        }
                        className="h-6 min-w-0 flex-1 bg-transparent text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                    />
                    {isAnyLive ? (
                        <button
                            type="button"
                            onClick={stopStream}
                            aria-label="Stop response"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--status-err-bg)] text-[var(--status-err)] transition active:scale-95"
                        >
                            <Square className="h-3 w-3 fill-current" />
                        </button>
                    ) : (
                        <button
                            type="submit"
                            disabled={!draft.trim()}
                            aria-label="Send to Sentinel Agent"
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg bg-[var(--accent)] text-[var(--accent-fg)] transition active:scale-95 disabled:cursor-default disabled:opacity-35"
                        >
                            <ArrowUp className="h-3.5 w-3.5" />
                        </button>
                    )}
                </form>

                {!compact && turns.length === 0 && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        {QUICK_PROMPTS.map((q) => (
                            <button
                                key={q.label}
                                type="button"
                                disabled={isAnyLive}
                                onClick={() => void sendPrompt(q.prompt)}
                                className="h-8 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 px-3 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/55 hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-50"
                            >
                                {q.label}
                            </button>
                        ))}
                    </div>
                )}
            </div>

            {compact && turns.length === 0 && (
                <div className="no-scrollbar -mx-0.5 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-0.5">
                    {QUICK_PROMPTS.map((q) => (
                        <button
                            key={q.label}
                            type="button"
                            onClick={() => void sendPrompt(q.prompt)}
                            className="h-7 shrink-0 cursor-pointer rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition active:scale-95"
                        >
                            {q.label}
                        </button>
                    ))}
                </div>
            )}

            {turns.length > 0 && activeTurn && (
                <div className="space-y-3 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-3">
                    <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/60 pb-2">
                        <span className="inline-flex items-center gap-1.5 font-mono text-[10.5px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                            <span
                                className={`h-1.5 w-1.5 rounded-full ${
                                    isAnyLive ? "animate-pulse bg-[var(--accent)]" : "bg-[var(--status-ok)]"
                                }`}
                            />
                            <span>
                                Agentic Loop · {turns.length} {turns.length === 1 ? "turn" : "turns"}
                            </span>
                        </span>
                        <div className="flex shrink-0 items-center gap-2">
                            <button
                                type="button"
                                onClick={resetSession}
                                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                <RotateCcw className="h-3 w-3" />
                                <span>New</span>
                            </button>
                            <button
                                type="button"
                                onClick={() => void navigate({ to: "/assistant" })}
                                className="inline-flex cursor-pointer items-center gap-1 text-[11px] font-semibold text-[var(--accent)] hover:underline"
                            >
                                <span>Full chat</span>
                                <ArrowUpRight className="h-3 w-3" />
                            </button>
                            <button
                                type="button"
                                aria-label="Dismiss agent reply"
                                onClick={resetSession}
                                className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>

                    <div className="max-h-[420px] space-y-3.5 overflow-y-auto pr-1">
                        {turns.map((turn) => {
                            const pendingTraces = turn.traces
                                .map((tr, idx) => ({ tr, idx }))
                                .filter(({ tr }) => tr.status === "pending_approval");
                            return (
                                <div key={turn.id} className="space-y-2">
                                    <div className="text-[11.5px] font-medium text-[var(--text-muted)]">
                                        “{turn.prompt}”
                                    </div>

                                    <AgentThoughtTimeline
                                        isLive={turn.isLive}
                                        hasReplyStarted={turn.replyText.length > 0}
                                        startedAtMs={turn.startedAtMs}
                                        thinkingMs={turn.thinkingMs}
                                        status={turn.status}
                                        thoughts={turn.thoughts}
                                        activeTool={turn.activeTool}
                                        completedTraces={turn.traces}
                                    />

                                    {turn.error && (
                                        <div className="rounded-lg bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[12px] text-[var(--status-err)]">
                                            {turn.error}
                                        </div>
                                    )}

                                    {turn.replyText.length > 0 &&
                                        (turn.isLive ? (
                                            <SmoothStreamingReply
                                                text={turn.replyText}
                                                render={(shown) => <FormattedInlineReply text={shown} />}
                                            />
                                        ) : (
                                            <FormattedInlineReply text={turn.replyText} />
                                        ))}

                                    {pendingTraces.length > 0 && (
                                        <div className="space-y-1.5">
                                            {pendingTraces.map(({ tr, idx }) => {
                                                const k = `${turn.id}:${idx}`;
                                                const approved = approvedKeys[k] === true;
                                                return (
                                                    <div
                                                        key={k}
                                                        className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/50 px-3 py-2 text-[12px]"
                                                    >
                                                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-primary)]">
                                                            <ShieldAlert className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                                            <span>
                                                                {tr.summary || tr.tool.replace(/_/g, " ")}
                                                            </span>
                                                        </span>
                                                        {approved ? (
                                                            <span className="inline-flex items-center gap-1 font-semibold text-[var(--status-ok)]">
                                                                <Check className="h-3.5 w-3.5" />
                                                                Executed
                                                            </span>
                                                        ) : (
                                                            <button
                                                                type="button"
                                                                disabled={approvingKey === k}
                                                                onClick={() =>
                                                                    void handleApprovePending(
                                                                        turn.id,
                                                                        idx,
                                                                        tr,
                                                                    )
                                                                }
                                                                className="cursor-pointer rounded-lg bg-[var(--accent)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:bg-[var(--accent-hover)] disabled:opacity-50"
                                                            >
                                                                {approvingKey === k
                                                                    ? "Running…"
                                                                    : "Approve & Run"}
                                                            </button>
                                                        )}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}

                                    {!turn.isLive && turn.traces.length > 0 && (
                                        <Suspense fallback={null}>
                                            <AssistantRichCards
                                                traces={turn.traces}
                                                onOpenMemory={() => void navigate({ to: "/assistant" })}
                                            />
                                        </Suspense>
                                    )}
                                </div>
                            );
                        })}
                    </div>
                </div>
            )}
        </section>
    );
}
