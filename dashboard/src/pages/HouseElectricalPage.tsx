import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { CheckCircle2, GitBranch, LayoutGrid, List, Plus, Search, Trash2, WifiOff, Zap } from "lucide-react";
import { api, sentinelQueries, type HouseCircuit } from "../api/client";
import { HomeElectricalGridDiagram } from "../components/house/HomeElectricalGridDiagram";
import { HouseSubNav } from "../components/house/HouseShared";
import { Badge, Button, IosSwitch, ModalDialog, PageHeader, SegmentedControl } from "../components/ui";
import { readOfflineAssets, readOfflineCircuits, saveOfflineCircuits } from "../pwa/offlineVault";
import { toast } from "../store/toastStore";

const AMP_PRESETS = [15, 20, 30, 40, 50, 60, 100] as const;

interface PanelSlotRender {
    kind: "circuit" | "occupied_lower" | "empty";
    position: number;
    circuit?: HouseCircuit;
}

function ampBadgeClass(amps?: number | null): string {
    if (!amps) return "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]";
    if (amps >= 50) return "border-red-500/40 bg-red-500/15 text-red-400";
    if (amps >= 30) return "border-amber-500/40 bg-amber-500/15 text-amber-400";
    if (amps >= 20) return "border-sky-500/40 bg-sky-500/15 text-sky-400";
    return "border-[var(--border-strong)] bg-[var(--bg-subtle)] text-[var(--text-secondary)]";
}

function buildPanelColumns(
    circuits: HouseCircuit[],
    maxSlots: number,
): { left: PanelSlotRender[]; right: PanelSlotRender[] } {
    const byPos = new Map<number, HouseCircuit>();
    for (const c of circuits) {
        for (const p of c.positions) {
            byPos.set(p, c);
        }
    }

    const left: PanelSlotRender[] = [];
    const right: PanelSlotRender[] = [];

    const fillColumn = (positions: number[], target: PanelSlotRender[]) => {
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
    };

    const oddPositions: number[] = [];
    const evenPositions: number[] = [];
    for (let i = 1; i <= maxSlots; i += 1) {
        if (i % 2 === 1) oddPositions.push(i);
        else evenPositions.push(i);
    }
    fillColumn(oddPositions, left);
    fillColumn(evenPositions, right);
    return { left, right };
}

export function HouseElectricalPage() {
    const queryClient = useQueryClient();
    const {
        data: liveCircuits,
        isLoading: liveLoading,
        isError: circuitsError,
    } = useQuery(sentinelQueries.houseCircuits(null));
    const { data: liveAssets } = useQuery(sentinelQueries.houseAssets("sys-electrical"));
    const { data: allHouseAssets = [] } = useQuery(sentinelQueries.houseAssets(null));
    const { data: houseRelationships = [] } = useQuery(sentinelQueries.houseRelationships(null));
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: energy } = useQuery({
        queryKey: ["stats-energy"],
        queryFn: api.getEnergyInsights,
        staleTime: 60_000,
    });

    const { data: offlineCircuits = [] } = useQuery({
        queryKey: ["offline-circuits-vault"],
        queryFn: readOfflineCircuits,
        staleTime: Infinity,
    });
    const { data: offlineAssets = [] } = useQuery({
        queryKey: ["offline-assets-vault"],
        queryFn: readOfflineAssets,
        staleTime: Infinity,
    });

    useEffect(() => {
        if (liveCircuits && liveCircuits.length > 0) {
            void saveOfflineCircuits(liveCircuits);
        }
    }, [liveCircuits]);

    const usingOfflineVault = Boolean((circuitsError || !liveCircuits) && offlineCircuits.length > 0);
    const circuits = useMemo(
        () => liveCircuits ?? (usingOfflineVault ? offlineCircuits : []),
        [liveCircuits, usingOfflineVault, offlineCircuits],
    );
    const assets = useMemo(
        () => liveAssets ?? (usingOfflineVault ? offlineAssets : []),
        [liveAssets, usingOfflineVault, offlineAssets],
    );
    const isLoading = liveLoading && !usingOfflineVault;

    const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null);
    const [viewMode, setViewMode] = useState<"grid" | "panel" | "list">("grid");
    const [poleFilter, setPoleFilter] = useState<"all" | "1p" | "2p" | "verified">("all");
    const [searchFilter, setSearchFilter] = useState("");
    const [customSlotCap, setCustomSlotCap] = useState<Record<string, number>>({});

    // Breaker editor modal (serves both Add and Edit!)
    const [modalOpen, setModalOpen] = useState(false);
    const [editingCircuit, setEditingCircuit] = useState<HouseCircuit | null>(null);
    const [slotStart, setSlotStart] = useState<number>(1);
    const [poleCount, setPoleCount] = useState<1 | 2>(1);
    const [label, setLabel] = useState("");
    const [amperes, setAmperes] = useState<string>("20");
    const [verified, setVerified] = useState<boolean>(true);
    const [note, setNote] = useState("");
    const [loadNotes, setLoadNotes] = useState("");

    const panels = useMemo(() => {
        const panelAssets = assets.filter((a) => a.category.includes("panel") || a.id.includes("elec-"));
        const idsFromCircuits = Array.from(new Set(circuits.map((c) => c.panel_asset_id)));
        const list: Array<{ id: string; name: string }> = [];
        for (const id of idsFromCircuits) {
            const found = panelAssets.find((p) => p.id === id) ?? assets.find((a) => a.id === id);
            list.push({ id, name: found?.name ?? id });
        }
        for (const p of panelAssets) {
            if (!list.some((x) => x.id === p.id) && p.category.includes("panel")) {
                list.push({ id: p.id, name: p.name });
            }
        }
        if (list.length === 0) {
            list.push({ id: "elec-main", name: "Main Breaker Panel" });
        }
        return list;
    }, [assets, circuits]);

    const activePanelId = selectedPanelId ?? panels[0]?.id ?? "elec-main";
    const activePanel = panels.find((p) => p.id === activePanelId);
    const activePanelAsset = assets.find((a) => a.id === activePanelId);

    const panelCircuits = useMemo(
        () => circuits.filter((c) => c.panel_asset_id === activePanelId),
        [circuits, activePanelId],
    );

    const filteredCircuits = useMemo(() => {
        const q = searchFilter.trim().toLowerCase();
        return panelCircuits.filter((c) => {
            if (poleFilter === "1p" && c.pole_count !== 1) return false;
            if (poleFilter === "2p" && c.pole_count < 2) return false;
            if (poleFilter === "verified" && c.verification_status !== "verified") return false;
            if (!q) return true;
            return (
                c.label_verbatim.toLowerCase().includes(q) ||
                c.positions.join(" ").includes(q) ||
                (c.note ?? "").toLowerCase().includes(q) ||
                (c.load_notes ?? "").toLowerCase().includes(q) ||
                String(c.amperes ?? "").includes(q)
            );
        });
    }, [panelCircuits, poleFilter, searchFilter]);

    const maxSlots = useMemo(() => {
        const override = customSlotCap[activePanelId];
        if (override) return override;
        const maxPos = panelCircuits.flatMap((c) => c.positions).reduce((m, v) => Math.max(m, v), 0);
        if (activePanelId === "elec-main") return Math.max(42, maxPos % 2 === 0 ? maxPos : maxPos + 1);
        if (activePanelId === "elec-well-septic") return Math.max(12, maxPos % 2 === 0 ? maxPos : maxPos + 1);
        return Math.max(20, maxPos % 2 === 0 ? maxPos : maxPos + 1);
    }, [activePanelId, panelCircuits, customSlotCap]);

    const schedule = useMemo(() => buildPanelColumns(panelCircuits, maxSlots), [panelCircuits, maxSlots]);

    const matchesSearchOrFilter = (c: HouseCircuit): boolean => {
        if (poleFilter === "1p" && c.pole_count !== 1) return false;
        if (poleFilter === "2p" && c.pole_count < 2) return false;
        if (poleFilter === "verified" && c.verification_status !== "verified") return false;
        const q = searchFilter.trim().toLowerCase();
        if (!q) return true;
        return (
            c.label_verbatim.toLowerCase().includes(q) ||
            c.positions.join(" ").includes(q) ||
            (c.note ?? "").toLowerCase().includes(q) ||
            String(c.amperes ?? "").includes(q)
        );
    };

    const openAddAtSlot = (position: number) => {
        setEditingCircuit(null);
        setSlotStart(position);
        setPoleCount(1);
        setLabel("");
        setAmperes("20");
        setVerified(true);
        setNote("");
        setLoadNotes("");
        setModalOpen(true);
    };

    const openEditCircuit = (c: HouseCircuit) => {
        setEditingCircuit(c);
        const sorted = [...c.positions].sort((a, b) => a - b);
        setSlotStart(sorted[0] ?? 1);
        setPoleCount(c.pole_count >= 2 ? 2 : 1);
        setLabel(c.label_verbatim);
        setAmperes(c.amperes ? String(c.amperes) : "");
        setVerified(c.verification_status === "verified");
        setNote(c.note ?? "");
        setLoadNotes(c.load_notes ?? "");
        setModalOpen(true);
    };

    const computedPositions = useMemo(
        () => (poleCount === 2 ? [slotStart, slotStart + 2] : [slotStart]),
        [slotStart, poleCount],
    );

    const invalidateCircuits = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-circuits"] }),
            queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
        ]);
    };

    const saveMutation = useMutation({
        mutationFn: async () => {
            const parsedAmps = amperes.trim() ? Number.parseInt(amperes.trim(), 10) : null;
            const cleanAmps = parsedAmps && !Number.isNaN(parsedAmps) ? parsedAmps : null;
            const status = verified ? "verified" : "label_reported_untraced";
            if (editingCircuit) {
                return api.houseUpdateCircuit(editingCircuit.id, {
                    positions: computedPositions,
                    pole_count: poleCount,
                    label_verbatim: label.trim(),
                    amperes: cleanAmps,
                    verification_status: status,
                    note: note.trim() || null,
                    load_notes: loadNotes.trim() || null,
                });
            }
            return api.houseCreateCircuit({
                panel_asset_id: activePanelId,
                positions: computedPositions,
                pole_count: poleCount,
                label_verbatim: label.trim(),
                amperes: cleanAmps,
                verification_status: status,
                note: note.trim() || null,
                load_notes: loadNotes.trim() || null,
            });
        },
        onSuccess: async () => {
            setModalOpen(false);
            toast.ok(editingCircuit ? `Updated "${label.trim()}"` : `Added breaker "${label.trim()}"`);
            await invalidateCircuits();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save breaker");
        },
    });

    const deleteMutation = useMutation({
        mutationFn: (id: string) => api.houseDeleteCircuit(id),
        onSuccess: async () => {
            setModalOpen(false);
            toast.info("Breaker removed from panel");
            await invalidateCircuits();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not delete breaker");
        },
    });

    const renderBreakerSlot = (slot: PanelSlotRender, side: "left" | "right") => {
        if (slot.kind === "empty") {
            return (
                <button
                    key={`empty-${slot.position}`}
                    type="button"
                    onClick={() => openAddAtSlot(slot.position)}
                    className={`group flex h-[54px] w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/40 px-3 text-left transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/25 ${
                        side === "right" ? "flex-row-reverse text-right" : ""
                    }`}
                >
                    <span className="flex h-6 w-6 shrink-0 items-center justify-center rounded-md bg-[var(--bg-subtle)] font-mono text-[11px] font-semibold text-[var(--text-muted)] group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]">
                        {slot.position}
                    </span>
                    <span className="inline-flex items-center gap-1 text-xs text-[var(--text-muted)] group-hover:text-[var(--accent)]">
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add breaker</span>
                    </span>
                </button>
            );
        }

        const c = slot.circuit;
        if (!c) return null;
        const isTwoPole = c.pole_count >= 2;
        const isHighlighted = matchesSearchOrFilter(c);
        const isVerified = c.verification_status === "verified";

        // Physical breaker switch graphic positioned next to the central busbar
        const switchHandle = (
            <div
                className={`flex shrink-0 items-center gap-1.5 ${side === "right" ? "flex-row-reverse" : ""}`}
            >
                <span
                    className={`inline-flex min-w-[36px] items-center justify-center rounded-md border px-1.5 py-0.5 font-mono text-[11px] font-bold ${ampBadgeClass(
                        c.amperes,
                    )}`}
                >
                    {c.amperes ? `${c.amperes}A` : "—"}
                </span>
                {/* Physical toggle nub */}
                <div
                    className={`flex flex-col items-center justify-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-terminal)] px-1 shadow-inner ${
                        isTwoPole ? "h-14 w-5" : "h-7 w-5"
                    }`}
                    title={isTwoPole ? "2-Pole 240V Breaker" : "1-Pole 120V Breaker"}
                >
                    <span
                        className={`block w-2.5 rounded-sm ${
                            isTwoPole ? "h-9 bg-[var(--accent)]" : "h-3.5 bg-[var(--text-secondary)]"
                        }`}
                    />
                </div>
            </div>
        );

        return (
            <button
                key={c.id}
                type="button"
                onClick={() => openEditCircuit(c)}
                className={`group flex w-full cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2 text-left transition active:scale-[0.99] hover:border-[var(--accent)] ${
                    isTwoPole
                        ? "h-[114px] border-[var(--accent)]/40 bg-[var(--accent-soft)]/20"
                        : "h-[54px] border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                } ${!isHighlighted ? "opacity-30" : ""} ${
                    side === "right" ? "flex-row-reverse text-right" : ""
                }`}
            >
                <div
                    className={`flex min-w-0 flex-1 items-center gap-2.5 ${
                        side === "right" ? "flex-row-reverse" : ""
                    }`}
                >
                    <span className="flex h-6 min-w-[26px] shrink-0 items-center justify-center rounded-md bg-[var(--bg-subtle)] px-1 font-mono text-[11px] font-bold text-[var(--text-primary)]">
                        {c.positions.join("/")}
                    </span>
                    <div className="min-w-0 flex-1">
                        <div className={`flex items-center gap-1.5 ${side === "right" ? "justify-end" : ""}`}>
                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                {c.label_verbatim}
                            </span>
                            {isVerified && (
                                <CheckCircle2
                                    className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]"
                                    aria-label="Verified"
                                />
                            )}
                        </div>
                        {(c.note || isTwoPole) && (
                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                {c.note ? c.note : "2-Pole · 240V"}
                            </div>
                        )}
                    </div>
                </div>
                {switchHandle}
            </button>
        );
    };

    const occupiedSlots = panelCircuits.reduce((sum, c) => sum + Math.max(1, c.positions.length), 0);
    const verifiedCount = panelCircuits.filter((c) => c.verification_status === "verified").length;

    return (
        <div className="w-full space-y-5 pb-8">
            <div className="hidden sm:block">
                <PageHeader
                    title="Breaker Panel"
                    description="Interactive electrical panel — tap any empty slot to add a breaker or tap any circuit to edit, label, or verify it."
                    actions={
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                const used = new Set(panelCircuits.flatMap((c) => c.positions));
                                let firstFree = 1;
                                while (used.has(firstFree) && firstFree <= maxSlots) firstFree += 1;
                                openAddAtSlot(firstFree);
                            }}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            Add Breaker
                        </Button>
                    }
                />
            </div>

            <HouseSubNav />

            {usingOfflineVault && (
                <div className="flex items-center gap-2 rounded-xl border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--status-info)]">
                    <WifiOff className="h-4 w-4 shrink-0" />
                    <span>Offline Breaker Vault active ({offlineCircuits.length} circuits cached).</span>
                </div>
            )}

            {/* Panel Switcher + Toolbar */}
            <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
                <div className="flex flex-wrap items-center gap-2">
                    {viewMode !== "grid" &&
                        panels.map((p) => {
                            const count = circuits.filter((c) => c.panel_asset_id === p.id).length;
                            const active = p.id === activePanelId;
                            return (
                                <button
                                    key={p.id}
                                    type="button"
                                    onClick={() => setSelectedPanelId(p.id)}
                                    className={`inline-flex min-h-[40px] cursor-pointer items-center gap-2 rounded-xl border px-3.5 text-xs font-semibold transition ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Zap className="h-3.5 w-3.5" />
                                    <span>{p.name}</span>
                                    <span className="font-mono opacity-80">{count}</span>
                                </button>
                            );
                        })}
                    {viewMode === "grid" && (
                        <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                            <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 font-medium text-[var(--text-secondary)]">
                                <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {panels.length} panels · {circuits.length} circuits · Tap any node to inspect
                                or edit
                            </span>
                        </div>
                    )}
                    {viewMode !== "grid" && activePanelAsset && (
                        <Link
                            to="/house/assets/$assetId"
                            params={{ assetId: activePanelAsset.id }}
                            className="text-xs font-medium text-[var(--accent)] hover:underline"
                        >
                            Panel details →
                        </Link>
                    )}
                </div>

                <div className="flex flex-wrap items-center gap-2">
                    {viewMode !== "grid" && (
                        <>
                            <div className="relative min-w-[200px] flex-1 sm:flex-none">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    type="search"
                                    value={searchFilter}
                                    onChange={(e) => setSearchFilter(e.target.value)}
                                    placeholder="Search breaker or room…"
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>

                            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                                {(
                                    [
                                        { id: "all", label: "All" },
                                        { id: "2p", label: "240V (2P)" },
                                        { id: "verified", label: "Verified" },
                                    ] as const
                                ).map((f) => (
                                    <button
                                        key={f.id}
                                        type="button"
                                        onClick={() => setPoleFilter(f.id)}
                                        className={`cursor-pointer rounded-lg px-2.5 py-1 font-medium transition ${
                                            poleFilter === f.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {f.label}
                                    </button>
                                ))}
                            </div>
                        </>
                    )}

                    <SegmentedControl
                        ariaLabel="Electrical panel view mode"
                        value={viewMode}
                        onChange={setViewMode}
                        tone="accent"
                        size="sm"
                        className="w-full sm:w-[258px]"
                        options={[
                            {
                                value: "grid",
                                label: (
                                    <>
                                        <GitBranch className="h-3.5 w-3.5" />
                                        <span>Grid</span>
                                    </>
                                ),
                            },
                            {
                                value: "panel",
                                label: (
                                    <>
                                        <LayoutGrid className="h-3.5 w-3.5" />
                                        <span>Panel</span>
                                    </>
                                ),
                            },
                            {
                                value: "list",
                                label: (
                                    <>
                                        <List className="h-3.5 w-3.5" />
                                        <span>List</span>
                                    </>
                                ),
                            },
                        ]}
                    />
                </div>
            </div>

            {isLoading ? (
                <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                    Loading electrical grid…
                </div>
            ) : viewMode === "grid" ? (
                <HomeElectricalGridDiagram
                    circuits={circuits}
                    assets={allHouseAssets.length > 0 ? allHouseAssets : assets}
                    relationships={houseRelationships}
                    resources={resources}
                    energy={energy}
                    onEditCircuit={openEditCircuit}
                />
            ) : viewMode === "panel" ? (
                /* ── Realistic Physical 2-Column Breaker Panel Enclosure ── */
                <div className="sentinel-surface-card overflow-hidden rounded-2xl border-2 border-[var(--border-strong)]/80">
                    {/* Panel Metal Header + Main Breaker */}
                    <div className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-4 py-3.5 sm:px-6">
                        <div className="flex items-center gap-3">
                            <div className="flex h-10 w-10 items-center justify-center rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Zap className="h-5 w-5" />
                            </div>
                            <div>
                                <div className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                    {activePanel?.name ?? "Breaker Panel"}
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    {occupiedSlots} of {maxSlots} slots used · {verifiedCount} verified
                                </div>
                            </div>
                        </div>

                        <div className="flex flex-wrap items-center gap-2">
                            <label className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                                <span>Spaces</span>
                                <select
                                    value={maxSlots}
                                    onChange={(e) =>
                                        setCustomSlotCap((prev) => ({
                                            ...prev,
                                            [activePanelId]: Number(e.target.value),
                                        }))
                                    }
                                    className="h-8 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 font-mono text-xs text-[var(--text-primary)]"
                                >
                                    {[12, 16, 20, 24, 30, 40, 42].map((n) => (
                                        <option key={n} value={n}>
                                            {n}
                                        </option>
                                    ))}
                                </select>
                            </label>
                            <Button
                                size="sm"
                                variant="primary"
                                className="sm:hidden"
                                onClick={() => openAddAtSlot(1)}
                            >
                                <Plus className="h-3.5 w-3.5" /> Add
                            </Button>
                        </div>
                    </div>

                    {/* Two-Column Physical Breaker Layout with Central Busbar */}
                    <div className="p-3 sm:p-5">
                        <div className="grid grid-cols-1 gap-4 lg:grid-cols-[1fr_14px_1fr] lg:gap-3">
                            {/* Left Column (Odd Slots 1, 3, 5…) */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between px-1 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>Left Side (Odd)</span>
                                    <span>Bus</span>
                                </div>
                                {schedule.left.map((slot) => renderBreakerSlot(slot, "left"))}
                            </div>

                            {/* Central Busbar Spine (desktop) */}
                            <div
                                aria-hidden="true"
                                className="hidden flex-col items-center justify-between rounded-full border border-[var(--border-strong)]/60 bg-gradient-to-b from-[var(--border-strong)]/50 via-[var(--bg-subtle)] to-[var(--border-strong)]/50 py-6 lg:flex"
                            >
                                <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                                <span className="h-2 w-2 rounded-full bg-[var(--border-strong)]" />
                                <span className="h-2 w-2 rounded-full bg-[var(--accent)]" />
                            </div>

                            {/* Right Column (Even Slots 2, 4, 6…) */}
                            <div className="space-y-1.5">
                                <div className="flex items-center justify-between px-1 pb-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    <span>Bus</span>
                                    <span>Right Side (Even)</span>
                                </div>
                                {schedule.right.map((slot) => renderBreakerSlot(slot, "right"))}
                            </div>
                        </div>
                    </div>
                </div>
            ) : (
                /* ── Clean Card-Grid List View ── */
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                    {filteredCircuits.map((c) => (
                        <button
                            key={c.id}
                            type="button"
                            onClick={() => openEditCircuit(c)}
                            className="sentinel-surface-card flex cursor-pointer flex-col justify-between gap-2 rounded-xl p-3.5 text-left transition hover:border-[var(--accent)]"
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                        {c.label_verbatim}
                                    </div>
                                    {c.note && (
                                        <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                            {c.note}
                                        </div>
                                    )}
                                </div>
                                <span
                                    className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-xs font-bold ${ampBadgeClass(
                                        c.amperes,
                                    )}`}
                                >
                                    {c.amperes ? `${c.amperes}A` : "—"}
                                </span>
                            </div>
                            <div className="flex items-center justify-between gap-2 pt-1 text-xs">
                                <span className="font-mono text-[var(--text-muted)]">
                                    Slot {c.positions.join("–")} · {c.pole_count}P
                                </span>
                                <Badge tone={c.verification_status === "verified" ? "ok" : "neutral"}>
                                    {c.verification_status === "verified" ? "Verified" : "Untraced"}
                                </Badge>
                            </div>
                        </button>
                    ))}
                </div>
            )}

            {/* Add / Edit Breaker Modal */}
            <ModalDialog
                open={modalOpen}
                size="md"
                onOpenChange={setModalOpen}
                title={
                    editingCircuit
                        ? `Edit Breaker (Slot ${computedPositions.join("/")})`
                        : `Add Breaker (Slot ${computedPositions.join("/")})`
                }
                description={`${activePanel?.name ?? "Electrical Panel"} · Configure breaker label, amperage, and pole size.`}
                footer={
                    <div className="flex w-full items-center justify-between gap-2">
                        {editingCircuit ? (
                            <Button
                                size="sm"
                                variant="ghost"
                                disabled={deleteMutation.isPending}
                                onClick={() => deleteMutation.mutate(editingCircuit.id)}
                                className="text-[var(--status-err)] hover:bg-[var(--status-err-bg)]"
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                            </Button>
                        ) : (
                            <span />
                        )}
                        <div className="flex items-center gap-2">
                            <Button size="sm" variant="ghost" onClick={() => setModalOpen(false)}>
                                Cancel
                            </Button>
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={!label.trim() || saveMutation.isPending}
                                onClick={() => saveMutation.mutate()}
                            >
                                {saveMutation.isPending
                                    ? "Saving…"
                                    : editingCircuit
                                      ? "Save Changes"
                                      : "Add Breaker"}
                            </Button>
                        </div>
                    </div>
                }
            >
                <div className="space-y-4 text-xs">
                    <div>
                        <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                            Circuit Label
                        </label>
                        <input
                            type="text"
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            placeholder="e.g. Kitchen Outlets, Well Pump, Master Bedroom"
                            autoFocus
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-3">
                        <div>
                            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                Starting Slot
                            </label>
                            <input
                                type="number"
                                min={1}
                                max={84}
                                value={slotStart}
                                onChange={(e) => setSlotStart(Math.max(1, Number(e.target.value) || 1))}
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                Breaker Type
                            </label>
                            <SegmentedControl
                                ariaLabel="Breaker pole type"
                                value={String(poleCount)}
                                onChange={(v) => setPoleCount(v === "2" ? 2 : 1)}
                                tone="accent"
                                size="sm"
                                options={[
                                    { value: "1", label: "1-Pole (120V)" },
                                    { value: "2", label: "2-Pole (240V)" },
                                ]}
                            />
                        </div>
                    </div>

                    <div>
                        <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                            Amperage Rating
                        </label>
                        <div className="flex flex-wrap items-center gap-1.5">
                            {AMP_PRESETS.map((a) => {
                                const active = Number(amperes) === a;
                                return (
                                    <button
                                        key={a}
                                        type="button"
                                        onClick={() => setAmperes(String(a))}
                                        className={`h-8 cursor-pointer rounded-lg border px-2.5 font-mono text-xs font-semibold transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {a}A
                                    </button>
                                );
                            })}
                            <input
                                type="number"
                                min={1}
                                max={400}
                                value={amperes}
                                onChange={(e) => setAmperes(e.target.value)}
                                placeholder="Custom"
                                className="h-8 w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                            Rooms / What It Controls (optional)
                        </label>
                        <input
                            type="text"
                            value={note}
                            onChange={(e) => setNote(e.target.value)}
                            placeholder="e.g. Island outlets, microwave, fridge"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3.5 py-2.5">
                        <div>
                            <div className="font-medium text-[var(--text-primary)]">Physically verified</div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                                Confirmed this breaker controls the labeled rooms or appliance
                            </div>
                        </div>
                        <IosSwitch
                            size="sm"
                            checked={verified}
                            onChange={setVerified}
                            ariaLabel="Physically verified breaker"
                        />
                    </div>
                </div>
            </ModalDialog>
        </div>
    );
}
