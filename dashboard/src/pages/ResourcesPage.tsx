import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Camera,
    ChevronRight,
    Cpu,
    Lightbulb,
    Network,
    PlugZap,
    Search,
    Thermometer,
    Wifi,
} from "lucide-react";
import { api } from "../api/client";
import { Badge, EmptyState, PageHeader, StatusDot, formatAppleHomeMode, healthTone } from "../components/ui";

function formatKindLabel(kind: string): string {
    return kind.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

function deviceIcon(kind: string) {
    const k = kind.toLowerCase();
    if (k.includes("camera") || k.includes("doorbell")) return Camera;
    if (k.includes("light") || k.includes("lamp")) return Lightbulb;
    if (k.includes("thermostat") || k.includes("climate") || k.includes("sensor")) return Thermometer;
    if (k.includes("network") || k.includes("gateway") || k.includes("switch") || k.includes("access_point"))
        return Network;
    if (k.includes("plug") || k.includes("outlet") || k.includes("appliance")) return PlugZap;
    if (k.includes("compute") || k.includes("server")) return Cpu;
    return Wifi;
}

export function ResourcesPage() {
    const { data: resources = [], isLoading } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });
    const [search, setSearch] = useState("");
    const [kindFilter, setKindFilter] = useState("all");

    const kinds = useMemo(
        () => ["all", ...Array.from(new Set(resources.map((r) => r.kind))).sort()],
        [resources],
    );

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return resources
            .filter((r) => {
                if (kindFilter !== "all" && r.kind !== kindFilter) return false;
                if (!q) return true;
                return (
                    r.name.toLowerCase().includes(q) ||
                    (r.model ?? "").toLowerCase().includes(q) ||
                    (r.manufacturer ?? "").toLowerCase().includes(q) ||
                    r.kind.toLowerCase().includes(q)
                );
            })
            .sort((a, b) => a.name.localeCompare(b.name));
    }, [resources, search, kindFilter]);

    return (
        <div className="w-full space-y-5 pb-8">
            <PageHeader
                title="All Devices"
                description={`${resources.length} discovered cameras, lights, thermostats, switches, and hubs.`}
            />

            <div className="space-y-3">
                <div className="relative">
                    <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                    <input
                        type="search"
                        value={search}
                        onChange={(e) => setSearch(e.target.value)}
                        placeholder="Search by device name, brand, or model…"
                        className="h-11 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 pl-10 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:text-sm"
                    />
                </div>

                {kinds.length > 2 && (
                    <div className="no-scrollbar flex items-center gap-1.5 overflow-x-auto pb-0.5">
                        {kinds.map((k) => {
                            const active = kindFilter === k;
                            return (
                                <button
                                    key={k}
                                    type="button"
                                    onClick={() => setKindFilter(k)}
                                    className={`min-h-[44px] sm:min-h-0 shrink-0 cursor-pointer rounded-full border px-3 py-1.5 text-xs font-semibold transition ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {k === "all" ? `All (${resources.length})` : formatKindLabel(k)}
                                </button>
                            );
                        })}
                    </div>
                )}
            </div>

            {isLoading ? (
                <div className="py-12 text-center text-xs text-[var(--text-muted)]">Loading devices…</div>
            ) : filtered.length === 0 ? (
                <EmptyState
                    title="No matching devices"
                    description="Try a different search term or type filter."
                />
            ) : (
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {filtered.map((r) => {
                        const Icon = deviceIcon(r.kind);
                        const ah = formatAppleHomeMode(r.apple_home_mode);
                        return (
                            <Link
                                key={r.id}
                                to="/resources/$resourceId"
                                params={{ resourceId: r.id }}
                                className="sentinel-surface-card sentinel-cv-card group flex flex-col justify-between gap-3 rounded-2xl p-4 transition hover:border-[var(--accent)] active:scale-[0.99]"
                            >
                                <div className="flex items-start justify-between gap-2.5">
                                    <div className="flex min-w-0 items-center gap-3">
                                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <Icon className="h-5 w-5" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="truncate text-[14.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                {r.name}
                                            </div>
                                            <div className="truncate text-xs text-[var(--text-muted)]">
                                                {[r.manufacturer, r.model].filter(Boolean).join(" ") ||
                                                    formatKindLabel(r.kind)}
                                            </div>
                                        </div>
                                    </div>
                                    <ChevronRight className="mt-1 h-4 w-4 shrink-0 text-[var(--text-muted)] transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)]" />
                                </div>

                                <div className="flex flex-wrap items-center justify-between gap-1.5 border-t border-[var(--border-subtle)]/70 pt-2.5">
                                    <div className="flex items-center gap-1.5 text-xs">
                                        <StatusDot
                                            tone={
                                                r.health === "healthy"
                                                    ? "ok"
                                                    : r.health === "degraded"
                                                      ? "warn"
                                                      : "err"
                                            }
                                        />
                                        <Badge tone={healthTone(r.health)}>{r.health}</Badge>
                                    </div>
                                    <Badge tone={ah.tone}>{ah.label}</Badge>
                                </div>
                            </Link>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
