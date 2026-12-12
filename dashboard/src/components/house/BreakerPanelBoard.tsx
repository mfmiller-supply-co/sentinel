import { useState } from "react";
import { CheckCircle2, Plug, Plus, Zap } from "lucide-react";
import type { CircuitLiveLoad, HouseAsset, HouseCircuit, HouseRelationship } from "../../api/client";

export interface PanelSlotRender {
    kind: "circuit" | "occupied_lower" | "empty";
    position: number;
    circuit?: HouseCircuit;
}

export function parseAppliancesList(loadNotes?: string | null): string[] {
    if (!loadNotes) return [];
    const seen = new Set<string>();
    const items: string[] = [];
    for (const part of loadNotes.split(/[,;\n]+/)) {
        const clean = part.trim();
        if (!clean) continue;
        const key = clean.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        items.push(clean);
    }
    return items;
}

export function serializeAppliancesList(items: string[]): string | null {
    const clean = items.map((s) => s.trim()).filter(Boolean);
    return clean.length > 0 ? clean.join(", ") : null;
}

export function ampHandlePalette(amps?: number | null): {
    text: string;
    strip: string;
    pill: string;
} {
    if (!amps) {
        return {
            text: "text-zinc-300",
            strip: "bg-zinc-500",
            pill: "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]",
        };
    }
    if (amps >= 50) {
        return {
            text: "text-red-300",
            strip: "bg-red-500",
            pill: "border-[var(--status-err)]/40 bg-[var(--status-err-bg)] text-[var(--status-err)]",
        };
    }
    if (amps >= 30) {
        return {
            text: "text-amber-200",
            strip: "bg-amber-400",
            pill: "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]",
        };
    }
    if (amps >= 20) {
        return {
            text: "text-sky-200",
            strip: "bg-sky-400",
            pill: "border-[var(--status-info)]/40 bg-[var(--status-info-bg)] text-[var(--status-info)]",
        };
    }
    return {
        text: "text-zinc-200",
        strip: "bg-zinc-400",
        pill: "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]",
    };
}

export function getCircuitApplianceSummary(
    circuit: HouseCircuit,
    relationships: HouseRelationship[],
    assetById: Map<string, HouseAsset>,
): { linkedAssets: Array<{ rel: HouseRelationship; asset: HouseAsset }>; customAppliances: string[] } {
    const linkedAssets: Array<{ rel: HouseRelationship; asset: HouseAsset }> = [];
    for (const rel of relationships) {
        if (rel.source_kind === "circuit" && rel.source_id === circuit.id && rel.target_kind === "asset") {
            const asset = assetById.get(rel.target_id);
            if (asset) linkedAssets.push({ rel, asset });
        } else if (
            rel.target_kind === "circuit" &&
            rel.target_id === circuit.id &&
            rel.source_kind === "asset"
        ) {
            const asset = assetById.get(rel.source_id);
            if (asset) linkedAssets.push({ rel, asset });
        }
    }
    return {
        linkedAssets,
        customAppliances: parseAppliancesList(circuit.load_notes),
    };
}

export function buildPanelSchedule(
    circuits: HouseCircuit[],
    maxSlots: number,
): { left: PanelSlotRender[]; right: PanelSlotRender[] } {
    const byPos = new Map<number, HouseCircuit>();
    for (const c of circuits) {
        for (const p of c.positions) {
            byPos.set(p, c);
        }
    }

    const fillColumn = (positions: number[]): PanelSlotRender[] => {
        const target: PanelSlotRender[] = [];
        const covered = new Set<number>();
        for (const pos of positions) {
            if (covered.has(pos)) continue;
            const c = byPos.get(pos);
            if (c) {
                const sorted = [...c.positions].sort((a, b) => a - b);
                if (sorted[0] === pos) {
                    target.push({ kind: "circuit", position: pos, circuit: c });
                    for (const p of sorted.slice(1)) {
                        covered.add(p);
                    }
                } else {
                    target.push({ kind: "occupied_lower", position: pos, circuit: c });
                }
            } else {
                target.push({ kind: "empty", position: pos });
            }
        }
        return target;
    };

    const odd: number[] = [];
    const even: number[] = [];
    for (let i = 1; i <= maxSlots; i += 1) {
        if (i % 2 === 1) odd.push(i);
        else even.push(i);
    }
    return { left: fillColumn(odd), right: fillColumn(even) };
}

function BreakerRow({
    slot,
    side,
    isHighlighted,
    applianceNames,
    liveLoad,
    onSelectCircuit,
    onAddAtSlot,
}: {
    slot: PanelSlotRender;
    side: "left" | "right";
    isHighlighted: boolean;
    applianceNames: string[];
    liveLoad?: CircuitLiveLoad;
    onSelectCircuit: (circuit: HouseCircuit) => void;
    onAddAtSlot: (position: number) => void;
}) {
    if (slot.kind === "occupied_lower") return null;

    const isRight = side === "right";

    // Empty knockout filler plate
    if (slot.kind === "empty") {
        return (
            <button
                type="button"
                onClick={() => onAddAtSlot(slot.position)}
                className={`group flex h-[56px] w-full cursor-pointer items-center justify-between gap-2 rounded-lg border border-dashed border-zinc-600/45 bg-zinc-900/20 px-2.5 text-left transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/15 dark:bg-zinc-950/35 sm:h-[60px] sm:px-3 ${
                    isRight ? "flex-row-reverse text-right" : ""
                }`}
            >
                <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded border border-zinc-600/35 bg-zinc-800/40 font-mono text-[11px] font-bold text-[var(--text-muted)] group-hover:border-[var(--accent)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]">
                    {slot.position}
                </span>
                <span className="inline-flex items-center gap-1 text-[11.5px] font-medium text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                    <Plus className="h-3.5 w-3.5" />
                    <span className="hidden sm:inline">Spare Knockout</span>
                    <span className="sm:hidden">Spare</span>
                </span>
                {/* Blank filler tab facing center bus */}
                <span
                    aria-hidden="true"
                    className="h-7 w-7 shrink-0 rounded border border-zinc-700/30 bg-zinc-800/30 sm:w-10"
                />
            </button>
        );
    }

    const c = slot.circuit;
    if (!c) return null;
    const isTwoPole = c.pole_count >= 2;
    const isVerified = c.verification_status === "verified";
    const palette = ampHandlePalette(c.amperes);

    // Physical molded breaker toggle assembly facing the center busbar
    const toggleSwitch = (
        <div
            className={`relative flex shrink-0 items-center gap-1.5 ${isRight ? "flex-row-reverse" : ""}`}
            title={
                isTwoPole
                    ? `${c.amperes ?? "—"}A 2-Pole 240V Breaker`
                    : `${c.amperes ?? "—"}A 1-Pole 120V Breaker`
            }
        >
            {/* Status window (tiny LED / indicator recessed in breaker face) */}
            <div className="hidden flex-col items-center gap-0.5 sm:flex">
                <span
                    className={`h-2 w-2 rounded-full ${
                        isVerified ? "bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.65)]" : "bg-zinc-500"
                    }`}
                    title={isVerified ? "Verified circuit" : "Untraced label"}
                />
                <span className="font-mono text-[8.5px] font-semibold uppercase tracking-wider text-zinc-400">
                    ON
                </span>
            </div>

            {/* Molded breaker rocker switch block */}
            <div
                className={`relative flex flex-col items-center justify-center rounded-md border border-zinc-600/80 bg-gradient-to-b from-zinc-700 via-zinc-800 to-zinc-900 shadow-[inset_0_1px_0_rgba(255,255,255,0.18),0_2px_4px_rgba(0,0,0,0.45)] transition-transform group-hover:scale-[1.03] ${
                    isTwoPole
                        ? "h-[92px] w-[42px] sm:h-[98px] sm:w-[48px]"
                        : "h-[38px] w-[42px] sm:h-[42px] sm:w-[48px]"
                }`}
            >
                {/* Color-coded amp bar on the handle face */}
                <span
                    aria-hidden="true"
                    className={`absolute inset-y-1.5 w-1 rounded-full ${palette.strip} ${
                        isRight ? "left-1" : "right-1"
                    }`}
                />
                {isTwoPole ? (
                    /* Dual-pole tie-bar handle */
                    <div className="flex flex-col items-center justify-center gap-1">
                        <span className="h-1.5 w-5 rounded-full bg-zinc-500/80" />
                        <span className={`font-mono text-[12px] font-extrabold leading-none ${palette.text}`}>
                            {c.amperes ?? "—"}
                        </span>
                        <span className="font-mono text-[8px] font-bold uppercase tracking-wider text-zinc-400">
                            240V
                        </span>
                        <span className="h-1.5 w-5 rounded-full bg-zinc-500/80" />
                    </div>
                ) : (
                    /* Single-pole toggle handle */
                    <div className="flex flex-col items-center justify-center">
                        <span className={`font-mono text-[12px] font-extrabold leading-none ${palette.text}`}>
                            {c.amperes ?? "—"}
                        </span>
                        <span className="mt-0.5 font-mono text-[7.5px] font-semibold uppercase text-zinc-400">
                            AMP
                        </span>
                    </div>
                )}
            </div>
        </div>
    );

    const previewAppliances = applianceNames.slice(0, 2);
    const extraCount = applianceNames.length - previewAppliances.length;

    return (
        <button
            type="button"
            onClick={() => onSelectCircuit(c)}
            className={`group relative flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-2 py-1.5 text-left transition active:scale-[0.99] sm:gap-3 sm:px-3 sm:py-2 ${
                isTwoPole
                    ? "h-[118px] border-amber-500/40 bg-gradient-to-r from-[var(--bg-surface)] to-[var(--bg-subtle)]/80 shadow-sm hover:border-[var(--accent)] sm:h-[126px]"
                    : "h-[56px] border-[var(--border-strong)]/70 bg-[var(--bg-surface)] shadow-sm hover:border-[var(--accent)] sm:h-[60px]"
            } ${!isHighlighted ? "opacity-25" : ""} ${isRight ? "flex-row-reverse text-right" : ""}`}
        >
            {/* Outer stamped circuit slot number */}
            <div
                className={`flex min-w-0 flex-1 items-center gap-2 sm:gap-2.5 ${
                    isRight ? "flex-row-reverse" : ""
                }`}
            >
                <div className="flex shrink-0 flex-col items-center justify-center">
                    <span
                        className={`flex min-w-[26px] items-center justify-center rounded border px-1 py-0.5 font-mono text-[11px] font-bold ${
                            isTwoPole
                                ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                        }`}
                    >
                        {c.positions.join("/")}
                    </span>
                </div>

                {/* Circuit label + appliances preview */}
                <div className="min-w-0 flex-1">
                    <div className={`flex items-center gap-1 ${isRight ? "justify-end" : ""}`}>
                        <span className="truncate text-[12.5px] font-semibold leading-tight text-[var(--text-primary)] group-hover:text-[var(--accent)] sm:text-[13.5px]">
                            {c.label_verbatim}
                        </span>
                        {isVerified && (
                            <CheckCircle2
                                className="hidden h-3.5 w-3.5 shrink-0 text-[var(--status-ok)] sm:inline"
                                aria-label="Verified"
                            />
                        )}
                        {liveLoad && liveLoad.live_watts >= 1 && (
                            <span
                                title={liveLoad.contributors
                                    .map((d) => `${d.name}: ${Math.round(d.watts)}W`)
                                    .join(" · ")}
                                className={`inline-flex shrink-0 items-center gap-0.5 rounded px-1.5 py-0.5 font-mono text-[10px] font-semibold ${
                                    liveLoad.status === "high"
                                        ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                        : liveLoad.status === "elevated"
                                          ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                          : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                }`}
                            >
                                <Zap className="h-2.5 w-2.5" />
                                {liveLoad.live_watts >= 1000
                                    ? `${(liveLoad.live_watts / 1000).toFixed(1)}kW`
                                    : `${Math.round(liveLoad.live_watts)}W`}
                            </span>
                        )}
                    </div>

                    {/* Appliance chips / summary */}
                    {applianceNames.length > 0 ? (
                        <div
                            className={`mt-1 flex flex-wrap items-center gap-1 ${
                                isRight ? "justify-end" : ""
                            }`}
                        >
                            {/* Mobile compact count */}
                            <span className="inline-flex items-center gap-1 rounded bg-[var(--accent-soft)]/70 px-1.5 py-0.5 text-[10px] font-medium text-[var(--accent)] sm:hidden">
                                <Plug className="h-2.5 w-2.5" />
                                {applianceNames.length}
                            </span>
                            {/* Desktop named appliance chips */}
                            <div
                                className={`hidden max-w-full flex-wrap items-center gap-1 sm:flex ${
                                    isRight ? "justify-end" : ""
                                }`}
                            >
                                {previewAppliances.map((name) => (
                                    <span
                                        key={name}
                                        className="inline-flex max-w-[130px] items-center gap-1 truncate rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]"
                                    >
                                        <Plug className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]" />
                                        <span className="truncate">{name}</span>
                                    </span>
                                ))}
                                {extraCount > 0 && (
                                    <span className="text-[10.5px] font-medium text-[var(--text-muted)]">
                                        +{extraCount}
                                    </span>
                                )}
                            </div>
                        </div>
                    ) : c.note ? (
                        <div className="mt-0.5 truncate text-[10.5px] text-[var(--text-muted)] sm:text-[11px]">
                            {c.note}
                        </div>
                    ) : isTwoPole ? (
                        <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)] sm:text-[11px]">
                            2-Pole · 240V
                        </div>
                    ) : null}
                </div>
            </div>

            {toggleSwitch}
        </button>
    );
}

export function BreakerPanelBoard({
    panelName,
    panelBrandModel,
    maxSlots,
    occupiedSlots,
    verifiedCount,
    totalAmpsInstalled,
    schedule,
    relationships,
    assetById,
    liveLoadByCircuitId,
    matchesFilter,
    onChangeMaxSlots,
    onSelectCircuit,
    onAddAtSlot,
}: {
    panelName: string;
    panelBrandModel?: string | null;
    maxSlots: number;
    occupiedSlots: number;
    verifiedCount: number;
    totalAmpsInstalled: number;
    schedule: { left: PanelSlotRender[]; right: PanelSlotRender[] };
    relationships: HouseRelationship[];
    assetById: Map<string, HouseAsset>;
    liveLoadByCircuitId?: ReadonlyMap<string, CircuitLiveLoad>;
    matchesFilter: (c: HouseCircuit) => boolean;
    onChangeMaxSlots: (nextSlots: number) => void;
    onSelectCircuit: (c: HouseCircuit) => void;
    onAddAtSlot: (position: number) => void;
}) {
    const [mobileSide, setMobileSide] = useState<"both" | "left" | "right">("both");

    const getApplianceNames = (c?: HouseCircuit): string[] => {
        if (!c) return [];
        const { linkedAssets, customAppliances } = getCircuitApplianceSummary(c, relationships, assetById);
        return [...linkedAssets.map((l) => l.asset.name), ...customAppliances];
    };

    return (
        <div className="overflow-hidden rounded-2xl border-2 border-zinc-500/40 bg-gradient-to-b from-[var(--bg-subtle)]/90 via-[var(--bg-surface)] to-[var(--bg-subtle)]/80 shadow-lg">
            {/* Loadcenter Cabinet Top Bezel + Stamped Main Disconnect */}
            <div className="relative border-b border-[var(--border-strong)]/70 bg-gradient-to-b from-zinc-800/15 to-transparent px-3.5 py-3.5 sm:px-6 sm:py-4">
                {/* Subtle corner mounting screws */}
                <span
                    aria-hidden="true"
                    className="absolute top-2.5 left-2.5 hidden h-2.5 w-2.5 rounded-full border border-zinc-500/50 bg-zinc-400/20 sm:block"
                />
                <span
                    aria-hidden="true"
                    className="absolute top-2.5 right-2.5 hidden h-2.5 w-2.5 rounded-full border border-zinc-500/50 bg-zinc-400/20 sm:block"
                />

                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex items-center gap-3">
                        <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] text-[var(--status-warn)]">
                            <Zap className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="truncate text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                    {panelName}
                                </h2>
                                {panelBrandModel && (
                                    <span className="hidden rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)] sm:inline">
                                        {panelBrandModel}
                                    </span>
                                )}
                            </div>
                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                {occupiedSlots}/{maxSlots} spaces used · {verifiedCount} verified
                                {totalAmpsInstalled > 0 ? ` · ${totalAmpsInstalled}A sum` : ""}
                            </div>
                        </div>
                    </div>

                    {/* Main Service Breaker Visual + Spaces Selector */}
                    <div className="flex flex-wrap items-center justify-between gap-2.5 sm:justify-end">
                        <div className="inline-flex items-center gap-2 rounded-xl border border-zinc-600/60 bg-zinc-900/90 px-3 py-1.5 text-white shadow-inner">
                            <span className="h-2 w-2 rounded-full bg-emerald-400 shadow-[0_0_6px_rgba(52,211,153,0.8)]" />
                            <span className="font-mono text-[11px] font-bold tracking-wider uppercase text-zinc-200">
                                MAIN ON
                            </span>
                            <span className="h-4 w-px bg-zinc-700" />
                            <span className="font-mono text-[11px] font-semibold text-amber-300">
                                120/240V
                            </span>
                        </div>

                        <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                            <span>Spaces</span>
                            <select
                                value={maxSlots}
                                onChange={(e) => onChangeMaxSlots(Number(e.target.value))}
                                className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)]"
                            >
                                {[12, 16, 20, 24, 30, 40, 42].map((n) => (
                                    <option key={n} value={n}>
                                        {n}
                                    </option>
                                ))}
                            </select>
                        </label>
                    </div>
                </div>

                {/* Mobile quick side switcher (keeps panel usable on any phone width!) */}
                <div className="mt-3 flex items-center justify-between gap-2 md:hidden">
                    <span className="text-[11px] text-[var(--text-muted)]">
                        Tap any breaker for info &amp; appliances
                    </span>
                    <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-[11px]">
                        {(
                            [
                                { id: "both", label: "Panel" },
                                { id: "left", label: "Odd" },
                                { id: "right", label: "Even" },
                            ] as const
                        ).map((opt) => (
                            <button
                                key={opt.id}
                                type="button"
                                onClick={() => setMobileSide(opt.id)}
                                className={`cursor-pointer rounded-md px-2 py-1 font-semibold transition ${
                                    mobileSide === opt.id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)]"
                                }`}
                            >
                                {opt.label}
                            </button>
                        ))}
                    </div>
                </div>
            </div>

            {/* Deadfront Interior Enclosure */}
            <div className="p-2.5 sm:p-5">
                {/* Column headers */}
                <div
                    className={`mb-2 grid items-center gap-1.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)] sm:gap-3 ${
                        mobileSide === "both"
                            ? "grid-cols-[minmax(0,1fr)_12px_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_22px_minmax(0,1fr)]"
                            : "grid-cols-1 md:grid-cols-[minmax(0,1fr)_22px_minmax(0,1fr)]"
                    }`}
                >
                    <div
                        className={`flex items-center justify-between px-1 ${
                            mobileSide === "right" ? "hidden md:flex" : "flex"
                        }`}
                    >
                        <span>Odd (1, 3, 5…)</span>
                        <span className="hidden sm:inline">Switch</span>
                    </div>
                    <div
                        className={`text-center font-mono text-[9px] text-amber-500/80 ${
                            mobileSide !== "both" ? "hidden md:block" : ""
                        }`}
                    >
                        BUS
                    </div>
                    <div
                        className={`flex items-center justify-between px-1 ${
                            mobileSide === "left" ? "hidden md:flex" : "flex"
                        }`}
                    >
                        <span className="hidden sm:inline">Switch</span>
                        <span className="ml-auto sm:ml-0">Even (2, 4, 6…)</span>
                    </div>
                </div>

                {/* Actual 2-Column Side-by-Side Breaker Box with Copper Split-Phase Busbar */}
                <div
                    className={`grid items-stretch gap-1.5 sm:gap-3 ${
                        mobileSide === "both"
                            ? "grid-cols-[minmax(0,1fr)_12px_minmax(0,1fr)] sm:grid-cols-[minmax(0,1fr)_22px_minmax(0,1fr)]"
                            : "grid-cols-1 md:grid-cols-[minmax(0,1fr)_22px_minmax(0,1fr)]"
                    }`}
                >
                    {/* Left Column (Odd) */}
                    <div
                        className={`min-w-0 space-y-1.5 ${
                            mobileSide === "right" ? "hidden md:block" : "block"
                        }`}
                    >
                        {schedule.left.map((slot) => (
                            <BreakerRow
                                key={
                                    slot.kind === "circuit" && slot.circuit
                                        ? slot.circuit.id
                                        : `l-${slot.position}`
                                }
                                slot={slot}
                                side="left"
                                isHighlighted={slot.circuit ? matchesFilter(slot.circuit) : true}
                                applianceNames={getApplianceNames(slot.circuit)}
                                liveLoad={
                                    slot.circuit ? liveLoadByCircuitId?.get(slot.circuit.id) : undefined
                                }
                                onSelectCircuit={onSelectCircuit}
                                onAddAtSlot={onAddAtSlot}
                            />
                        ))}
                    </div>

                    {/* Central Dual Copper Busbar Rail */}
                    <div
                        aria-hidden="true"
                        className={`relative flex flex-col items-center justify-between overflow-hidden rounded-full border border-amber-700/45 bg-gradient-to-b from-amber-700/35 via-amber-500/45 to-amber-700/35 py-4 shadow-inner ${
                            mobileSide !== "both" ? "hidden md:flex" : "flex"
                        }`}
                    >
                        <span className="h-full w-[3px] rounded-full bg-gradient-to-b from-amber-400/70 via-orange-300/80 to-amber-400/70" />
                    </div>

                    {/* Right Column (Even) */}
                    <div
                        className={`min-w-0 space-y-1.5 ${
                            mobileSide === "left" ? "hidden md:block" : "block"
                        }`}
                    >
                        {schedule.right.map((slot) => (
                            <BreakerRow
                                key={
                                    slot.kind === "circuit" && slot.circuit
                                        ? slot.circuit.id
                                        : `r-${slot.position}`
                                }
                                slot={slot}
                                side="right"
                                isHighlighted={slot.circuit ? matchesFilter(slot.circuit) : true}
                                applianceNames={getApplianceNames(slot.circuit)}
                                liveLoad={
                                    slot.circuit ? liveLoadByCircuitId?.get(slot.circuit.id) : undefined
                                }
                                onSelectCircuit={onSelectCircuit}
                                onAddAtSlot={onAddAtSlot}
                            />
                        ))}
                    </div>
                </div>

                {/* Color Legend Footer */}
                <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3 text-[11px] text-[var(--text-muted)]">
                    <div className="flex flex-wrap items-center gap-3">
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-zinc-400" />
                            15A
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-sky-400" />
                            20A
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-amber-400" />
                            30–40A
                        </span>
                        <span className="inline-flex items-center gap-1.5">
                            <span className="h-2.5 w-2.5 rounded-sm bg-red-500" />
                            50A+
                        </span>
                    </div>
                    <span className="hidden sm:inline">
                        Click any breaker to view info or add/remove appliances · Click any spare to add a
                        breaker
                    </span>
                </div>
            </div>
        </div>
    );
}
