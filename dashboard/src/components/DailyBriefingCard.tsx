import { Suspense, lazy, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Bell,
    BellRing,
    Camera,
    ChevronDown,
    ChevronUp,
    Flame,
    Play,
    RotateCcw,
    Rss,
    Send,
    ShieldAlert,
    Sparkles,
    Thermometer,
    Users,
    Wrench,
} from "lucide-react";
import { api, type BriefingScheduleConfig } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch } from "./ui";

const DailyBriefModal = lazy(() => import("./DailyBriefModal").then((m) => ({ default: m.DailyBriefModal })));

const DAILY_BRIEF_SEEN_KEY = "sentinel.daily_brief.seen_day_v1";

function hasSeenTodayBrief(): boolean {
    try {
        const d = new Date();
        const key = `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
        return localStorage.getItem(DAILY_BRIEF_SEEN_KEY) === key;
    } catch {
        return false;
    }
}

const BRIEFING_COLLAPSED_KEY = "sentinel.briefing_card_expanded_v1";

function formatHourLabel(h: number): string {
    const norm = ((h % 24) + 24) % 24;
    if (norm === 0) return "12:00 AM";
    if (norm < 12) return `${norm}:00 AM`;
    if (norm === 12) return "12:00 PM";
    return `${norm - 12}:00 PM`;
}

export function DailyBriefingCard() {
    const qc = useQueryClient();
    const [expanded, setExpanded] = useState<boolean>(() => {
        try {
            return localStorage.getItem(BRIEFING_COLLAPSED_KEY) === "1";
        } catch {
            return false;
        }
    });
    const [scheduleOpen, setScheduleOpen] = useState(false);
    const [briefModalOpen, setBriefModalOpen] = useState(false);
    const [seenToday, setSeenToday] = useState<boolean>(() => hasSeenTodayBrief());

    const { data: briefing } = useQuery({
        queryKey: ["daily-briefing", 24],
        queryFn: () => api.getDailyBriefing(24),
        staleTime: 60_000,
    });

    const { data: schedule } = useQuery({
        queryKey: ["briefing-schedule"],
        queryFn: () => api.getBriefingSchedule(),
        enabled: scheduleOpen,
        staleTime: 60_000,
    });

    const updateSchedule = useMutation({
        mutationFn: (cfg: BriefingScheduleConfig) => api.updateBriefingSchedule(cfg),
        onSuccess: (saved) => {
            qc.setQueryData(["briefing-schedule"], saved);
            toast.ok(saved.enabled ? "Daily briefing push schedule saved" : "Daily briefing pushes paused");
        },
        onError: () => toast.err("Failed to save briefing schedule"),
    });

    const sendTest = useMutation({
        mutationFn: () => api.sendBriefingNow(),
        onSuccess: (res) => {
            toast.ok(
                res.delivered > 0
                    ? `Sent briefing push to ${res.delivered} device${res.delivered === 1 ? "" : "s"}`
                    : "Briefing compiled (no subscribed push devices yet)",
            );
        },
        onError: () => toast.err("Could not send briefing push"),
    });

    if (!briefing) return null;

    const detections = briefing.security.total_detections;
    const rings = briefing.security.doorbell_rings;
    const offline = briefing.resilience.offline_count;
    const primaryTherm = briefing.climate.thermostats[0];
    const hvacPct = briefing.climate.hvac_runtime_pct;
    const overdueCount = briefing.house.overdue_maintenance.length;
    const upcomingCount = briefing.house.upcoming_maintenance.length;
    const unreadRss = briefing.reading?.unread_count ?? 0;
    const activePeople = briefing.presence?.active_count ?? 0;
    const aiCaptions = briefing.security.ai_captions ?? [];

    const toggleExpand = () => {
        setExpanded((prev) => {
            const next = !prev;
            try {
                localStorage.setItem(BRIEFING_COLLAPSED_KEY, next ? "1" : "0");
            } catch {
                // ignore
            }
            return next;
        });
    };

    const currentSchedule: BriefingScheduleConfig = schedule ?? {
        enabled: false,
        morning_hour: 7,
        evening_hour: 20,
        morning_enabled: true,
        evening_enabled: true,
    };

    return (
        <section className="sentinel-surface-card rounded-2xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)] px-3.5 py-2.5 transition sm:px-4">
            <div className="flex items-center justify-between gap-2">
                <button
                    type="button"
                    onClick={toggleExpand}
                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 overflow-hidden text-left"
                >
                    <div className="flex h-7 w-7 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Sparkles className="h-3.5 w-3.5" />
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1.5">
                            <span className="shrink-0 text-[13px] font-semibold tracking-tight text-[var(--text-primary)] sm:text-[12.5px]">
                                Briefing
                            </span>
                            {offline > 0 && (
                                <Badge tone="warn" className="hidden sm:inline-flex">
                                    {offline} offline
                                </Badge>
                            )}
                            {overdueCount > 0 && (
                                <Badge tone="err" className="hidden sm:inline-flex">
                                    {overdueCount} overdue
                                </Badge>
                            )}
                            <span className="hidden min-w-0 truncate text-[12px] text-[var(--text-muted)] sm:inline">
                                · {briefing.summary_line || `${detections} detections · ${unreadRss} unread`}
                            </span>
                        </div>
                        <p className="line-clamp-2 text-[11.5px] leading-snug text-[var(--text-muted)] sm:hidden">
                            {briefing.summary_line ||
                                `${detections} detections · ${unreadRss} unread stories`}
                        </p>
                    </div>
                </button>

                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={() => setBriefModalOpen(true)}
                        className={`relative inline-flex h-7 shrink-0 cursor-pointer items-center gap-1.5 whitespace-nowrap rounded-full border px-2.5 text-[11px] font-semibold transition active:scale-95 ${
                            !seenToday
                                ? "border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)] hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75 text-[var(--text-secondary)] hover:border-[var(--accent)]/50 hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {!seenToday ? (
                            <>
                                <Play className="h-2.5 w-2.5 fill-current" />
                                <span>Play Brief</span>
                            </>
                        ) : (
                            <>
                                <RotateCcw className="h-2.5 w-2.5" />
                                <span>Replay</span>
                            </>
                        )}
                    </button>
                    {expanded && (
                        <button
                            type="button"
                            onClick={() => setScheduleOpen((v) => !v)}
                            title="Configure morning/evening push briefing"
                            className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11px] font-medium transition ${
                                scheduleOpen
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Bell className="h-3 w-3" />
                            <span className="hidden sm:inline">Push</span>
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={toggleExpand}
                        aria-label={expanded ? "Collapse daily briefing" : "Expand daily briefing"}
                        className="inline-flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                    >
                        {expanded ? <ChevronUp className="h-4 w-4" /> : <ChevronDown className="h-4 w-4" />}
                    </button>
                </div>
            </div>

            {/* Mobile alert chips when collapsed so they never collide with Play Brief */}
            {!expanded && (offline > 0 || overdueCount > 0) && (
                <div className="mt-2 flex flex-wrap items-center gap-1.5 sm:hidden">
                    {offline > 0 && <Badge tone="warn">{offline} offline</Badge>}
                    {overdueCount > 0 && <Badge tone="err">{overdueCount} overdue</Badge>}
                </div>
            )}

            {/* Quick metric pills (shown when expanded so collapsed bar stays ultra-slim) */}
            {expanded && (
                <div className="mt-3 flex flex-wrap gap-1.5">
                    {offline > 0 && (
                        <Link
                            to="/resources"
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--status-warn)] transition hover:border-[var(--status-warn)]/60 sm:hidden"
                        >
                            <ShieldAlert className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                            <span>{offline} offline</span>
                        </Link>
                    )}
                    <Link
                        to="/security"
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                    >
                        <Camera className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>
                            {detections} detection{detections === 1 ? "" : "s"}
                            {rings > 0 ? ` · ${rings} ring${rings === 1 ? "" : "s"}` : ""}
                        </span>
                    </Link>
                    {primaryTherm && (
                        <Link
                            to="/climate"
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            <Thermometer className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                            <span>
                                {primaryTherm.current_temp_f !== null &&
                                primaryTherm.current_temp_f !== undefined
                                    ? `${Math.round(primaryTherm.current_temp_f)}°F`
                                    : primaryTherm.hvac_mode}
                                {hvacPct !== null && hvacPct !== undefined ? ` · HVAC ${hvacPct}%` : ""}
                            </span>
                        </Link>
                    )}
                    <Link
                        to="/reader"
                        className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                    >
                        <Rss className="h-3.5 w-3.5 text-[var(--status-info)]" />
                        <span>{unreadRss} unread RSS</span>
                    </Link>
                    {activePeople > 0 && (
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]">
                            <Users className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                            <span>
                                {activePeople} active device{activePeople === 1 ? "" : "s"}
                            </span>
                        </span>
                    )}
                    {(overdueCount > 0 || upcomingCount > 0) && (
                        <Link
                            to="/house"
                            className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            <Wrench className="h-3.5 w-3.5 text-[var(--status-err)]" />
                            <span>
                                {overdueCount > 0
                                    ? `${overdueCount} overdue`
                                    : `${upcomingCount} upcoming maintenance`}
                            </span>
                        </Link>
                    )}
                </div>
            )}

            {/* Inline Morning / Evening Push Digest Schedule Drawer */}
            {scheduleOpen && (
                <div className="mt-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-2">
                            <BellRing className="h-4 w-4 text-[var(--accent)]" />
                            <div>
                                <div className="text-[12.5px] font-semibold text-[var(--text-primary)]">
                                    Scheduled Push Briefings
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Automatically push a crisp digest to subscribed phones each morning &
                                    evening.
                                </div>
                            </div>
                        </div>
                        <IosSwitch
                            checked={currentSchedule.enabled}
                            onChange={(checked) =>
                                updateSchedule.mutate({ ...currentSchedule, enabled: checked })
                            }
                            ariaLabel="Enable scheduled push briefings"
                        />
                    </div>
                    <div className="mt-3 flex flex-wrap items-center gap-3 text-[12px]">
                        <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <span>Morning:</span>
                            <select
                                value={currentSchedule.morning_hour}
                                onChange={(e) =>
                                    updateSchedule.mutate({
                                        ...currentSchedule,
                                        morning_hour: Number(e.target.value),
                                    })
                                }
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
                            >
                                {[5, 6, 7, 8, 9, 10].map((h) => (
                                    <option key={h} value={h}>
                                        {formatHourLabel(h)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <label className="flex items-center gap-1.5 text-[var(--text-secondary)]">
                            <span>Evening:</span>
                            <select
                                value={currentSchedule.evening_hour}
                                onChange={(e) =>
                                    updateSchedule.mutate({
                                        ...currentSchedule,
                                        evening_hour: Number(e.target.value),
                                    })
                                }
                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
                            >
                                {[17, 18, 19, 20, 21, 22].map((h) => (
                                    <option key={h} value={h}>
                                        {formatHourLabel(h)}
                                    </option>
                                ))}
                            </select>
                        </label>
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={sendTest.isPending}
                            onClick={() => sendTest.mutate()}
                            className="ml-auto"
                        >
                            <Send className="h-3.5 w-3.5" />
                            <span>{sendTest.isPending ? "Sending…" : "Send Now"}</span>
                        </Button>
                    </div>
                </div>
            )}

            {/* Expanded Highlights */}
            {expanded && (
                <div className="mt-3.5 grid gap-3 border-t border-[var(--border-subtle)]/70 pt-3.5 md:grid-cols-3">
                    {/* Column 1: Camera Highlights & AI Captions */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            <span>Recent Activity</span>
                            <Link to="/security" className="text-[var(--accent)] hover:underline">
                                Cameras →
                            </Link>
                        </div>
                        {aiCaptions.length > 0 ? (
                            <div className="space-y-1.5">
                                {aiCaptions.slice(0, 4).map((c) => (
                                    <Link
                                        key={c.id}
                                        to="/security"
                                        search={{
                                            camera: c.resource_id,
                                            mode: "timeline",
                                            ts: c.timestamp_ms,
                                            event: c.event_id ?? undefined,
                                        }}
                                        className="block rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-2 transition hover:border-[var(--accent)]/60"
                                    >
                                        <div className="flex items-center justify-between gap-2 text-[11px] font-semibold text-[var(--text-primary)]">
                                            <span className="truncate">{c.camera_name}</span>
                                            <span className="shrink-0 font-mono text-[10px] text-[var(--text-muted)]">
                                                {new Date(c.timestamp_ms).toLocaleTimeString([], {
                                                    hour: "numeric",
                                                    minute: "2-digit",
                                                })}
                                            </span>
                                        </div>
                                        <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-secondary)]">
                                            {c.caption}
                                        </p>
                                    </Link>
                                ))}
                            </div>
                        ) : briefing.security.recent_highlights.length > 0 ? (
                            <div className="space-y-1.5">
                                {briefing.security.recent_highlights.slice(0, 4).map((h) => (
                                    <Link
                                        key={h.id}
                                        to="/security"
                                        search={
                                            h.resource_id
                                                ? {
                                                      camera: h.resource_id,
                                                      mode: "timeline",
                                                      ts: h.timestamp_ms,
                                                      ...(h.event_id ? { event: h.event_id } : {}),
                                                  }
                                                : {}
                                        }
                                        className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 text-[12px] transition hover:border-[var(--accent)]/60"
                                    >
                                        <span className="truncate text-[var(--text-primary)]">
                                            <span className="font-semibold capitalize">{h.label}</span> ·{" "}
                                            {h.camera_name}
                                        </span>
                                        <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {new Date(h.timestamp_ms).toLocaleTimeString([], {
                                                hour: "numeric",
                                                minute: "2-digit",
                                            })}
                                        </span>
                                    </Link>
                                ))}
                            </div>
                        ) : (
                            <p className="text-[12px] text-[var(--text-muted)]">
                                Quiet perimeter over the last 24 hours.
                            </p>
                        )}
                    </div>

                    {/* Column 2: Climate, Resilience & House Tasks */}
                    <div className="space-y-2">
                        <div className="text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            Home Health & Climate
                        </div>
                        <div className="space-y-1.5 text-[12px]">
                            {briefing.climate.tips.slice(0, 2).map((tip) => (
                                <div
                                    key={tip}
                                    className="flex items-start gap-2 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 text-[var(--text-secondary)]"
                                >
                                    <Flame className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-warn)]" />
                                    <span>{tip}</span>
                                </div>
                            ))}
                            {briefing.house.overdue_maintenance.slice(0, 2).map((task) => (
                                <Link
                                    key={task.id}
                                    to="/house"
                                    className="flex items-start gap-2 rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)]/60 px-2.5 py-1.5 text-[var(--text-primary)] hover:border-[var(--status-err)]"
                                >
                                    <ShieldAlert className="mt-0.5 h-3.5 w-3.5 shrink-0 text-[var(--status-err)]" />
                                    <span className="truncate">Overdue: {task.title}</span>
                                </Link>
                            ))}
                            {briefing.climate.tips.length === 0 &&
                                briefing.house.overdue_maintenance.length === 0 && (
                                    <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-2 text-[var(--text-secondary)]">
                                        {offline === 0
                                            ? "All devices healthy, climate balanced, and no overdue house maintenance."
                                            : `${offline} device${offline === 1 ? "" : "s"} currently need attention.`}
                                    </div>
                                )}
                        </div>
                    </div>

                    {/* Column 3: Top Unread RSS Stories */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-[11px] font-semibold tracking-wider text-[var(--text-muted)] uppercase">
                            <span>Top Unread Stories</span>
                            <Link to="/reader" className="text-[var(--accent)] hover:underline">
                                Reader →
                            </Link>
                        </div>
                        {(briefing.reading?.top_unread ?? []).length > 0 ? (
                            <div className="space-y-1.5">
                                {(briefing.reading?.top_unread ?? []).slice(0, 4).map((art) => (
                                    <Link
                                        key={art.id}
                                        to="/reader"
                                        className="block rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-2.5 py-1.5 transition hover:border-[var(--accent)]/60"
                                    >
                                        <div className="line-clamp-1 text-[12px] font-medium text-[var(--text-primary)]">
                                            {art.title}
                                        </div>
                                        <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                            {art.feed_title}
                                        </div>
                                    </Link>
                                ))}
                            </div>
                        ) : (
                            <p className="text-[12px] text-[var(--text-muted)]">
                                All caught up on your RSS feeds.
                            </p>
                        )}
                    </div>
                </div>
            )}
            {briefModalOpen && (
                <Suspense fallback={null}>
                    <DailyBriefModal
                        open={briefModalOpen}
                        onClose={() => {
                            setBriefModalOpen(false);
                            setSeenToday(true);
                        }}
                    />
                </Suspense>
            )}
        </section>
    );
}
