import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    Bell,
    Bookmark,
    CheckCircle2,
    Shield,
    Sparkles,
    Thermometer,
    Wrench,
} from "lucide-react";
import { api } from "../api/client";
import { Badge } from "../components/ui";

function formatShortTime(iso: string): string {
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return "";
    return d.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
}

export function DailyBriefingWidget() {
    const [hours, setHours] = useState<24 | 72>(24);
    const { data: briefing, isLoading } = useQuery({
        queryKey: ["daily-briefing", hours],
        queryFn: () => api.getDailyBriefing(hours),
        staleTime: 30_000,
    });

    if (isLoading && !briefing) {
        return <div className="h-40 animate-pulse rounded-xl bg-[var(--bg-subtle)]/50" />;
    }

    if (!briefing) {
        return (
            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] p-4 text-xs text-[var(--text-muted)]">
                Daily home briefing is unavailable right now.
            </div>
        );
    }

    const detectionEntries = Object.entries(briefing.security.detection_counts).slice(0, 4);
    const totalIssues =
        briefing.resilience.offline_count +
        briefing.resilience.degraded_integrations.length +
        briefing.resilience.failed_automations +
        briefing.house.overdue_maintenance.length;

    return (
        <div className="flex flex-1 flex-col justify-between gap-3">
            {/* Header Toggle */}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                    <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                    <span className="text-[13px] font-semibold text-[var(--text-primary)]">
                        While You Were Out
                    </span>
                    {totalIssues === 0 ? (
                        <Badge tone="ok">
                            <span className="inline-flex items-center gap-1">
                                <CheckCircle2 className="h-3 w-3" /> All Clear
                            </span>
                        </Badge>
                    ) : (
                        <Badge tone="warn">
                            <span className="inline-flex items-center gap-1">
                                <AlertTriangle className="h-3 w-3" /> {totalIssues} to check
                            </span>
                        </Badge>
                    )}
                </div>
                <div className="inline-flex rounded-lg bg-[var(--bg-subtle)] p-0.5 text-[11px]">
                    {([24, 72] as const).map((h) => (
                        <button
                            key={h}
                            type="button"
                            onClick={() => setHours(h)}
                            className={`cursor-pointer rounded-md px-2 py-0.5 font-semibold transition ${
                                hours === h
                                    ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {h}h
                        </button>
                    ))}
                </div>
            </div>

            {/* 4-Card Digest Grid */}
            <div className="grid gap-2.5 sm:grid-cols-2">
                {/* Security */}
                <Link
                    to="/security"
                    className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 transition hover:border-[var(--accent)]/50"
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <Shield className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Security &amp; Front Door
                        </span>
                        {briefing.security.total_bookmarks > 0 && (
                            <span className="inline-flex items-center gap-1 text-[10.5px] font-semibold text-[var(--status-warn)]">
                                <Bookmark className="h-3 w-3" /> {briefing.security.total_bookmarks}
                            </span>
                        )}
                    </div>
                    <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs">
                        <span className="inline-flex items-center gap-1 rounded-md bg-[var(--bg-canvas)]/75 px-2 py-0.5 font-medium text-[var(--text-primary)]">
                            <Bell className="h-3 w-3 text-[var(--accent)]" />
                            {briefing.security.doorbell_rings} rings
                        </span>
                        {detectionEntries.length > 0 ? (
                            detectionEntries.map(([k, count]) => (
                                <span
                                    key={k}
                                    className="rounded-md bg-[var(--bg-canvas)]/75 px-2 py-0.5 font-medium capitalize text-[var(--text-secondary)]"
                                >
                                    {count} {k}
                                </span>
                            ))
                        ) : (
                            <span className="text-[11.5px] text-[var(--text-muted)]">
                                Quiet — no smart detections
                            </span>
                        )}
                    </div>
                    {briefing.security.recent_highlights[0] && (
                        <div className="mt-1.5 truncate text-[11px] text-[var(--text-muted)]">
                            Latest: {briefing.security.recent_highlights[0].label} on{" "}
                            {briefing.security.recent_highlights[0].camera_name} ·{" "}
                            {formatShortTime(briefing.security.recent_highlights[0].timestamp)}
                        </div>
                    )}
                </Link>

                {/* Resilience & Outages */}
                <Link
                    to="/runtime"
                    className={`group rounded-xl border p-3 transition ${
                        briefing.resilience.offline_count > 0
                            ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/25 hover:border-[var(--status-warn)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 hover:border-[var(--accent)]/50"
                    }`}
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <AlertTriangle className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                            Resilience &amp; Devices
                        </span>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                            {briefing.resilience.automation_runs} rules ran
                        </span>
                    </div>
                    <div className="mt-1.5 text-xs text-[var(--text-primary)]">
                        {briefing.resilience.offline_count === 0 ? (
                            <span className="text-[var(--status-ok)]">
                                All devices online &amp; reachable
                            </span>
                        ) : (
                            <span>
                                <strong>{briefing.resilience.offline_count}</strong> unreachable{" "}
                                <span className="text-[var(--text-muted)]">
                                    (
                                    {briefing.resilience.offline_resources
                                        .slice(0, 2)
                                        .map((r) => r.name)
                                        .join(", ")}
                                    {briefing.resilience.offline_count > 2 ? "…" : ""})
                                </span>
                            </span>
                        )}
                    </div>
                    {briefing.resilience.failed_automations > 0 && (
                        <div className="mt-1 text-[11px] text-[var(--status-err)]">
                            {briefing.resilience.failed_automations} automation run
                            {briefing.resilience.failed_automations === 1 ? "" : "s"} had errors
                        </div>
                    )}
                </Link>

                {/* Climate Efficiency */}
                <Link
                    to="/climate"
                    className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 transition hover:border-[var(--accent)]/50"
                >
                    <div className="flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                        <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Climate &amp; Comfort
                    </div>
                    <div className="mt-1.5 text-xs text-[var(--text-primary)]">
                        {briefing.climate.thermostats.length === 0 ? (
                            <span className="text-[var(--text-muted)]">No thermostats linked</span>
                        ) : (
                            briefing.climate.thermostats
                                .slice(0, 2)
                                .map(
                                    (t) =>
                                        `${t.name}: ${t.current_temp_f?.toFixed(0) ?? "--"}°F (${t.hvac_mode})`,
                                )
                                .join(" · ")
                        )}
                    </div>
                    {briefing.climate.tips[0] && (
                        <div className="mt-1 truncate text-[11px] text-[var(--text-muted)]">
                            Tip: {briefing.climate.tips[0]}
                        </div>
                    )}
                </Link>

                {/* House Maintenance */}
                <Link
                    to="/house/binder"
                    className="group rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3 transition hover:border-[var(--accent)]/50"
                >
                    <div className="flex items-center justify-between gap-2">
                        <span className="inline-flex items-center gap-1.5 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <Wrench className="h-3.5 w-3.5 text-[var(--accent)]" />
                            House &amp; Binder
                        </span>
                        <span className="text-[10.5px] font-medium text-[var(--accent)]">Open Binder →</span>
                    </div>
                    <div className="mt-1.5 text-xs text-[var(--text-primary)]">
                        {briefing.house.overdue_maintenance.length > 0 ? (
                            <span className="text-[var(--status-warn)]">
                                {briefing.house.overdue_maintenance.length} overdue ·{" "}
                                {briefing.house.overdue_maintenance[0]?.title}
                            </span>
                        ) : briefing.house.upcoming_maintenance.length > 0 ? (
                            <span>Next up: {briefing.house.upcoming_maintenance[0]?.title}</span>
                        ) : (
                            <span className="text-[var(--text-muted)]">
                                Maintenance schedule is up to date
                            </span>
                        )}
                    </div>
                </Link>
            </div>
        </div>
    );
}
