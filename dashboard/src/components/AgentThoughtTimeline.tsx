import { useEffect, useRef, useState, type ReactNode } from "react";
import { Check, ChevronDown, ChevronRight, ShieldAlert, Sparkles } from "lucide-react";
import type { AiToolTrace } from "../api/client";
import { HapticTapButton } from "./ui";

const META_TOOLS = new Set([
    "memory_modules",
    "knowledge_recall",
    "guardrail_audit",
    "task_loop_summary",
    "thinking_summary",
]);

const FRIENDLY_ACTION_LABELS: Record<string, string> = {
    get_home_overview: "Checked home status",
    list_devices: "Looked up your devices",
    get_light_status: "Checked lights",
    control_lights: "Updated lights",
    activate_hue_scene: "Applied lighting scene",
    list_unified_scenes: "Checked lighting scenes",
    activate_unified_scene: "Activated scene",
    create_unified_scene: "Saved new scene",
    set_adaptive_lighting: "Adjusted adaptive lighting",
    get_climate_status: "Checked thermostats",
    set_thermostat: "Adjusted thermostat",
    search_camera_events: "Checked camera timeline",
    analyze_camera_live: "Checked live camera view",
    snooze_camera_alerts: "Updated camera alerts",
    send_doorbell_message: "Updated doorbell message",
    get_energy_and_cost: "Checked energy usage",
    get_home_stats: "Checked household stats",
    search_house_registry: "Checked house records",
    search_house_manuals: "Searched appliance manuals",
    list_automations: "Checked automations",
    toggle_automation: "Updated automation",
    search_rss_articles: "Checked reading feed",
    remember_fact: "Saved to memory",
    forget_memory: "Updated memory",
    list_memories: "Reviewed saved memories",
    control_appliance: "Updated appliance",
    get_network_status: "Checked home network",
    get_guest_wifi: "Checked Wi-Fi settings",
    get_daily_briefing: "Pulled daily briefing",
    get_security_posture: "Reviewed home security",
    control_hatch: "Updated Hatch sound machine",
    runbook_list: "Browsed your Runbook",
    runbook_search: "Searched your Runbook",
    runbook_read: "Read Runbook page",
    runbook_upsert: "Prepared Runbook update",
    runbook_delete: "Prepared Runbook removal",
    get_homelab_pulse: "Checked homelab status",
    telemetry_summary: "Checked live system metrics",
    get_uptime_status: "Checked service uptime",
    save_upload_to_house_registry: "Saved file to House Registry",
    save_upload_to_runbook: "Prepared Runbook file import",
    test_uptime_monitor: "Probed service live",
    manage_uptime_monitor: "Prepared uptime monitor update",
    query_infra_logs: "Checked centralized system logs",
    diagnose_infrastructure: "Ran 5-layer infra diagnosis",
    proxmox_cluster_status: "Checked Proxmox VE cluster",
    control_proxmox_workload: "Prepared Proxmox VM/LXC control",
    control_unifi_infrastructure: "Prepared UniFi network action",
    power_cycle_poe_port: "Prepared PoE port power-cycle",
    semantic_recall: "Recalled past context",
    list_launcher_apps: "Checked your apps",
    manage_launcher_app: "Updated launcher apps",
    list_integrations: "Checked integrations",
    trigger_discovery_scan: "Scanned local network",
    get_homekit_status: "Checked Apple HomeKit",
    list_vision_subjects: "Checked known people & pets",
    run_system_backup: "Prepared backup check",
};

function friendlyActionName(tool: string): string {
    return FRIENDLY_ACTION_LABELS[tool] ?? tool.replace(/_/g, " ").replace(/^\w/, (c) => c.toUpperCase());
}

export function extractThinkingSummary(traces?: AiToolTrace[] | null): {
    thoughts: string[];
    thinkingMs: number | null;
    model: string | null;
} {
    if (!traces || traces.length === 0) {
        return { thoughts: [], thinkingMs: null, model: null };
    }
    const rec = traces.find((t) => t.tool === "thinking_summary");
    if (!rec) {
        return { thoughts: [], thinkingMs: null, model: null };
    }
    const res = rec.result ?? {};
    const rawThoughts = Array.isArray(res.thoughts)
        ? res.thoughts.filter((x): x is string => typeof x === "string" && x.trim().length > 0)
        : [];
    const ms =
        typeof res.thinking_ms === "number"
            ? res.thinking_ms
            : typeof rec.duration_ms === "number"
              ? rec.duration_ms
              : null;
    const model = typeof res.model === "string" && res.model.trim() ? res.model.trim() : null;
    return { thoughts: rawThoughts, thinkingMs: ms, model };
}

function formatCleanDuration(ms: number): string {
    const secs = ms / 1000;
    if (secs < 1.5) return "a moment";
    return `${Math.round(secs)}s`;
}

function cleanHumanThought(line: string): string | null {
    const trimmed = line.trim();
    if (!trimmed) return null;
    // Hide raw internal routing/step labels from the user-facing thought summary
    if (/^Step \d+:/i.test(trimmed) || /^Round \d+/i.test(trimmed)) {
        return null;
    }
    return trimmed.replace(/^\*+|\*+$/g, "").trim();
}

interface AgentThoughtTimelineProps {
    /** Live streaming mode while the turn is still in progress. */
    isLive?: boolean;
    /** Whether reply tokens have started streaming. */
    hasReplyStarted?: boolean;
    startedAtMs?: number;
    thinkingMs?: number | null;
    status?: string;
    thoughts: string[];
    activeTool?: { tool: string; label: string } | null;
    completedTraces?: AiToolTrace[];
}

export function AgentThoughtTimeline({
    isLive = false,
    hasReplyStarted = false,
    startedAtMs,
    thinkingMs = null,
    status,
    thoughts,
    activeTool = null,
    completedTraces = [],
}: AgentThoughtTimelineProps) {
    // Always collapsed by default — tap/click the bubble or subtle label to inspect thought
    const [expanded, setExpanded] = useState(false);

    const isActivelyThinking = isLive && !hasReplyStarted;
    const stepTraces = completedTraces.filter((t) => !META_TOOLS.has(t.tool));
    const cleanThoughts = thoughts
        .map(cleanHumanThought)
        .filter((t): t is string => Boolean(t))
        .slice(0, 4);
    const hasInspectableDetails = cleanThoughts.length > 0 || stepTraces.length > 0 || Boolean(activeTool);

    // Nothing to show on completed simple turns with no reasoning or tool activity
    if (!isLive && !hasInspectableDetails && (!thinkingMs || thinkingMs < 900)) {
        return null;
    }

    const liveLabel = activeTool
        ? activeTool.label.replace(/…$/, "")
        : status
          ? status.replace(/^Round \d+\s*·\s*/i, "").replace(/…$/, "")
          : "Thinking";

    const completedLabel =
        thinkingMs && thinkingMs >= 1500
            ? `Thought for ${formatCleanDuration(thinkingMs)}`
            : stepTraces.length > 0
              ? friendlyActionName(stepTraces[stepTraces.length - 1]?.tool ?? "")
              : "Thought for a moment";

    // Keep signature backwards-compatible with callers passing startedAtMs
    void startedAtMs;

    if (isActivelyThinking) {
        return (
            <div className="space-y-2">
                {/* Clean, modern clickable thinking chat bubble */}
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={() => setExpanded((v) => !v)}
                    ariaExpanded={expanded}
                    className="group inline-flex max-w-full cursor-pointer items-center gap-2.5 rounded-[20px] rounded-tl-md border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3.5 py-2.5 text-left shadow-xs transition hover:border-[var(--accent)]/45 active:scale-[0.99]"
                >
                    <span className="flex items-center gap-1" aria-hidden="true">
                        <span
                            className="h-1.5 w-1.5 animate-bounce rounded-full bg-[var(--accent)]/85"
                            style={{ animationDelay: "0ms", animationDuration: "1.1s" }}
                        />
                        <span
                            className="h-1.5 w-1.5 animate-bounce rounded-full bg-[var(--accent)]/65"
                            style={{ animationDelay: "160ms", animationDuration: "1.1s" }}
                        />
                        <span
                            className="h-1.5 w-1.5 animate-bounce rounded-full bg-[var(--accent)]/45"
                            style={{ animationDelay: "320ms", animationDuration: "1.1s" }}
                        />
                    </span>
                    <span className="truncate text-[13.5px] font-medium text-[var(--text-secondary)]">
                        {liveLabel}
                    </span>
                    {hasInspectableDetails && (
                        <span className="shrink-0 text-[var(--text-muted)]/75 transition group-hover:text-[var(--text-primary)]">
                            {expanded ? (
                                <ChevronDown className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronRight className="h-3.5 w-3.5" />
                            )}
                        </span>
                    )}
                </HapticTapButton>

                {expanded && (
                    <div className="max-w-xl space-y-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-3.5 py-2.5 text-[12.5px]">
                        {cleanThoughts.length > 0 ? (
                            <div className="space-y-1.5">
                                {cleanThoughts.map((line, i) => (
                                    <p
                                        key={`th-${i}`}
                                        className="leading-relaxed text-[var(--text-secondary)]"
                                    >
                                        {line}
                                    </p>
                                ))}
                            </div>
                        ) : (
                            <p className="text-[var(--text-muted)]">
                                Gathering what’s needed to answer clearly…
                            </p>
                        )}
                        {stepTraces.length > 0 && (
                            <div className="space-y-1 border-t border-[var(--border-subtle)]/60 pt-2">
                                {stepTraces.map((tr, i) => (
                                    <div
                                        key={`live-st-${i}-${tr.tool}`}
                                        className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]"
                                    >
                                        <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                                        <span className="truncate">{friendlyActionName(tr.tool)}</span>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        );
    }

    // Completed turn: whisper-quiet, non-technical clickable disclosure link
    return (
        <div className="space-y-1.5">
            <HapticTapButton
                scrollSafe
                hapticStyle="light"
                onClick={() => hasInspectableDetails && setExpanded((v) => !v)}
                disabled={!hasInspectableDetails}
                ariaExpanded={expanded}
                className={`inline-flex max-w-full items-center gap-1 text-[12px] font-medium text-[var(--text-muted)] transition ${
                    hasInspectableDetails
                        ? "cursor-pointer hover:text-[var(--text-primary)]"
                        : "cursor-default opacity-80"
                }`}
            >
                <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]/80" />
                <span className="truncate">{completedLabel}</span>
                {hasInspectableDetails &&
                    (expanded ? (
                        <ChevronDown className="h-3 w-3 shrink-0 opacity-70" />
                    ) : (
                        <ChevronRight className="h-3 w-3 shrink-0 opacity-70" />
                    ))}
            </HapticTapButton>

            {expanded && hasInspectableDetails && (
                <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-3.5 py-2.5 text-[12.5px]">
                    {cleanThoughts.length > 0 && (
                        <div className="space-y-1.5">
                            {cleanThoughts.map((line, i) => (
                                <p key={`th-${i}`} className="leading-relaxed text-[var(--text-secondary)]">
                                    {line}
                                </p>
                            ))}
                        </div>
                    )}
                    {stepTraces.length > 0 && (
                        <div
                            className={`space-y-1 ${
                                cleanThoughts.length > 0
                                    ? "border-t border-[var(--border-subtle)]/60 pt-2"
                                    : ""
                            }`}
                        >
                            {stepTraces.map((tr, i) => {
                                const isErr = tr.status === "error";
                                const isWarn = tr.status === "warn" || tr.status === "pending_approval";
                                return (
                                    <div
                                        key={`st-${i}-${tr.tool}`}
                                        className="flex items-center gap-2 text-[12px] text-[var(--text-secondary)]"
                                    >
                                        {isErr || isWarn ? (
                                            <ShieldAlert
                                                className={`h-3.5 w-3.5 shrink-0 ${
                                                    isErr
                                                        ? "text-[var(--status-err)]"
                                                        : "text-[var(--status-warn)]"
                                                }`}
                                            />
                                        ) : (
                                            <Check className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                                        )}
                                        <span className="truncate">{friendlyActionName(tr.tool)}</span>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
}

/**
 * Smooths incoming SSE chunks onto a calm 60fps word glide so assistant replies
 * appear naturally without jumping in jagged bursts.
 */
export function SmoothStreamingReply({
    text,
    render,
}: {
    text: string;
    render: (visibleText: string) => ReactNode;
}) {
    const [visibleLen, setVisibleLen] = useState(0);
    const targetRef = useRef(text);

    useEffect(() => {
        targetRef.current = text;
    }, [text]);

    useEffect(() => {
        let rafId = 0;
        let lastTime = performance.now();

        const tick = (now: number) => {
            const dt = Math.max(8, Math.min(60, now - lastTime));
            lastTime = now;
            setVisibleLen((prev) => {
                const target = targetRef.current.length;
                if (prev >= target) return target;
                const backlog = target - prev;
                const charsPerMs = backlog > 180 ? 0.34 : backlog > 70 ? 0.22 : 0.16;
                const step = Math.max(1, Math.round(dt * charsPerMs));
                return Math.min(target, prev + step);
            });
            rafId = window.requestAnimationFrame(tick);
        };

        rafId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(rafId);
    }, []);

    const slice = text.slice(0, visibleLen);
    if (!slice) return null;

    return (
        <div className="relative">
            {render(slice)}
            <span
                aria-hidden="true"
                className="ml-0.5 inline-block h-3.5 w-1.5 translate-y-0.5 animate-pulse rounded-xs bg-[var(--accent)]/80"
            />
        </div>
    );
}
