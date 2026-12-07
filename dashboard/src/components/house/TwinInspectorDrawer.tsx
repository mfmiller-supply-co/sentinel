import { Link } from "@tanstack/react-router";
import {
    ArrowDownRight,
    ArrowUpRight,
    CheckCircle2,
    Cpu,
    Crosshair,
    ExternalLink,
    MapPin,
    Wrench,
    X,
} from "lucide-react";
import { Badge, Button } from "../ui";
import { TWIN_TO_HOUSE_REGISTRY_MAP, type TwinEquipmentItem, type TwinServicePage } from "./twinTypes";

function parseSpecs(item: TwinEquipmentItem, page?: TwinServicePage): Array<[string, string]> {
    const out: Array<[string, string]> = [];
    const seen = new Set<string>();
    const addObj = (obj: Record<string, unknown> | undefined) => {
        if (!obj) return;
        for (const [k, v] of Object.entries(obj)) {
            if (v === null || v === undefined || v === "" || seen.has(k)) continue;
            seen.add(k);
            const label = k.replaceAll("_", " ").replace(/\b\w/g, (ch) => ch.toUpperCase());
            const val =
                typeof v === "string" || typeof v === "number" || typeof v === "boolean"
                    ? String(v)
                    : JSON.stringify(v);
            out.push([label, val]);
        }
    };

    addObj(page?.specs);
    if (item.asset.specs_json) {
        try {
            const parsed = JSON.parse(item.asset.specs_json);
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
                addObj(parsed as Record<string, unknown>);
            }
        } catch {
            // ignore non-JSON specs
        }
    }
    return out;
}

export function TwinInspectorDrawer({
    item,
    servicePage,
    fullscreen = false,
    onFocus,
    onSelectAssetId,
    onClose,
}: {
    item: TwinEquipmentItem;
    servicePage?: TwinServicePage;
    fullscreen?: boolean;
    onFocus: () => void;
    onSelectAssetId: (assetId: string) => void;
    onClose: () => void;
}) {
    const asset = servicePage?.asset ?? item.asset;
    const registryLink = TWIN_TO_HOUSE_REGISTRY_MAP[asset.id];
    const specs = parseSpecs(item, servicePage);
    const upstream = servicePage?.upstream ?? [];
    const downstream = servicePage?.downstream ?? [];
    const parts = servicePage?.parts ?? [];
    const maintenance = servicePage?.maintenance ?? [];

    return (
        <aside
            aria-label={`Inspect ${asset.name}`}
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-3 bottom-20 z-30 flex max-h-[54dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[356px] ${
                fullscreen ? "md:right-4" : "md:right-16"
            }`}
        >
            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-2.5 border-b border-[var(--border-subtle)]/80 px-4 py-3.5">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        {asset.asset_category && (
                            <Badge tone="accent">{asset.asset_category.replaceAll("_", " ")}</Badge>
                        )}
                        {item.verification_tier === "measured" && (
                            <Badge tone="ok">
                                <CheckCircle2 className="h-3 w-3" />
                                Measured
                            </Badge>
                        )}
                    </div>
                    <h2 className="mt-1.5 truncate text-[15.5px] font-semibold leading-snug text-[var(--text-primary)]">
                        {asset.name}
                    </h2>
                    {item.room_name && (
                        <div className="mt-0.5 flex items-center gap-1 text-xs text-[var(--text-muted)]">
                            <MapPin className="h-3 w-3 shrink-0" />
                            <span className="truncate">{item.room_name}</span>
                        </div>
                    )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                    <Button
                        size="sm"
                        variant="secondary"
                        onClick={onFocus}
                        title="Focus 3D camera on this equipment"
                    >
                        <Crosshair className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Focus
                    </Button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close inspector"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Scrollable Details Body */}
            <div className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain p-4 text-xs">
                {/* Direct 1:1 House Registry Links */}
                {registryLink && (
                    <div className="space-y-2 rounded-xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/35 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                <Cpu className="h-3.5 w-3.5" />
                                House Registry Record
                            </span>
                        </div>
                        <Link
                            to="/house/assets/$assetId"
                            params={{ assetId: registryLink.primaryAssetId }}
                            className="flex items-center justify-between gap-2 rounded-lg bg-[var(--accent)] px-3 py-2 text-xs font-semibold text-[var(--accent-fg)] shadow-xs transition hover:brightness-110"
                        >
                            <span>Open Manuals, Todos &amp; History</span>
                            <ExternalLink className="h-3.5 w-3.5 shrink-0" />
                        </Link>
                        {registryLink.relatedAssetIds && registryLink.relatedAssetIds.length > 0 && (
                            <div className="flex flex-wrap gap-1.5 pt-0.5">
                                {registryLink.relatedAssetIds.map((rel) => (
                                    <Link
                                        key={rel.id}
                                        to="/house/assets/$assetId"
                                        params={{ assetId: rel.id }}
                                        className="inline-flex items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                    >
                                        <span>{rel.label}</span>
                                        <ExternalLink className="h-2.5 w-2.5 opacity-65" />
                                    </Link>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {/* Hardware Identity Grid */}
                {(asset.manufacturer || asset.model_number || asset.serial_number || asset.install_date) && (
                    <div className="grid grid-cols-2 gap-2">
                        {asset.manufacturer && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Manufacturer
                                </div>
                                <div className="mt-0.5 break-words font-medium text-[var(--text-primary)]">
                                    {asset.manufacturer}
                                </div>
                            </div>
                        )}
                        {asset.model_number && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Model
                                </div>
                                <div className="mt-0.5 break-words font-mono text-[11.5px] font-medium text-[var(--text-primary)]">
                                    {asset.model_number}
                                </div>
                            </div>
                        )}
                        {asset.serial_number && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Serial
                                </div>
                                <div className="mt-0.5 break-all font-mono text-[11.5px] text-[var(--text-primary)]">
                                    {asset.serial_number}
                                </div>
                            </div>
                        )}
                        {asset.install_date && (
                            <div className="rounded-xl bg-[var(--bg-subtle)]/55 p-2.5">
                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Installed
                                </div>
                                <div className="mt-0.5 font-mono text-[11.5px] text-[var(--text-primary)]">
                                    {asset.install_date}
                                </div>
                            </div>
                        )}
                    </div>
                )}

                {/* Technical Specs */}
                {specs.length > 0 && (
                    <div className="space-y-1.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Specifications
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35">
                            {specs.map(([key, val]) => (
                                <div key={key} className="flex flex-col gap-0.5 px-3 py-2">
                                    <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                                        {key}
                                    </span>
                                    <span className="break-words text-xs text-[var(--text-primary)]">
                                        {val}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Upstream / Downstream Utility Connections */}
                {(upstream.length > 0 || downstream.length > 0) && (
                    <div className="space-y-2">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Connections
                        </div>
                        <div className="space-y-1.5">
                            {upstream.map((u, idx) => {
                                const targetId = u.asset_id ?? u.id;
                                const label = u.name ?? u.label ?? targetId ?? "Upstream";
                                return (
                                    <button
                                        key={`up-${targetId ?? idx}`}
                                        type="button"
                                        disabled={!targetId}
                                        onClick={() => targetId && onSelectAssetId(targetId)}
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
                                    >
                                        <span className="flex min-w-0 items-center gap-1.5">
                                            <ArrowDownRight className="h-3.5 w-3.5 shrink-0 text-[var(--status-info)]" />
                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                {label}
                                            </span>
                                        </span>
                                        <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                            {u.edge_type?.replaceAll("_", " ") ?? "Feeds"}
                                        </span>
                                    </button>
                                );
                            })}
                            {downstream.map((d, idx) => {
                                const targetId = d.asset_id ?? d.id;
                                const label = d.name ?? d.label ?? targetId ?? "Downstream";
                                return (
                                    <button
                                        key={`dn-${targetId ?? idx}`}
                                        type="button"
                                        disabled={!targetId}
                                        onClick={() => targetId && onSelectAssetId(targetId)}
                                        className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--accent)] disabled:cursor-default"
                                    >
                                        <span className="flex min-w-0 items-center gap-1.5">
                                            <ArrowUpRight className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                            <span className="truncate font-medium text-[var(--text-primary)]">
                                                {label}
                                            </span>
                                        </span>
                                        <span className="shrink-0 text-[10.5px] text-[var(--text-muted)]">
                                            {d.edge_type?.replaceAll("_", " ") ?? "Supplies"}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                )}

                {/* Parts & Maintenance from Service Pages */}
                {parts.length > 0 && (
                    <div className="space-y-1.5">
                        <div className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Parts ({parts.length})
                        </div>
                        <div className="space-y-1">
                            {parts.map((p, idx) => (
                                <div
                                    key={idx}
                                    className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
                                >
                                    {String(p.name ?? p.part_number ?? JSON.stringify(p))}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {maintenance.length > 0 && (
                    <div className="space-y-1.5">
                        <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            <Wrench className="h-3 w-3" />
                            <span>Maintenance ({maintenance.length})</span>
                        </div>
                        <div className="space-y-1">
                            {maintenance.map((m, idx) => (
                                <div
                                    key={idx}
                                    className="rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/30 px-2.5 py-1.5 text-[11.5px] text-[var(--text-secondary)]"
                                >
                                    {String(m.title ?? m.task ?? m.summary ?? JSON.stringify(m))}
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </div>
        </aside>
    );
}
