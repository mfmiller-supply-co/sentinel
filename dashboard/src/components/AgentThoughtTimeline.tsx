import { memo, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { BookMarked, Check, ChevronRight, Link2, Loader2, Sparkles } from "lucide-react";
import type { AiToolTrace, MemoryBankAssembledMeta, MemoryBankCitation } from "../api/client";
import { Badge, HapticTapButton } from "./ui";
import { extractTurnSteps, TurnWaterfallList } from "./TurnActivityGraph";

const META_TOOLS = new Set([
    "memory_modules",
    "memory_bank",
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
    schedule_timer: "Set one-time timer",
    list_timers: "Checked active timers",
    cancel_timer: "Cancelled timer",
    save_routine: "Saved household routine",
    list_routines: "Checked saved routines",
    run_routine: "Ran household routine",
    delete_routine: "Removed routine",
    render_chart: "Rendered interactive chart",
    update_task_plan: "Updated working plan",
    get_tv_status: "Checked Sentinel TV",
    control_tv_intermission: "Updated Sentinel TV",
    set_tv_profile: "Changed Sentinel TV profile",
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
    query_loki_logs: "Checked centralized system logs",
    loki_log_volume_anomalies: "Checked log-volume spikes",
    propose_runbook_patch: "Prepared Runbook diff patch",
    correlate_household_timeline: "Correlated household timeline",
    draft_automation_rule: "Compiled deterministic automation",
    activate_automation_rule: "Prepared rule activation",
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
    routedTier: string | null;
    routedProfileName: string | null;
} {
    if (!traces || traces.length === 0) {
        return { thoughts: [], thinkingMs: null, model: null, routedTier: null, routedProfileName: null };
    }
    const rec = traces.find((t) => t.tool === "thinking_summary");
    if (!rec) {
        return { thoughts: [], thinkingMs: null, model: null, routedTier: null, routedProfileName: null };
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
    const routedTier =
        typeof res.routed_tier === "string" && res.routed_tier.trim() ? res.routed_tier.trim() : null;
    const routedProfileName =
        typeof res.routed_profile_name === "string" && res.routed_profile_name.trim()
            ? res.routed_profile_name.trim()
            : null;
    return { thoughts: rawThoughts, thinkingMs: ms, model, routedTier, routedProfileName };
}

export function extractMemoryBankSummary(
    traces?: AiToolTrace[] | null,
    liveMeta?: MemoryBankAssembledMeta | null,
): MemoryBankAssembledMeta | null {
    const rec = traces?.find((t) => t.tool === "memory_bank");
    if (rec?.result && typeof rec.result === "object") {
        const res = rec.result;
        const memoriesCount = typeof res.memories_count === "number" ? res.memories_count : 0;
        const pointersCount = typeof res.pointers_count === "number" ? res.pointers_count : 0;
        const source = typeof res.source === "string" && res.source.trim() ? res.source.trim() : "embedded";
        const citations: MemoryBankCitation[] = Array.isArray(res.citations)
            ? res.citations
                  .filter(
                      (c): c is Record<string, unknown> =>
                          Boolean(c) &&
                          typeof c === "object" &&
                          typeof (c as { id?: unknown }).id === "string",
                  )
                  .map((c) => ({
                      id: String(c.id),
                      title: typeof c.title === "string" ? c.title : String(c.id),
                      kind: typeof c.kind === "string" ? c.kind : "fact",
                      rel_path: typeof c.rel_path === "string" ? c.rel_path : "",
                      pointer_uri: typeof c.pointer_uri === "string" ? c.pointer_uri : null,
                      score: typeof c.score === "number" ? c.score : 0,
                      trust_tier: typeof c.trust_tier === "string" ? c.trust_tier : undefined,
                  }))
            : [];
        if (memoriesCount > 0 || pointersCount > 0 || citations.length > 0) {
            return {
                memories_count: memoriesCount,
                pointers_count: pointersCount,
                source,
                citations,
            };
        }
    }
    if (
        liveMeta &&
        (liveMeta.memories_count > 0 || liveMeta.pointers_count > 0 || liveMeta.citations.length > 0)
    ) {
        return liveMeta;
    }
    return null;
}

function LibrarianCitationsBlock({ summary }: { summary: MemoryBankAssembledMeta }) {
    const [selectedCitationId, setSelectedCitationId] = useState<string | null>(null);
    const activeCitation =
        selectedCitationId !== null
            ? (summary.citations.find((c) => c.id === selectedCitationId) ?? null)
            : null;

    return (
        <div
            data-testid="thought-librarian-summary"
            className="space-y-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/65 p-2.5"
        >
            <div className="flex flex-wrap items-center justify-between gap-1.5 text-[11.5px]">
                <span className="inline-flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                    <BookMarked className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" aria-hidden="true" />
                    <span className="tabular-nums">
                        Librarian assembled {summary.memories_count} memories · {summary.pointers_count}{" "}
                        pointers
                    </span>
                </span>
                <Badge tone="info" className="text-[10px]">
                    {summary.source}
                </Badge>
            </div>

            {summary.citations.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                    {summary.citations.map((c) => {
                        const isSelected = selectedCitationId === c.id;
                        return (
                            <button
                                key={c.id}
                                type="button"
                                data-testid="thought-citation-chip"
                                aria-pressed={isSelected}
                                onClick={() => setSelectedCitationId((prev) => (prev === c.id ? null : c.id))}
                                title={`${c.kind}${c.trust_tier ? ` · ${c.trust_tier}` : ""}${c.rel_path ? ` · ${c.rel_path}` : ""}`}
                                className={`inline-flex max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-2 py-0.5 text-[11px] font-medium transition ${
                                    isSelected
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {c.pointer_uri && (
                                    <Link2
                                        className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]"
                                        aria-hidden="true"
                                    />
                                )}
                                <span className="max-w-[180px] truncate">{c.title || c.rel_path}</span>
                                <span className="rounded bg-[var(--bg-subtle)] px-1 py-0.2 font-mono text-[9.5px] uppercase text-[var(--text-muted)]">
                                    {c.kind}
                                </span>
                            </button>
                        );
                    })}
                </div>
            )}

            {activeCitation && (
                <div
                    data-testid="thought-citation-detail"
                    className="space-y-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-[11.5px]"
                >
                    <div className="flex flex-wrap items-center justify-between gap-1.5">
                        <span className="font-semibold text-[var(--text-primary)]">
                            {activeCitation.title}
                        </span>
                        <div className="flex flex-wrap items-center gap-1">
                            <Badge tone="accent">{activeCitation.kind}</Badge>
                            {activeCitation.trust_tier && (
                                <Badge tone="neutral">{activeCitation.trust_tier}</Badge>
                            )}
                            <span className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                {Math.round(activeCitation.score * 100)}%
                            </span>
                        </div>
                    </div>
                    {activeCitation.rel_path && (
                        <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                            {activeCitation.rel_path}
                        </div>
                    )}
                    {activeCitation.pointer_uri && (
                        <div className="truncate font-mono text-[10.5px] text-[var(--accent)]">
                            {activeCitation.pointer_uri}
                        </div>
                    )}
                </div>
            )}
        </div>
    );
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
    memoryBankMeta?: MemoryBankAssembledMeta | null;
    model?: string | null;
    routedTier?: string | null;
}

export const AgentThoughtTimeline = memo(function AgentThoughtTimeline({
    isLive = false,
    hasReplyStarted = false,
    startedAtMs,
    thinkingMs = null,
    status,
    thoughts,
    activeTool = null,
    completedTraces = [],
    memoryBankMeta = null,
    model = null,
    routedTier = null,
}: AgentThoughtTimelineProps) {
    // Always collapsed by default — tap/click the bubble or subtle label to inspect thought
    const [expanded, setExpanded] = useState(false);
    const [nowMs, setNowMs] = useState(() => Date.now());

    const isActivelyThinking = isLive && !hasReplyStarted;

    // Calm 1s timer strictly while actively thinking so users see live progress without 60fps churn
    useEffect(() => {
        if (!isActivelyThinking || !startedAtMs) return;
        const id = window.setInterval(() => {
            setNowMs(Date.now());
        }, 1000);
        return () => window.clearInterval(id);
    }, [isActivelyThinking, startedAtMs]);

    const elapsedSecs =
        isActivelyThinking && startedAtMs ? Math.max(0, Math.floor((nowMs - startedAtMs) / 1000)) : 0;

    const stepTraces = useMemo(
        () => completedTraces.filter((t) => !META_TOOLS.has(t.tool)),
        [completedTraces],
    );
    const turnSteps = useMemo(
        () => extractTurnSteps(completedTraces.filter((t) => t.tool !== "memory_bank")),
        [completedTraces],
    );
    const memoryBankSummary = useMemo(
        () => extractMemoryBankSummary(completedTraces, memoryBankMeta),
        [completedTraces, memoryBankMeta],
    );
    const hasRealError = turnSteps.some((s) => s.status === "error");
    const cleanThoughts = useMemo(
        () =>
            thoughts
                .map(cleanHumanThought)
                .filter((t): t is string => Boolean(t))
                .slice(0, 4),
        [thoughts],
    );
    const hasInspectableDetails =
        cleanThoughts.length > 0 ||
        stepTraces.length > 0 ||
        Boolean(activeTool) ||
        Boolean(memoryBankSummary);

    // Nothing to show on completed simple turns with no reasoning or tool activity
    if (!isLive && !hasInspectableDetails && (!thinkingMs || thinkingMs < 900)) {
        return null;
    }

    const liveLabel = activeTool
        ? activeTool.label.replace(/…$/, "")
        : status
          ? status.replace(/^Round \d+\s*·\s*/i, "").replace(/…$/, "")
          : "Thinking";

    const baseCompletedLabel =
        thinkingMs && thinkingMs >= 1500
            ? `Thought for ${formatCleanDuration(thinkingMs)}`
            : stepTraces.length > 0
              ? friendlyActionName(stepTraces[stepTraces.length - 1]?.tool ?? "")
              : "Thought for a moment";

    const completedMetaParts: string[] = [];
    if (stepTraces.length > 1) {
        completedMetaParts.push(`${stepTraces.length} tools`);
    } else if (stepTraces.length === 1 && thinkingMs && thinkingMs >= 1500) {
        completedMetaParts.push(friendlyActionName(stepTraces[0]?.tool ?? ""));
    }
    if (memoryBankSummary && memoryBankSummary.memories_count > 0) {
        completedMetaParts.push(
            `${memoryBankSummary.memories_count} ${memoryBankSummary.memories_count === 1 ? "memory" : "memories"}`,
        );
    }
    const completedLabel =
        completedMetaParts.length > 0
            ? `${baseCompletedLabel} · ${completedMetaParts.join(" · ")}`
            : baseCompletedLabel;

    if (isActivelyThinking) {
        return (
            <div className="sentinel-msg-enter space-y-2">
                {/* Clean, modern clickable thinking chat bubble */}
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={() => setExpanded((v) => !v)}
                    ariaExpanded={expanded}
                    className="group inline-flex max-w-full cursor-pointer items-center gap-2.5 rounded-[20px] rounded-tl-md border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-3.5 py-2.5 text-left shadow-xs transition hover:border-[var(--accent)]/45 active:scale-[0.985]"
                >
                    <span className="flex items-center gap-1" aria-hidden="true">
                        <span
                            className="sentinel-thought-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]"
                            style={{ animationDelay: "0ms" }}
                        />
                        <span
                            className="sentinel-thought-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]/80"
                            style={{ animationDelay: "180ms" }}
                        />
                        <span
                            className="sentinel-thought-dot h-1.5 w-1.5 rounded-full bg-[var(--accent)]/60"
                            style={{ animationDelay: "360ms" }}
                        />
                    </span>
                    <span className="sentinel-thought-shimmer truncate text-[13.5px] font-medium text-[var(--text-secondary)]">
                        {liveLabel}
                    </span>
                    {elapsedSecs >= 2 && (
                        <span className="shrink-0 font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                            {elapsedSecs}s
                        </span>
                    )}
                    {hasInspectableDetails && (
                        <ChevronRight
                            className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/75 transition-transform duration-200 group-hover:text-[var(--text-primary)] ${
                                expanded ? "rotate-90" : ""
                            }`}
                        />
                    )}
                </HapticTapButton>

                {/* Live hairline tool & Librarian activity strip (visible without expanding) */}
                {(stepTraces.length > 0 || activeTool || memoryBankSummary) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        {memoryBankSummary && memoryBankSummary.memories_count > 0 && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]">
                                <BookMarked
                                    className="h-3 w-3 shrink-0 text-[var(--accent)]"
                                    aria-hidden="true"
                                />
                                <span className="tabular-nums">
                                    {memoryBankSummary.memories_count}{" "}
                                    {memoryBankSummary.memories_count === 1 ? "memory" : "memories"}
                                </span>
                            </span>
                        )}
                        {stepTraces.slice(-4).map((tr, i) => (
                            <span
                                key={`pill-${i}-${tr.tool}`}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                            >
                                <Check
                                    className="h-3 w-3 shrink-0 text-[var(--status-ok)]"
                                    aria-hidden="true"
                                />
                                <span className="max-w-[160px] truncate">{friendlyActionName(tr.tool)}</span>
                                {typeof tr.duration_ms === "number" && tr.duration_ms > 0 && (
                                    <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                                        {tr.duration_ms >= 1000
                                            ? `${(tr.duration_ms / 1000).toFixed(1)}s`
                                            : `${Math.round(tr.duration_ms)}ms`}
                                    </span>
                                )}
                            </span>
                        ))}
                        {activeTool && (
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-medium text-[var(--accent)]">
                                <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden="true" />
                                <span className="max-w-[180px] truncate">
                                    {activeTool.label.replace(/…$/, "")}
                                </span>
                            </span>
                        )}
                    </div>
                )}

                <div
                    className="sentinel-collapse"
                    data-open={expanded ? "true" : "false"}
                    aria-hidden={!expanded}
                >
                    <div className="sentinel-collapse-inner">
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
                            {memoryBankSummary && <LibrarianCitationsBlock summary={memoryBankSummary} />}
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
                    </div>
                </div>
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
                {hasRealError && (
                    <span
                        className="h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--status-err)]"
                        title="A tool encountered an error — tap to inspect"
                    />
                )}
                {hasInspectableDetails && (
                    <ChevronRight
                        className={`h-3 w-3 shrink-0 opacity-70 transition-transform duration-200 ${
                            expanded ? "rotate-90" : ""
                        }`}
                    />
                )}
            </HapticTapButton>

            {hasInspectableDetails && (
                <div
                    className="sentinel-collapse"
                    data-open={expanded ? "true" : "false"}
                    aria-hidden={!expanded}
                >
                    <div className="sentinel-collapse-inner">
                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/75 px-3.5 py-2.5 text-[12.5px]">
                            {(model || routedTier) && (
                                <div className="flex flex-wrap items-center gap-1.5 text-[10.5px] text-[var(--text-muted)]">
                                    {routedTier && (
                                        <span className="rounded-full bg-[var(--accent-soft)] px-2 py-0.5 font-semibold text-[var(--accent)]">
                                            Auto · {routedTier === "deep" ? "Deep" : "Fast"}
                                        </span>
                                    )}
                                    {model && (
                                        <span className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-0.5 font-mono">
                                            {model}
                                        </span>
                                    )}
                                </div>
                            )}
                            {cleanThoughts.length > 0 && (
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
                            )}
                            {memoryBankSummary && <LibrarianCitationsBlock summary={memoryBankSummary} />}
                            {turnSteps.length > 0 && (
                                <div
                                    className={
                                        cleanThoughts.length > 0 || memoryBankSummary
                                            ? "border-t border-[var(--border-subtle)]/60 pt-2"
                                            : ""
                                    }
                                >
                                    <TurnWaterfallList steps={turnSteps} />
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
        </div>
    );
});

/**
 * Advances along complete word boundaries so streaming replies never break words
 * across lines mid-token or flash broken inline syntax.
 */
function advanceWordBoundaries(text: string, from: number, steps: number, flushPartialTail: boolean): number {
    const len = text.length;
    if (from >= len) return len;
    let pos = from;
    let remaining = steps;

    while (remaining > 0 && pos < len) {
        let next = pos;
        // Consume non-whitespace word characters
        while (next < len && !/\s/.test(text[next] ?? "")) {
            next++;
        }
        // Consume trailing whitespace (spaces / newlines) together with the word
        let afterWs = next;
        while (afterWs < len && /\s/.test(text[afterWs] ?? "")) {
            afterWs++;
        }

        // If we hit the live buffer tail with no trailing whitespace yet, hold very short partial
        // words for 1 frame so we never split a word across lines — unless done or long token.
        if (afterWs === next && next === len && !flushPartialTail && next - pos < 26) {
            break;
        }
        pos = afterWs;
        remaining--;
    }

    return pos;
}

function countRemainingWords(text: string, from: number): number {
    if (from >= text.length) return 0;
    const tail = text.slice(from).trim();
    if (!tail) return 0;
    return tail.split(/\s+/).length;
}

/**
 * Silky 60/120fps word-boundary streaming renderer.
 * Advances whole words at a fluid, velocity-smoothed cadence and pairs with
 * `AgentMarkdownMessage` (`streaming={true}`) so each newly revealed word softly
 * fades in without typewriter jitter or a blinking block cursor.
 */
export function SmoothStreamingReply({
    text,
    isDone = false,
    onCatchUp,
    render,
}: {
    text: string;
    isDone?: boolean;
    onCatchUp?: () => void;
    render: (visibleText: string, streaming: boolean) => ReactNode;
}) {
    const [visibleLen, setVisibleLen] = useState(0);
    const targetRef = useRef(text);
    const isDoneRef = useRef(isDone);
    const onCatchUpRef = useRef(onCatchUp);
    const caughtUpFiredRef = useRef(false);
    const wordBudgetRef = useRef(0);

    useEffect(() => {
        targetRef.current = text;
    }, [text]);

    useEffect(() => {
        isDoneRef.current = isDone;
    }, [isDone]);

    useEffect(() => {
        onCatchUpRef.current = onCatchUp;
    }, [onCatchUp]);

    useEffect(() => {
        let rafId = 0;
        let lastTime = performance.now();

        const tick = (now: number) => {
            const dt = Math.max(4, Math.min(50, now - lastTime));
            lastTime = now;

            setVisibleLen((prev) => {
                const full = targetRef.current;
                const done = isDoneRef.current;
                if (prev >= full.length) {
                    if (done && !caughtUpFiredRef.current) {
                        caughtUpFiredRef.current = true;
                        queueMicrotask(() => onCatchUpRef.current?.());
                    }
                    return full.length;
                }

                const remWords = countRemainingWords(full, prev);
                // Smoothly scale reveal cadence to backlog; glide swiftly to completion once done.
                const wordsPerSec = done
                    ? Math.max(110, remWords * 7)
                    : remWords > 36
                      ? 88
                      : remWords > 16
                        ? 54
                        : remWords > 6
                          ? 34
                          : 22;

                wordBudgetRef.current = Math.min(18, wordBudgetRef.current + (dt / 1000) * wordsPerSec);
                const wholeWords = Math.floor(wordBudgetRef.current);
                if (wholeWords <= 0) {
                    return prev;
                }

                const nextPos = advanceWordBoundaries(full, prev, wholeWords, done);
                if (nextPos === prev) {
                    return prev;
                }
                wordBudgetRef.current -= wholeWords;

                if (done && nextPos >= full.length && !caughtUpFiredRef.current) {
                    caughtUpFiredRef.current = true;
                    queueMicrotask(() => onCatchUpRef.current?.());
                }
                return nextPos;
            });

            rafId = window.requestAnimationFrame(tick);
        };

        rafId = window.requestAnimationFrame(tick);
        return () => window.cancelAnimationFrame(rafId);
    }, []);

    const slice = text.slice(0, visibleLen);
    if (!slice) return null;

    const stillStreaming = !isDone || visibleLen < text.length;
    return <div className="relative">{render(slice, stillStreaming)}</div>;
}
