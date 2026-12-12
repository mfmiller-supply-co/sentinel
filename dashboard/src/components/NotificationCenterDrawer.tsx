import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate, useRouter } from "@tanstack/react-router";
import {
    AlertTriangle,
    Bell,
    BellOff,
    CheckCheck,
    CheckCircle2,
    Home,
    Shield,
    Sparkles,
    Trash2,
    Wrench,
    X,
} from "lucide-react";
import { api, type NotificationItem } from "../api/client";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { hapticTap } from "../pwa/nativeCapabilities";

type FilterTab = "all" | "security" | "home" | "system";

function formatAge(iso: string): string {
    const ms = Date.parse(iso);
    if (!Number.isFinite(ms)) return "";
    const diffSec = Math.max(0, Math.floor((Date.now() - ms) / 1000));
    if (diffSec < 60) return "now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h`;
    const days = Math.floor(hrs / 24);
    return `${days}d`;
}

function groupByRecency(items: NotificationItem[]): Array<{ label: string; items: NotificationItem[] }> {
    const now = new Date();
    const startToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
    const startYesterday = startToday - 86_400_000;

    const today: NotificationItem[] = [];
    const yesterday: NotificationItem[] = [];
    const earlier: NotificationItem[] = [];

    for (const it of items) {
        const ts = Date.parse(it.timestamp);
        if (ts >= startToday) today.push(it);
        else if (ts >= startYesterday) yesterday.push(it);
        else earlier.push(it);
    }

    const groups: Array<{ label: string; items: NotificationItem[] }> = [];
    if (today.length > 0) groups.push({ label: "Today", items: today });
    if (yesterday.length > 0) groups.push({ label: "Yesterday", items: yesterday });
    if (earlier.length > 0) groups.push({ label: "Earlier", items: earlier });
    return groups;
}

function CategoryIcon({ item }: { item: NotificationItem }) {
    if (item.category === "security") return <Shield className="h-4 w-4" />;
    if (item.category === "maintenance") return <Wrench className="h-4 w-4" />;
    if (item.category === "system") {
        return item.severity === "ok" ? (
            <CheckCircle2 className="h-4 w-4" />
        ) : (
            <AlertTriangle className="h-4 w-4" />
        );
    }
    return <Home className="h-4 w-4" />;
}

function severityColor(sev: string): string {
    if (sev === "err") return "var(--status-err)";
    if (sev === "warn") return "var(--status-warn)";
    if (sev === "ok") return "var(--status-ok)";
    return "var(--accent)";
}

export function NotificationCenterDrawer({
    open,
    onClose,
    onOpenDailyBrief,
}: {
    open: boolean;
    onClose: () => void;
    onOpenDailyBrief?: () => void;
}) {
    const navigate = useNavigate();
    const router = useRouter();
    const qc = useQueryClient();
    const [tab, setTab] = useState<FilterTab>("all");

    const swipe = useSwipeToDismiss({
        onDismiss: onClose,
        enabled: open,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.16,
        mobileOnly: true,
    });

    const { data: feed, isLoading } = useQuery({
        queryKey: ["notifications"],
        queryFn: () => api.listNotifications(70),
        enabled: open,
        staleTime: 10_000,
    });

    const markReadMut = useMutation({
        mutationFn: api.markNotificationsRead,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["notifications"] });
        },
    });

    const dismissMut = useMutation({
        mutationFn: api.dismissNotifications,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["notifications"] });
        },
    });

    useEffect(() => {
        if (!open) return;
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") swipe.dismissAnimated();
        };
        window.addEventListener("keydown", onKey);
        return () => window.removeEventListener("keydown", onKey);
    }, [open, swipe]);

    const items = useMemo(() => feed?.items ?? [], [feed]);

    const counts = useMemo(() => {
        let security = 0;
        let home = 0;
        let system = 0;
        for (const it of items) {
            if (it.category === "security") security += 1;
            else if (it.category === "system" || it.category === "maintenance") system += 1;
            else home += 1;
        }
        return { all: items.length, security, home, system };
    }, [items]);

    const filtered = useMemo(() => {
        if (tab === "all") return items;
        if (tab === "security") return items.filter((i) => i.category === "security");
        if (tab === "system") {
            return items.filter((i) => i.category === "system" || i.category === "maintenance");
        }
        return items.filter((i) => i.category === "home");
    }, [items, tab]);

    const groups = useMemo(() => groupByRecency(filtered), [filtered]);
    const unreadCount = feed?.unread_count ?? 0;

    if (!open) return null;

    const handleSelectItem = (item: NotificationItem) => {
        hapticTap("light");
        if (item.unread) {
            markReadMut.mutate({ id: item.id });
        }
        onClose();
        if (item.title.toLowerCase().includes("daily home briefing") && onOpenDailyBrief) {
            onOpenDailyBrief();
            return;
        }
        if (item.route.includes("?") || item.route.includes("#")) {
            void router.navigate({ href: item.route });
        } else {
            void navigate({ to: item.route });
        }
    };

    const drawerContent = (
        <div
            role="dialog"
            aria-modal="true"
            aria-label="Notification Center"
            className="fixed inset-0 z-[95] flex items-end justify-center sm:items-start sm:justify-end sm:p-4 sm:pt-16"
        >
            {/* Backdrop */}
            <div
                ref={swipe.overlayRef}
                onClick={swipe.dismissAnimated}
                aria-hidden="true"
                className="sentinel-backdrop-in fixed inset-0 bg-black/45 backdrop-blur-[2px] sm:bg-black/20 sm:backdrop-blur-none"
            />

            {/* Responsive Surface: Bidirectional Detent Bottom Sheet on Mobile, Floating Popover Card on Desktop */}
            <aside
                ref={swipe.sheetRef}
                className="sentinel-responsive-sheet-in sentinel-glass-sheet relative z-10 flex max-h-[90dvh] w-full flex-col rounded-t-[24px] border-t border-[var(--border-strong)]/70 shadow-2xl sm:max-h-[min(78dvh,640px)] sm:w-[400px] sm:rounded-2xl sm:border sm:border-[var(--border-strong)]/75"
            >
                {/* Swipeable Handle + Header + Filter Tabs Zone */}
                <div ref={swipe.handleRef} className="shrink-0 touch-none select-none">
                    {/* Mobile Drag Handle */}
                    <div className="flex justify-center pt-2.5 pb-1 sm:hidden">
                        <span className="h-1 w-10 rounded-full bg-[var(--border-strong)]/80" />
                    </div>

                    {/* Header */}
                    <div className="flex items-center justify-between gap-2 px-4 pt-3 pb-2.5 sm:px-5 sm:pt-4">
                        <div className="flex items-center gap-2.5">
                            <span className="flex h-8 w-8 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Bell className="h-4 w-4" />
                            </span>
                            <div>
                                <div className="flex items-center gap-2">
                                    <h2 className="text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                                        Notifications
                                    </h2>
                                    {unreadCount > 0 && (
                                        <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 font-mono text-[10.5px] font-bold text-[var(--accent-fg)]">
                                            {unreadCount} new
                                        </span>
                                    )}
                                </div>
                            </div>
                        </div>

                        <div className="flex items-center gap-1">
                            {unreadCount > 0 && (
                                <button
                                    type="button"
                                    onClick={() => markReadMut.mutate({ mark_all: true })}
                                    title="Mark all read"
                                    className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 text-[11px] font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                >
                                    <CheckCheck className="h-3.5 w-3.5" />
                                    Read all
                                </button>
                            )}
                            {items.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => dismissMut.mutate({ clear_all: true })}
                                    title="Clear notifications"
                                    aria-label="Clear all notifications"
                                    className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-muted)] transition hover:border-[var(--status-err)]/50 hover:text-[var(--status-err)]"
                                >
                                    <Trash2 className="h-3.5 w-3.5" />
                                </button>
                            )}
                            <button
                                type="button"
                                onClick={swipe.dismissAnimated}
                                aria-label="Close Notification Center"
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                            >
                                <X className="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                    {/* Filter Tabs */}
                    <div className="flex items-center gap-1.5 px-4 pb-3 sm:px-5">
                        {(
                            [
                                { id: "all", label: "All" },
                                { id: "security", label: "Security" },
                                { id: "home", label: "Home" },
                                { id: "system", label: "System" },
                            ] as const
                        ).map((opt) => {
                            const active = tab === opt.id;
                            const count = counts[opt.id];
                            return (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setTab(opt.id)}
                                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition ${
                                        active
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span>{opt.label}</span>
                                    {count > 0 && (
                                        <span className="font-mono text-[10px] opacity-80">{count}</span>
                                    )}
                                </button>
                            );
                        })}
                    </div>
                </div>

                {/* Notification Feed */}
                <div
                    ref={swipe.bodyRef}
                    className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-16 sm:px-5 sm:pb-4"
                >
                    {isLoading && items.length === 0 ? (
                        <div className="space-y-2.5 pt-2">
                            {[1, 2, 3, 4].map((n) => (
                                <div
                                    key={n}
                                    className="h-16 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/60"
                                />
                            ))}
                        </div>
                    ) : groups.length === 0 ? (
                        <div className="flex flex-col items-center justify-center py-16 text-center">
                            <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--bg-subtle)] text-[var(--text-muted)]">
                                <BellOff className="h-5 w-5" />
                            </span>
                            <p className="mt-3 text-sm font-semibold text-[var(--text-primary)]">
                                You&apos;re all caught up
                            </p>
                            <p className="mt-1 max-w-[240px] text-xs text-[var(--text-muted)]">
                                Doorbell rings, smart camera detections, arrivals, maintenance due dates, and
                                system alerts appear here.
                            </p>
                        </div>
                    ) : (
                        <div className="space-y-4">
                            {groups.map((grp) => (
                                <div key={grp.label} className="space-y-1.5">
                                    <div className="px-1 text-[10.5px] font-bold uppercase tracking-[0.12em] text-[var(--text-muted)]">
                                        {grp.label}
                                    </div>
                                    <div className="space-y-1.5">
                                        {grp.items.map((item) => {
                                            const tone = severityColor(item.severity);
                                            return (
                                                <div
                                                    key={item.id}
                                                    className={`group relative flex items-start gap-2.5 rounded-2xl border p-3 transition ${
                                                        item.unread
                                                            ? "border-[var(--accent)]/35 bg-[var(--bg-surface)]/95"
                                                            : "border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/55 opacity-85 hover:opacity-100"
                                                    }`}
                                                >
                                                    <button
                                                        type="button"
                                                        onClick={() => handleSelectItem(item)}
                                                        className="flex min-w-0 flex-1 cursor-pointer items-start gap-2.5 text-left"
                                                    >
                                                        <span
                                                            className="relative mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl"
                                                            style={{
                                                                backgroundColor: `color-mix(in srgb, ${tone} 15%, transparent)`,
                                                                color: tone,
                                                            }}
                                                        >
                                                            <CategoryIcon item={item} />
                                                            {item.unread && (
                                                                <span className="absolute -top-0.5 -right-0.5 h-2.5 w-2.5 rounded-full bg-[var(--accent)] ring-2 ring-[var(--bg-surface)]" />
                                                            )}
                                                        </span>
                                                        <div className="min-w-0 flex-1">
                                                            <div className="flex items-baseline justify-between gap-2">
                                                                <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                                    {item.title}
                                                                </span>
                                                                <span className="shrink-0 font-mono text-[10.5px] text-[var(--text-muted)]">
                                                                    {formatAge(item.timestamp)}
                                                                </span>
                                                            </div>
                                                            <p className="mt-0.5 line-clamp-2 text-[11.5px] text-[var(--text-muted)]">
                                                                {item.subtitle}
                                                            </p>
                                                        </div>
                                                    </button>
                                                    <button
                                                        type="button"
                                                        aria-label={`Dismiss ${item.title}`}
                                                        onClick={() => dismissMut.mutate({ id: item.id })}
                                                        className="mt-0.5 flex h-6 w-6 shrink-0 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] opacity-60 transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)] hover:opacity-100 sm:opacity-0 sm:group-hover:opacity-100"
                                                    >
                                                        <X className="h-3 w-3" />
                                                    </button>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            ))}
                        </div>
                    )}
                </div>

                {/* Footer Quick Actions */}
                <div className="safe-pb flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 px-4 py-3 sm:px-5">
                    {onOpenDailyBrief && (
                        <button
                            type="button"
                            onClick={() => {
                                onClose();
                                onOpenDailyBrief();
                            }}
                            className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/60 px-3 py-1.5 text-[11.5px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                        >
                            <Sparkles className="h-3.5 w-3.5" />
                            Play Daily Brief
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => {
                            onClose();
                            void navigate({ to: "/activity" });
                        }}
                        className="ml-auto cursor-pointer text-[11.5px] font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)]"
                    >
                        Full Activity Log →
                    </button>
                </div>
            </aside>
        </div>
    );

    if (typeof document === "undefined") return drawerContent;
    return createPortal(drawerContent, document.body);
}
