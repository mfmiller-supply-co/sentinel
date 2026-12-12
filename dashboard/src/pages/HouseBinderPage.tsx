import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    CheckCircle2,
    ClipboardList,
    FileText,
    Printer,
    ShieldAlert,
    Wifi,
    Wrench,
    Zap,
} from "lucide-react";
import { api } from "../api/client";
import { HouseSubNav } from "../components/house/HouseShared";
import { Badge, Button, EmptyState, PageHeader, Section } from "../components/ui";

function formatDueDate(iso?: string | null): string {
    if (!iso) return "Scheduled";
    const d = new Date(iso);
    if (Number.isNaN(d.getTime())) return iso;
    return d.toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
}

export function HouseBinderPage() {
    const { data: binder, isLoading } = useQuery({
        queryKey: ["house-binder"],
        queryFn: api.getHouseBinder,
        staleTime: 30_000,
    });

    return (
        <div className="w-full space-y-5 pb-10">
            <div className="print:hidden">
                <HouseSubNav />
            </div>

            <PageHeader
                title="House Binder"
                description="Printable emergency shutoffs, breaker map with live device status, equipment specs, and house notes."
                actions={
                    <div className="flex items-center gap-2 print:hidden">
                        <Button size="sm" variant="primary" onClick={() => window.print()}>
                            <Printer className="h-3.5 w-3.5" />
                            Print / Save PDF
                        </Button>
                    </div>
                }
            />

            {isLoading ? (
                <div className="grid gap-4 sm:grid-cols-2">
                    <div className="h-44 animate-pulse rounded-2xl bg-[var(--bg-surface)]" />
                    <div className="h-44 animate-pulse rounded-2xl bg-[var(--bg-surface)]" />
                </div>
            ) : !binder ? (
                <EmptyState
                    title="House Binder unavailable"
                    description="Add equipment or electrical circuits in House Registry to generate your cheat sheet."
                />
            ) : (
                <div className="space-y-5">
                    {/* Summary KPI strip */}
                    <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Emergency &amp; Shutoffs
                            </div>
                            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                                {binder.summary.emergency_count}
                            </div>
                        </div>
                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Breaker Circuits
                            </div>
                            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                                {binder.summary.circuit_count}
                            </div>
                        </div>
                        <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Documented Equipment
                            </div>
                            <div className="mt-1 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                                {binder.summary.equipment_count}
                            </div>
                        </div>
                        <div
                            className={`rounded-2xl border p-3.5 ${
                                binder.summary.offline_linked_devices > 0
                                    ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/40"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                            }`}
                        >
                            <div className="text-[11px] font-medium text-[var(--text-muted)]">
                                Live Telemetry Alerts
                            </div>
                            <div className="mt-1 flex items-center gap-2 font-mono text-2xl font-semibold tabular-nums text-[var(--text-primary)]">
                                {binder.summary.offline_linked_devices}
                                {binder.summary.offline_linked_devices === 0 ? (
                                    <Badge tone="ok">All Online</Badge>
                                ) : (
                                    <Badge tone="warn">Attention</Badge>
                                )}
                            </div>
                        </div>
                    </div>

                    {/* 1. Emergency & Critical Shutoffs */}
                    <Section
                        title="Emergency Shutoffs & Critical Systems"
                        subtitle="Water, gas, electrical panels, HVAC, and sump systems"
                    >
                        {binder.emergency_shutoffs.length === 0 ? (
                            <p className="text-xs text-[var(--text-muted)]">
                                No shutoffs or critical panels tagged yet — add equipment in House Overview.
                            </p>
                        ) : (
                            <div className="grid gap-3 md:grid-cols-2">
                                {binder.emergency_shutoffs.map((item) => (
                                    <Link
                                        key={item.id}
                                        to="/house/assets/$assetId"
                                        params={{ assetId: item.id }}
                                        className={`group flex flex-col justify-between gap-2 rounded-xl border p-3.5 transition ${
                                            item.live_telemetry?.offline
                                                ? "border-[var(--status-warn)]/50 bg-[var(--status-warn-bg)]/25"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 hover:border-[var(--accent)]/50"
                                        }`}
                                    >
                                        <div className="space-y-1">
                                            <div className="flex flex-wrap items-center justify-between gap-2">
                                                <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                    <ShieldAlert className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                                    {item.name}
                                                </span>
                                                {item.live_telemetry && (
                                                    <Badge tone={item.live_telemetry.offline ? "warn" : "ok"}>
                                                        {item.live_telemetry.offline
                                                            ? `Offline · ${item.live_telemetry.name}`
                                                            : item.live_telemetry.power_watts
                                                              ? `Online · ${item.live_telemetry.power_watts}W`
                                                              : "Online"}
                                                    </Badge>
                                                )}
                                            </div>
                                            <div className="text-xs text-[var(--text-secondary)]">
                                                {[item.location, item.manufacturer, item.model]
                                                    .filter(Boolean)
                                                    .join(" · ") || item.category}
                                            </div>
                                            {item.purpose && (
                                                <p className="text-xs text-[var(--text-muted)]">
                                                    {item.purpose}
                                                </p>
                                            )}
                                            {item.notes.length > 0 && (
                                                <ul className="mt-1 space-y-0.5 text-[11.5px] text-[var(--text-secondary)]">
                                                    {item.notes.slice(0, 3).map((n, i) => (
                                                        <li key={i}>• {n}</li>
                                                    ))}
                                                </ul>
                                            )}
                                        </div>
                                    </Link>
                                ))}
                            </div>
                        )}
                    </Section>

                    {/* 2. Electrical Breaker Map + Live Telemetry */}
                    <Section
                        title="Breaker Map & Live Circuit Telemetry"
                        subtitle="Circuits linked to Sentinel devices light up automatically if a device drops offline"
                    >
                        {binder.breakers.length === 0 ? (
                            <p className="text-xs text-[var(--text-muted)]">
                                No electrical circuits documented yet.
                            </p>
                        ) : (
                            <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-3">
                                {binder.breakers.map((b) => (
                                    <div
                                        key={b.id}
                                        className={`rounded-xl border p-3 ${
                                            b.has_offline_device
                                                ? "border-[var(--status-warn)]/55 bg-[var(--status-warn-bg)]/30"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55"
                                        }`}
                                    >
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                    <Zap
                                                        className={`h-3.5 w-3.5 shrink-0 ${
                                                            b.has_offline_device
                                                                ? "text-[var(--status-warn)]"
                                                                : "text-[var(--accent)]"
                                                        }`}
                                                    />
                                                    <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                        {b.label}
                                                    </span>
                                                </div>
                                                <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                                    Slot{" "}
                                                    {b.positions.length > 0 ? b.positions.join("/") : "—"}
                                                    {b.amperes ? ` · ${b.amperes}A` : ""}
                                                    {b.pole_count > 1 ? ` · ${b.pole_count}-pole` : ""}
                                                    {b.live_watts ? ` · ${b.live_watts}W live` : ""}
                                                </div>
                                            </div>
                                            {b.has_offline_device ? (
                                                <Badge tone="warn">
                                                    <span className="inline-flex items-center gap-1">
                                                        <AlertTriangle className="h-3 w-3" /> Check
                                                    </span>
                                                </Badge>
                                            ) : b.fed_assets.some((f) => f.live_health) ? (
                                                <Badge tone="ok">
                                                    <span className="inline-flex items-center gap-1">
                                                        <CheckCircle2 className="h-3 w-3" /> Live
                                                    </span>
                                                </Badge>
                                            ) : null}
                                        </div>
                                        {b.fed_assets.length > 0 && (
                                            <div className="mt-2 flex flex-wrap gap-1">
                                                {b.fed_assets.map((fa) => (
                                                    <span
                                                        key={fa.asset_id}
                                                        className={`rounded-md border px-1.5 py-0.5 text-[10.5px] font-medium ${
                                                            fa.offline
                                                                ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                                        }`}
                                                    >
                                                        {fa.name}
                                                        {fa.offline ? " (offline)" : ""}
                                                    </span>
                                                ))}
                                            </div>
                                        )}
                                        {b.note && (
                                            <p className="mt-1.5 text-[11px] text-[var(--text-muted)]">
                                                {b.note}
                                            </p>
                                        )}
                                    </div>
                                ))}
                            </div>
                        )}
                    </Section>

                    {/* 3. Wi-Fi, House Notes & Maintenance */}
                    <div className="grid gap-5 lg:grid-cols-2">
                        <Section
                            title="Guest Wi-Fi & House Notes"
                            subtitle="Handy info for pet sitters, contractors, and visitors"
                        >
                            <div className="space-y-3">
                                {binder.guest_wifi && (
                                    <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3">
                                        <div className="flex items-center gap-2.5">
                                            <Wifi className="h-4.5 w-4.5 text-[var(--accent)]" />
                                            <div>
                                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                                    {binder.guest_wifi.ssid}
                                                </div>
                                                <div className="font-mono text-xs text-[var(--text-secondary)]">
                                                    {binder.guest_wifi.password || "Open network"}
                                                </div>
                                            </div>
                                        </div>
                                        <Badge tone="info">{binder.guest_wifi.security}</Badge>
                                    </div>
                                )}
                                {binder.house_notes.length === 0 ? (
                                    <p className="text-xs text-[var(--text-muted)]">
                                        Configure Guest Portal house notes under Settings → Guest Portal to
                                        include sitter/visitor instructions here.
                                    </p>
                                ) : (
                                    <div className="space-y-2">
                                        {binder.house_notes.map((n) => (
                                            <div
                                                key={n.id}
                                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 p-3"
                                            >
                                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                                    {n.title}
                                                </div>
                                                <p className="mt-1 whitespace-pre-wrap text-xs text-[var(--text-secondary)]">
                                                    {n.body}
                                                </p>
                                            </div>
                                        ))}
                                    </div>
                                )}
                            </div>
                        </Section>

                        <Section
                            title="Upcoming Maintenance"
                            subtitle="Next scheduled upkeep tasks across your home"
                        >
                            {binder.upcoming_maintenance.length === 0 ? (
                                <p className="text-xs text-[var(--text-muted)]">
                                    No open maintenance tasks right now.
                                </p>
                            ) : (
                                <div className="divide-y divide-[var(--border-subtle)]">
                                    {binder.upcoming_maintenance.map((t) => (
                                        <div
                                            key={t.id}
                                            className="flex items-center justify-between gap-3 py-2.5 first:pt-0 last:pb-0"
                                        >
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                                    <Wrench className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                    <span className="truncate">{t.title}</span>
                                                </div>
                                                {t.asset_name && (
                                                    <div className="text-[11px] text-[var(--text-muted)]">
                                                        {t.asset_name}
                                                    </div>
                                                )}
                                            </div>
                                            <Badge tone="info">{formatDueDate(t.next_due_at)}</Badge>
                                        </div>
                                    ))}
                                </div>
                            )}
                        </Section>
                    </div>

                    {/* 4. Equipment & Spec Quick Reference */}
                    {binder.equipment.length > 0 && (
                        <Section
                            title="Equipment, Filter Sizes & Model Reference"
                            subtitle="Fast lookup when ordering parts or talking to a technician"
                        >
                            <div className="overflow-x-auto">
                                <table className="w-full text-left text-xs">
                                    <thead>
                                        <tr className="border-b border-[var(--border-subtle)] text-[11px] text-[var(--text-muted)]">
                                            <th className="py-2 pr-3 font-medium">Equipment</th>
                                            <th className="py-2 pr-3 font-medium">Location</th>
                                            <th className="py-2 pr-3 font-medium">Make / Model</th>
                                            <th className="py-2 pr-3 font-medium">Serial</th>
                                            <th className="py-2 font-medium">Key Specs</th>
                                        </tr>
                                    </thead>
                                    <tbody className="divide-y divide-[var(--border-subtle)]/70">
                                        {binder.equipment.map((eq) => (
                                            <tr key={eq.id}>
                                                <td className="py-2 pr-3 font-semibold text-[var(--text-primary)]">
                                                    <Link
                                                        to="/house/assets/$assetId"
                                                        params={{ assetId: eq.id }}
                                                        className="inline-flex items-center gap-1.5 hover:text-[var(--accent)]"
                                                    >
                                                        <ClipboardList className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                        {eq.name}
                                                    </Link>
                                                </td>
                                                <td className="py-2 pr-3 text-[var(--text-secondary)]">
                                                    {eq.location || "—"}
                                                </td>
                                                <td className="py-2 pr-3 font-mono text-[11px] text-[var(--text-secondary)]">
                                                    {[eq.manufacturer, eq.model].filter(Boolean).join(" ") ||
                                                        "—"}
                                                </td>
                                                <td className="py-2 pr-3 font-mono text-[11px] text-[var(--text-muted)]">
                                                    {eq.serial || "—"}
                                                </td>
                                                <td className="py-2 text-[11px] text-[var(--text-secondary)]">
                                                    {eq.specs.length > 0
                                                        ? eq.specs
                                                              .slice(0, 3)
                                                              .map(
                                                                  (s) =>
                                                                      `${s.key}: ${String(s.value)}${s.unit ? ` ${s.unit}` : ""}`,
                                                              )
                                                              .join(" · ")
                                                        : "—"}
                                                </td>
                                            </tr>
                                        ))}
                                    </tbody>
                                </table>
                            </div>
                        </Section>
                    )}

                    <div className="flex items-center justify-between text-[11px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1">
                            <FileText className="h-3 w-3" />
                            Generated from Sentinel House Operations Registry
                        </span>
                        <span>{new Date(binder.generated_at).toLocaleString()}</span>
                    </div>
                </div>
            )}
        </div>
    );
}
