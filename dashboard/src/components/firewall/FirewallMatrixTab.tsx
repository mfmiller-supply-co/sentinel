import type { ReactNode } from "react";
import { Plus } from "lucide-react";
import type { AccessPolicyRecord, CreatePolicyInput } from "../../api/client";
import { hapticTap } from "../../pwa/nativeCapabilities";
import {
    DEST_ZONES,
    FIREWALL_BLUEPRINTS,
    SOURCE_ZONES,
    defaultZonePosture,
    type DestZoneId,
    type SourceZoneId,
} from "../firewallCatalog";
import { Badge, Button, Section } from "../ui";
import { defaultPresetForZonePair } from "./firewallHelpers";

export interface FirewallMatrixTabProps {
    zoneMatrix: Map<string, AccessPolicyRecord[]>;
    selectedPair: { src: SourceZoneId; dst: DestZoneId } | null;
    onSelectPair: (pair: { src: SourceZoneId; dst: DestZoneId } | null) => void;
    mobileSourceZone: SourceZoneId;
    onMobileSourceZoneChange: (zone: SourceZoneId) => void;
    selectedPairPolicies: AccessPolicyRecord[];
    onOpenNewPolicy: (preset?: Partial<CreatePolicyInput>) => void;
    renderPolicyRow: (pol: AccessPolicyRecord, idx: number, total: number) => ReactNode;
}

export function FirewallMatrixTab({
    zoneMatrix,
    selectedPair,
    onSelectPair,
    mobileSourceZone,
    onMobileSourceZoneChange,
    selectedPairPolicies,
    onOpenNewPolicy,
    renderPolicyRow,
}: FirewallMatrixTabProps) {
    return (
        <div className="space-y-4">
            <Section
                title="Zone-Based Firewall Matrix"
                subtitle="Tap any Source × Destination intersection to inspect active rules or create a targeted policy—just like UniFi Network."
                actions={
                    selectedPair ? (
                        <Button size="sm" variant="ghost" onClick={() => onSelectPair(null)}>
                            Clear Selection
                        </Button>
                    ) : undefined
                }
            >
                <div className="space-y-3">
                    {/* Legend */}
                    <div className="flex flex-wrap items-center gap-3 text-[11px] text-[var(--text-muted)]">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[var(--status-ok)]" />
                            Allow
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[var(--status-warn)]" />
                            Require Approval
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[var(--status-info)]" />
                            Audit / Log
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2 w-2 rounded-full bg-[var(--status-err)]" />
                            Block / Drop
                        </span>
                    </div>

                    {/* Mobile-Native Zone Picker + 2-Col Destination Cards (zero cramped horizontal grid) */}
                    <div className="space-y-3 md:hidden">
                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                1. Source Zone (From)
                            </div>
                            <div className="no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto pb-0.5">
                                {SOURCE_ZONES.map((src) => {
                                    const active = mobileSourceZone === src.id;
                                    const srcRuleCount = DEST_ZONES.reduce(
                                        (sum, d) => sum + (zoneMatrix.get(`${src.id}::${d.id}`)?.length ?? 0),
                                        0,
                                    );
                                    return (
                                        <button
                                            key={src.id}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                onMobileSourceZoneChange(src.id);
                                            }}
                                            className={`inline-flex min-h-[44px] sm:min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]"
                                            }`}
                                        >
                                            <span
                                                className="h-2 w-2 rounded-full"
                                                style={{ backgroundColor: src.dotColor }}
                                            />
                                            <span>{src.shortLabel}</span>
                                            {srcRuleCount > 0 && (
                                                <span className="rounded-full bg-[var(--bg-surface)] px-1.5 font-mono text-[10px] text-[var(--text-primary)]">
                                                    {srcRuleCount}
                                                </span>
                                            )}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        <div className="space-y-1.5">
                            <div className="text-[10.5px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                2. Destination Zone (Tap to inspect or add rule)
                            </div>
                            <div className="grid grid-cols-2 gap-2">
                                {DEST_ZONES.map((dst) => {
                                    const cellRules = zoneMatrix.get(`${mobileSourceZone}::${dst.id}`) ?? [];
                                    const enabledRules = cellRules.filter((r) => r.enabled);
                                    const isSelected =
                                        selectedPair?.src === mobileSourceZone &&
                                        selectedPair?.dst === dst.id;
                                    const def = defaultZonePosture(mobileSourceZone, dst.id);
                                    const hasDeny = enabledRules.some(
                                        (r) => r.effect === "deny" && !r.conditions?.dry_run,
                                    );
                                    const hasApprove = enabledRules.some(
                                        (r) => r.effect === "require_approval",
                                    );
                                    const hasAudit = enabledRules.some((r) => r.effect === "audit");
                                    const hasAllow = enabledRules.some((r) => r.effect === "allow");
                                    let badgeLabel = def.label;
                                    let toneCls =
                                        "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]";
                                    if (enabledRules.length > 0) {
                                        if (hasDeny && (hasAllow || hasApprove)) {
                                            badgeLabel = "Mixed";
                                            toneCls =
                                                "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
                                        } else if (hasDeny) {
                                            badgeLabel = "Block";
                                            toneCls =
                                                "border-[var(--status-err)]/45 bg-[var(--status-err-bg)] text-[var(--status-err)]";
                                        } else if (hasApprove) {
                                            badgeLabel = "Approve";
                                            toneCls =
                                                "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
                                        } else if (hasAudit) {
                                            badgeLabel = "Audit";
                                            toneCls =
                                                "border-[var(--status-info)]/45 bg-[var(--status-info-bg)] text-[var(--status-info)]";
                                        } else {
                                            badgeLabel = "Allow";
                                            toneCls =
                                                "border-[var(--status-ok)]/45 bg-[var(--status-ok-bg)] text-[var(--status-ok)]";
                                        }
                                    }
                                    return (
                                        <button
                                            key={dst.id}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                onSelectPair({
                                                    src: mobileSourceZone,
                                                    dst: dst.id,
                                                });
                                            }}
                                            className={`flex flex-col gap-1 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${toneCls} ${
                                                isSelected
                                                    ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]"
                                                    : ""
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-1">
                                                <span className="inline-flex min-w-0 items-center gap-1.5 text-[12.5px] font-bold text-[var(--text-primary)]">
                                                    <span
                                                        className="h-2 w-2 shrink-0 rounded-full"
                                                        style={{ backgroundColor: dst.dotColor }}
                                                    />
                                                    <span className="truncate">{dst.shortLabel}</span>
                                                </span>
                                                <span className="font-mono text-[10.5px] font-bold">
                                                    {cellRules.length > 0 ? `${cellRules.length}r` : "—"}
                                                </span>
                                            </div>
                                            <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                {dst.subtitle}
                                            </div>
                                            <div className="mt-0.5 text-[11px] font-semibold">
                                                {badgeLabel}
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    {/* Horizontally scrollable 6x6 UniFi Matrix (Tablet & Desktop) */}
                    <div className="hidden overflow-x-auto pb-1 md:block">
                        <div className="min-w-[680px]">
                            {/* Column Headers (Destination Zones) */}
                            <div className="mb-1.5 grid grid-cols-[150px_repeat(6,minmax(84px,1fr))] gap-1.5">
                                <div className="flex items-end px-2 pb-1 text-[10px] font-bold tracking-wider text-[var(--text-muted)] uppercase">
                                    Source ↓ / Dest →
                                </div>
                                {DEST_ZONES.map((dst) => (
                                    <div
                                        key={dst.id}
                                        className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/80 px-2 py-2 text-center"
                                    >
                                        <div className="flex items-center justify-center gap-1.5">
                                            <span
                                                className="h-2 w-2 shrink-0 rounded-full"
                                                style={{ backgroundColor: dst.dotColor }}
                                            />
                                            <span className="truncate text-[11.5px] font-bold text-[var(--text-primary)]">
                                                {dst.shortLabel}
                                            </span>
                                        </div>
                                        <div className="mt-0.5 truncate text-[9.5px] text-[var(--text-muted)]">
                                            {dst.subtitle}
                                        </div>
                                    </div>
                                ))}
                            </div>

                            {/* Rows (Source Zones) */}
                            <div className="space-y-1.5">
                                {SOURCE_ZONES.map((src) => (
                                    <div
                                        key={src.id}
                                        className="grid grid-cols-[150px_repeat(6,minmax(84px,1fr))] gap-1.5"
                                    >
                                        {/* Sticky Source Zone Label */}
                                        <div className="flex flex-col justify-center rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/85 px-2.5 py-2">
                                            <div className="flex items-center gap-1.5">
                                                <span
                                                    className="h-2 w-2 shrink-0 rounded-full"
                                                    style={{ backgroundColor: src.dotColor }}
                                                />
                                                <span className="truncate text-[12px] font-bold text-[var(--text-primary)]">
                                                    {src.shortLabel}
                                                </span>
                                            </div>
                                            <div className="mt-0.5 truncate text-[9.5px] text-[var(--text-muted)]">
                                                {src.subtitle}
                                            </div>
                                        </div>

                                        {/* Matrix Cells */}
                                        {DEST_ZONES.map((dst) => {
                                            const cellRules = zoneMatrix.get(`${src.id}::${dst.id}`) ?? [];
                                            const enabledRules = cellRules.filter((r) => r.enabled);
                                            const isSelected =
                                                selectedPair?.src === src.id && selectedPair?.dst === dst.id;
                                            const def = defaultZonePosture(src.id, dst.id);

                                            const hasDeny = enabledRules.some(
                                                (r) => r.effect === "deny" && !r.conditions?.dry_run,
                                            );
                                            const hasApprove = enabledRules.some(
                                                (r) => r.effect === "require_approval",
                                            );
                                            const hasAudit = enabledRules.some((r) => r.effect === "audit");
                                            const hasAllow = enabledRules.some((r) => r.effect === "allow");

                                            let cellToneClass =
                                                "border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/45 text-[var(--text-muted)] hover:border-[var(--border-strong)]";
                                            let cellLabel = def.label;
                                            let dotCls =
                                                def.tone === "ok"
                                                    ? "bg-[var(--status-ok)]/75"
                                                    : def.tone === "warn"
                                                      ? "bg-[var(--status-warn)]/75"
                                                      : def.tone === "err"
                                                        ? "bg-[var(--status-err)]/75"
                                                        : "bg-[var(--text-muted)]/60";

                                            if (enabledRules.length > 0) {
                                                if (hasDeny && (hasAllow || hasApprove)) {
                                                    cellToneClass =
                                                        "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
                                                    cellLabel = "Mixed";
                                                    dotCls = "bg-[var(--status-warn)]";
                                                } else if (hasDeny) {
                                                    cellToneClass =
                                                        "border-[var(--status-err)]/45 bg-[var(--status-err-bg)] text-[var(--status-err)]";
                                                    cellLabel = "Block";
                                                    dotCls = "bg-[var(--status-err)]";
                                                } else if (hasApprove) {
                                                    cellToneClass =
                                                        "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]";
                                                    cellLabel = "Approve";
                                                    dotCls = "bg-[var(--status-warn)]";
                                                } else if (hasAudit) {
                                                    cellToneClass =
                                                        "border-[var(--status-info)]/45 bg-[var(--status-info-bg)] text-[var(--status-info)]";
                                                    cellLabel = "Audit";
                                                    dotCls = "bg-[var(--status-info)]";
                                                } else {
                                                    cellToneClass =
                                                        "border-[var(--status-ok)]/45 bg-[var(--status-ok-bg)] text-[var(--status-ok)]";
                                                    cellLabel = "Allow";
                                                    dotCls = "bg-[var(--status-ok)]";
                                                }
                                            }

                                            return (
                                                <button
                                                    key={dst.id}
                                                    type="button"
                                                    onClick={() =>
                                                        onSelectPair(
                                                            isSelected ? null : { src: src.id, dst: dst.id },
                                                        )
                                                    }
                                                    className={`flex min-h-[56px] cursor-pointer flex-col items-center justify-center gap-0.5 rounded-xl border px-1.5 py-2 text-center transition active:scale-[0.97] ${cellToneClass} ${
                                                        isSelected
                                                            ? "ring-2 ring-[var(--accent)] ring-offset-1 ring-offset-[var(--bg-surface)]"
                                                            : ""
                                                    }`}
                                                >
                                                    <div className="flex items-center gap-1">
                                                        <span
                                                            className={`h-1.5 w-1.5 rounded-full ${dotCls}`}
                                                        />
                                                        <span className="text-[11px] font-bold">
                                                            {cellLabel}
                                                        </span>
                                                    </div>
                                                    <span className="font-mono text-[9.5px] opacity-80">
                                                        {cellRules.length > 0
                                                            ? `${cellRules.length} ${cellRules.length === 1 ? "rule" : "rules"}`
                                                            : "Default"}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                ))}
                            </div>
                        </div>
                    </div>
                </div>
            </Section>

            {/* Selected Zone Pair Inspector */}
            {selectedPair && (
                <Section
                    title={`${SOURCE_ZONES.find((z) => z.id === selectedPair.src)?.label ?? selectedPair.src} → ${DEST_ZONES.find((z) => z.id === selectedPair.dst)?.label ?? selectedPair.dst}`}
                    subtitle="Custom rules evaluated in priority order for this zone pair."
                    actions={
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                                onOpenNewPolicy(defaultPresetForZonePair(selectedPair.src, selectedPair.dst))
                            }
                        >
                            <Plus className="h-3.5 w-3.5" />
                            Add Rule Here
                        </Button>
                    }
                >
                    {selectedPairPolicies.length === 0 ? (
                        <div className="flex flex-col items-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-center">
                            <p className="text-[12.5px] text-[var(--text-muted)]">
                                No custom rules in this zone pair yet—falling back to default{" "}
                                <strong className="text-[var(--text-primary)]">
                                    {defaultZonePosture(selectedPair.src, selectedPair.dst).label}
                                </strong>{" "}
                                posture.
                            </p>
                            <Button
                                size="sm"
                                variant="secondary"
                                onClick={() =>
                                    onOpenNewPolicy(
                                        defaultPresetForZonePair(selectedPair.src, selectedPair.dst),
                                    )
                                }
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Create First Rule for This Zone Pair
                            </Button>
                        </div>
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]/70 rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45">
                            {selectedPairPolicies.map((pol, i) =>
                                renderPolicyRow(pol, i, selectedPairPolicies.length),
                            )}
                        </div>
                    )}
                </Section>
            )}

            {/* Quick Future-Ready Blueprints */}
            <Section
                title="Firewall Blueprints"
                subtitle="1-click templates for AI privacy, approval gates, overnight curfews, family devices, and Nginx SSO."
            >
                <div className="grid gap-2.5 sm:grid-cols-2 lg:grid-cols-4">
                    {FIREWALL_BLUEPRINTS.map((bp) => (
                        <button
                            key={bp.id}
                            type="button"
                            onClick={() => onOpenNewPolicy(bp.preset)}
                            className="group flex cursor-pointer flex-col justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 p-3.5 text-left transition hover:border-[var(--accent)]/60 hover:bg-[var(--bg-surface)] active:scale-[0.98]"
                        >
                            <div className="space-y-1">
                                <div className="flex items-center justify-between gap-2">
                                    <Badge
                                        tone={
                                            bp.category === "ai"
                                                ? "info"
                                                : bp.category === "services"
                                                  ? "ok"
                                                  : "neutral"
                                        }
                                    >
                                        {bp.badge}
                                    </Badge>
                                    <Plus className="h-3.5 w-3.5 text-[var(--text-muted)] transition group-hover:text-[var(--accent)]" />
                                </div>
                                <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                    {bp.title}
                                </div>
                                <p className="text-[11.5px] leading-snug text-[var(--text-muted)]">
                                    {bp.subtitle}
                                </p>
                            </div>
                        </button>
                    ))}
                </div>
            </Section>
        </div>
    );
}
