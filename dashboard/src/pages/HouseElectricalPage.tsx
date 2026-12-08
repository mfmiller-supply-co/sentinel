import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { createColumnHelper } from "@tanstack/react-table";
import { Link } from "@tanstack/react-router";
import { GitBranch, LayoutGrid, Plug, Plus, Search, Table2, WifiOff, Zap } from "lucide-react";
import {
    api,
    sentinelQueries,
    type HouseAsset,
    type HouseCircuit,
    type HouseRelationship,
} from "../api/client";
import { BreakerInspectorModal } from "../components/house/BreakerInspectorModal";
import {
    BreakerPanelBoard,
    ampHandlePalette,
    buildPanelSchedule,
    getCircuitApplianceSummary,
} from "../components/house/BreakerPanelBoard";
import { HomeElectricalGridDiagram } from "../components/house/HomeElectricalGridDiagram";
import { HouseDataTable } from "../components/house/HouseDataTable";
import { HouseSubNav } from "../components/house/HouseShared";
import { Badge, Button, PageHeader, SegmentedControl } from "../components/ui";
import { readOfflineAssets, readOfflineCircuits, saveOfflineCircuits } from "../pwa/offlineVault";

interface CircuitTableRow {
    circuit: HouseCircuit;
    appliances: string[];
}

const circuitCol = createColumnHelper<CircuitTableRow>();

const CIRCUIT_COLUMNS = [
    circuitCol.accessor((row) => Math.min(...row.circuit.positions, 999), {
        id: "slot",
        header: "Slot",
        cell: (info) => (
            <span className="font-mono text-xs font-semibold text-[var(--text-primary)]">
                {info.row.original.circuit.positions.join("–")}
            </span>
        ),
    }),
    circuitCol.accessor((row) => row.circuit.label_verbatim, {
        id: "circuit",
        header: "Circuit",
        cell: (info) => {
            const c = info.row.original.circuit;
            return (
                <div className="min-w-0 max-w-xs">
                    <div className="font-semibold text-[var(--text-primary)]">{c.label_verbatim}</div>
                    {c.note && (
                        <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">{c.note}</div>
                    )}
                </div>
            );
        },
    }),
    circuitCol.accessor((row) => row.appliances.join(", "), {
        id: "appliances",
        header: "Appliances & Loads",
        cell: (info) => {
            const list = info.row.original.appliances;
            if (list.length === 0) return <span className="text-[var(--text-muted)]">—</span>;
            const visible = list.slice(0, 3);
            const extra = list.length - visible.length;
            return (
                <div className="flex flex-wrap items-center gap-1">
                    {visible.map((name) => (
                        <span
                            key={name}
                            className="inline-flex max-w-[150px] items-center gap-1 truncate rounded-md bg-[var(--bg-subtle)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                            <Plug className="h-2.5 w-2.5 shrink-0 text-[var(--accent)]" />
                            <span className="truncate">{name}</span>
                        </span>
                    ))}
                    {extra > 0 && <span className="text-[11px] text-[var(--text-muted)]">+{extra}</span>}
                </div>
            );
        },
    }),
    circuitCol.accessor((row) => row.circuit.amperes ?? 0, {
        id: "amps",
        header: "Amps",
        cell: (info) => {
            const amps = info.row.original.circuit.amperes;
            return (
                <span
                    className={`inline-flex min-w-[42px] items-center justify-center rounded-md border px-2 py-0.5 font-mono text-xs font-bold ${ampHandlePalette(amps).pill}`}
                >
                    {amps ? `${amps}A` : "—"}
                </span>
            );
        },
    }),
    circuitCol.accessor((row) => row.circuit.pole_count, {
        id: "poles",
        header: "Poles",
        cell: (info) => {
            const poles = info.getValue();
            return (
                <span className="whitespace-nowrap font-mono text-xs text-[var(--text-secondary)]">
                    {poles}P · {poles >= 2 ? "240V" : "120V"}
                </span>
            );
        },
    }),
    circuitCol.accessor((row) => row.circuit.verification_status, {
        id: "status",
        header: "Status",
        meta: { align: "right" },
        cell: (info) => {
            const verified = info.getValue() === "verified";
            return <Badge tone={verified ? "ok" : "neutral"}>{verified ? "Verified" : "Untraced"}</Badge>;
        },
    }),
];

export function HouseElectricalPage() {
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
    const { data: circuitLoads } = useQuery({
        queryKey: ["stats-circuit-loads"],
        queryFn: api.getCircuitLoads,
        staleTime: 15_000,
        refetchInterval: 25_000,
    });
    const liveLoadByCircuitId = useMemo(
        () => new Map((circuitLoads?.circuits ?? []).map((c) => [c.circuit_id, c])),
        [circuitLoads],
    );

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
    const mergedAssets = useMemo(
        () => (allHouseAssets.length > 0 ? allHouseAssets : assets),
        [allHouseAssets, assets],
    );
    const assetById = useMemo(
        () => new Map<string, HouseAsset>(mergedAssets.map((a) => [a.id, a])),
        [mergedAssets],
    );
    const isLoading = liveLoading && !usingOfflineVault;

    const [selectedPanelId, setSelectedPanelId] = useState<string | null>(null);
    const [viewMode, setViewMode] = useState<"panel" | "list" | "grid">("panel");
    const [poleFilter, setPoleFilter] = useState<"all" | "1p" | "2p" | "verified">("all");
    const [searchFilter, setSearchFilter] = useState("");
    const [customSlotCap, setCustomSlotCap] = useState<Record<string, number>>({});

    // Breaker inspector/editor modal state
    const [inspectorOpen, setInspectorOpen] = useState(false);
    const [selectedCircuitId, setSelectedCircuitId] = useState<string | null>(null);
    const [addSlotStart, setAddSlotStart] = useState<number>(1);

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
    const panelBrandModel = [
        activePanelAsset?.manufacturer,
        activePanelAsset?.model ?? activePanelAsset?.candidate_model,
    ]
        .filter(Boolean)
        .join(" · ");

    const panelCircuits = useMemo(
        () => circuits.filter((c) => c.panel_asset_id === activePanelId),
        [circuits, activePanelId],
    );

    const getApplianceLabels = (
        c: HouseCircuit,
        rels: HouseRelationship[],
        assetsMap: Map<string, HouseAsset>,
    ): string[] => {
        const summary = getCircuitApplianceSummary(c, rels, assetsMap);
        return [...summary.linkedAssets.map((l) => l.asset.name), ...summary.customAppliances];
    };

    const matchesSearchOrFilter = (c: HouseCircuit): boolean => {
        if (poleFilter === "1p" && c.pole_count !== 1) return false;
        if (poleFilter === "2p" && c.pole_count < 2) return false;
        if (poleFilter === "verified" && c.verification_status !== "verified") return false;
        const q = searchFilter.trim().toLowerCase();
        if (!q) return true;
        const appliances = getApplianceLabels(c, houseRelationships, assetById).join(" ").toLowerCase();
        return (
            c.label_verbatim.toLowerCase().includes(q) ||
            c.positions.join(" ").includes(q) ||
            (c.note ?? "").toLowerCase().includes(q) ||
            (c.load_notes ?? "").toLowerCase().includes(q) ||
            appliances.includes(q) ||
            String(c.amperes ?? "").includes(q)
        );
    };

    const tableRows = useMemo<CircuitTableRow[]>(() => {
        return panelCircuits
            .filter((c) => {
                if (poleFilter === "1p" && c.pole_count !== 1) return false;
                if (poleFilter === "2p" && c.pole_count < 2) return false;
                if (poleFilter === "verified" && c.verification_status !== "verified") return false;
                const q = searchFilter.trim().toLowerCase();
                if (!q) return true;
                const summary = getCircuitApplianceSummary(c, houseRelationships, assetById);
                const appliances = [
                    ...summary.linkedAssets.map((l) => l.asset.name),
                    ...summary.customAppliances,
                ]
                    .join(" ")
                    .toLowerCase();
                return (
                    c.label_verbatim.toLowerCase().includes(q) ||
                    c.positions.join(" ").includes(q) ||
                    (c.note ?? "").toLowerCase().includes(q) ||
                    (c.load_notes ?? "").toLowerCase().includes(q) ||
                    appliances.includes(q) ||
                    String(c.amperes ?? "").includes(q)
                );
            })
            .map((circuit) => {
                const summary = getCircuitApplianceSummary(circuit, houseRelationships, assetById);
                return {
                    circuit,
                    appliances: [
                        ...summary.linkedAssets.map((l) => l.asset.name),
                        ...summary.customAppliances,
                    ],
                };
            });
    }, [panelCircuits, poleFilter, searchFilter, houseRelationships, assetById]);

    const maxSlots = useMemo(() => {
        const override = customSlotCap[activePanelId];
        if (override) return override;
        const maxPos = panelCircuits.flatMap((c) => c.positions).reduce((m, v) => Math.max(m, v), 0);
        if (activePanelId === "elec-main") return Math.max(42, maxPos % 2 === 0 ? maxPos : maxPos + 1);
        if (activePanelId === "elec-well-septic") return Math.max(12, maxPos % 2 === 0 ? maxPos : maxPos + 1);
        return Math.max(20, maxPos % 2 === 0 ? maxPos : maxPos + 1);
    }, [activePanelId, panelCircuits, customSlotCap]);

    const schedule = useMemo(() => buildPanelSchedule(panelCircuits, maxSlots), [panelCircuits, maxSlots]);

    const openAddAtSlot = (position: number) => {
        setSelectedCircuitId(null);
        setAddSlotStart(position);
        setInspectorOpen(true);
    };

    const openInspectCircuit = (c: HouseCircuit) => {
        setSelectedCircuitId(c.id);
        setInspectorOpen(true);
    };

    const activeCircuit = useMemo(
        () => (selectedCircuitId ? (circuits.find((c) => c.id === selectedCircuitId) ?? null) : null),
        [selectedCircuitId, circuits],
    );

    const occupiedSlots = panelCircuits.reduce((sum, c) => sum + Math.max(1, c.positions.length), 0);
    const verifiedCount = panelCircuits.filter((c) => c.verification_status === "verified").length;
    const totalAmpsInstalled = panelCircuits.reduce((sum, c) => sum + (c.amperes ?? 0), 0);

    const openFirstFreeSlot = () => {
        const used = new Set(panelCircuits.flatMap((c) => c.positions));
        let firstFree = 1;
        while (used.has(firstFree) && firstFree <= maxSlots) firstFree += 1;
        openAddAtSlot(firstFree);
    };

    return (
        <div className="min-w-0 w-full space-y-4 pb-8 sm:space-y-5">
            <div className="hidden sm:block">
                <PageHeader
                    title="Breaker Panel"
                    description="Interactive electrical panel — click any breaker to see specs and add or remove appliances, or tap any spare knockout to add a circuit."
                    actions={
                        <Button size="sm" variant="primary" onClick={openFirstFreeSlot}>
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
                                    className={`inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-xl border px-3 text-xs font-semibold transition ${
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
                        <span className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-secondary)]">
                            <Zap className="h-3.5 w-3.5 text-[var(--accent)]" />
                            {panels.length} panels · {circuits.length} circuits · Tap any node to inspect
                        </span>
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
                            <div className="relative min-w-[180px] flex-1 sm:flex-none">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    type="search"
                                    value={searchFilter}
                                    onChange={(e) => setSearchFilter(e.target.value)}
                                    placeholder="Search breaker or appliance…"
                                    aria-label="Search breaker or appliance"
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                                />
                            </div>

                            <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5 text-xs">
                                {(
                                    [
                                        { id: "all", label: "All" },
                                        { id: "2p", label: "240V" },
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

                    <SegmentedControl<"panel" | "list" | "grid">
                        ariaLabel="Electrical panel view mode"
                        value={viewMode}
                        onChange={setViewMode}
                        tone="accent"
                        size="sm"
                        className="w-full sm:w-[258px]"
                        options={[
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
                                        <Table2 className="h-3.5 w-3.5" />
                                        <span>Table</span>
                                    </>
                                ),
                            },
                            {
                                value: "grid",
                                label: (
                                    <>
                                        <GitBranch className="h-3.5 w-3.5" />
                                        <span>Grid</span>
                                    </>
                                ),
                            },
                        ]}
                    />
                </div>
            </div>

            {circuitLoads && (
                <div
                    aria-label="Live Electrical Load Telemetry"
                    className="sentinel-surface-card grid grid-cols-2 gap-3 rounded-2xl px-4 py-3 sm:grid-cols-4"
                >
                    <div>
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">Live Draw</div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                            {circuitLoads.total_live_watts >= 1000
                                ? `${(circuitLoads.total_live_watts / 1000).toFixed(2)} kW`
                                : `${Math.round(circuitLoads.total_live_watts)} W`}
                        </div>
                    </div>
                    <div>
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">Live Cost / hr</div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                            {circuitLoads.currency}
                            {circuitLoads.live_cost_per_hour.toFixed(2)}
                        </div>
                    </div>
                    <div>
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">Est. Monthly</div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-[var(--accent)]">
                            {circuitLoads.currency}
                            {Math.round(circuitLoads.projected_monthly_usd)}
                            <span className="ml-1 text-[11px] font-normal text-[var(--text-muted)]">
                                @{circuitLoads.currency}
                                {circuitLoads.rate_per_kwh.toFixed(2)}/kWh
                            </span>
                        </div>
                    </div>
                    <div>
                        <div className="text-[11px] font-medium text-[var(--text-muted)]">
                            Active Circuits
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-bold text-emerald-400">
                            {circuitLoads.active_circuits_count}
                            <span className="ml-1 text-xs font-normal text-[var(--text-muted)]">
                                / {circuits.length}
                            </span>
                        </div>
                    </div>
                </div>
            )}

            {isLoading ? (
                <div className="py-12 text-center text-xs text-[var(--text-muted)]">
                    Loading breaker panel…
                </div>
            ) : viewMode === "panel" ? (
                <BreakerPanelBoard
                    panelName={activePanel?.name ?? "Breaker Panel"}
                    panelBrandModel={panelBrandModel || null}
                    maxSlots={maxSlots}
                    occupiedSlots={occupiedSlots}
                    verifiedCount={verifiedCount}
                    totalAmpsInstalled={totalAmpsInstalled}
                    schedule={schedule}
                    relationships={houseRelationships}
                    assetById={assetById}
                    liveLoadByCircuitId={liveLoadByCircuitId}
                    matchesFilter={matchesSearchOrFilter}
                    onChangeMaxSlots={(n) => setCustomSlotCap((prev) => ({ ...prev, [activePanelId]: n }))}
                    onSelectCircuit={openInspectCircuit}
                    onAddAtSlot={openAddAtSlot}
                />
            ) : viewMode === "grid" ? (
                <HomeElectricalGridDiagram
                    circuits={circuits}
                    assets={mergedAssets}
                    relationships={houseRelationships}
                    resources={resources}
                    energy={energy}
                    onEditCircuit={openInspectCircuit}
                />
            ) : (
                <HouseDataTable<CircuitTableRow>
                    data={tableRows}
                    initialSorting={[{ id: "slot", desc: false }]}
                    getRowId={(row) => row.circuit.id}
                    onRowClick={(row) => openInspectCircuit(row.circuit)}
                    columns={CIRCUIT_COLUMNS}
                    renderMobileCard={({ circuit: c, appliances }) => (
                        <button
                            type="button"
                            onClick={() => openInspectCircuit(c)}
                            className="sentinel-surface-card flex w-full cursor-pointer flex-col justify-between gap-2 rounded-xl p-3.5 text-left transition hover:border-[var(--accent)]"
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                        {c.label_verbatim}
                                    </div>
                                    {appliances.length > 0 ? (
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            {appliances.slice(0, 3).map((a) => (
                                                <span
                                                    key={a}
                                                    className="inline-flex items-center gap-1 rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[11px] text-[var(--text-secondary)]"
                                                >
                                                    <Plug className="h-2.5 w-2.5 text-[var(--accent)]" />
                                                    {a}
                                                </span>
                                            ))}
                                            {appliances.length > 3 && (
                                                <span className="text-[11px] text-[var(--text-muted)]">
                                                    +{appliances.length - 3}
                                                </span>
                                            )}
                                        </div>
                                    ) : c.note ? (
                                        <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                            {c.note}
                                        </div>
                                    ) : null}
                                </div>
                                <span
                                    className={`shrink-0 rounded-md border px-2 py-0.5 font-mono text-xs font-bold ${ampHandlePalette(c.amperes).pill}`}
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
                    )}
                />
            )}

            {/* Interactive Breaker Inspector & Appliance Manager */}
            {inspectorOpen && (
                <BreakerInspectorModal
                    key={
                        activeCircuit
                            ? `${activeCircuit.id}-${activeCircuit.updated_at}`
                            : `new-${addSlotStart}`
                    }
                    open={inspectorOpen}
                    onOpenChange={setInspectorOpen}
                    panelId={activePanelId}
                    panelName={activePanel?.name ?? "Electrical Panel"}
                    circuit={activeCircuit}
                    initialSlot={addSlotStart}
                    allAssets={mergedAssets}
                    relationships={houseRelationships}
                />
            )}
        </div>
    );
}
