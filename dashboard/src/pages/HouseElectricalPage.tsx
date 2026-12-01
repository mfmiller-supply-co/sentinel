import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getFilteredRowModel,
    getSortedRowModel,
    useReactTable,
    type SortingState,
} from "@tanstack/react-table";
import {
    AlertTriangle,
    ChevronDown,
    ChevronRight,
    Edit3,
    LayoutGrid,
    List,
    Search,
    WifiOff,
    Zap,
} from "lucide-react";
import { api, sentinelQueries, type HouseCircuit } from "../api/client";
import { HouseSubNav, verificationStatusMeta } from "../components/house/HouseShared";
import { Badge, Button, ModalDialog, PageHeader, Section } from "../components/ui";
import { readOfflineAssets, readOfflineCircuits, saveOfflineCircuits } from "../pwa/offlineVault";

const columnHelper = createColumnHelper<HouseCircuit>();

function buildCircuitColumns(onEdit: (c: HouseCircuit) => void) {
    return [
        columnHelper.accessor("positions", {
            header: "Pos",
            cell: (info) => (
                <span className="font-mono font-semibold text-[var(--text-primary)]">
                    {info.getValue().join("–")}
                </span>
            ),
        }),
        columnHelper.accessor("pole_count", {
            header: "Poles",
            cell: (info) => (
                <Badge tone={info.getValue() >= 2 ? "accent" : "neutral"}>{info.getValue()}P</Badge>
            ),
        }),
        columnHelper.accessor("label_verbatim", {
            header: "Directory Label (Verbatim)",
            cell: (info) => (
                <div>
                    <div className="font-medium text-[var(--text-primary)]">{info.getValue()}</div>
                    {info.row.original.note && (
                        <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                            {info.row.original.note}
                        </div>
                    )}
                </div>
            ),
        }),
        columnHelper.accessor("amperes", {
            header: "Breaker Rating",
            cell: (info) => {
                const amps = info.getValue();
                return (
                    <div className="font-mono">
                        {amps ? `${amps} A` : <span className="text-[var(--text-muted)]">Unknown</span>}
                        <div className="text-[10px] text-[var(--text-muted)]">Overcurrent rating</div>
                    </div>
                );
            },
        }),
        columnHelper.accessor("verification_status", {
            header: "Verification",
            cell: (info) => {
                const meta = verificationStatusMeta(info.getValue());
                return <Badge tone={meta.tone}>{meta.label}</Badge>;
            },
        }),
        columnHelper.display({
            id: "measured",
            header: "Measured Current",
            cell: () => <span className="text-[11px] text-[var(--text-muted)]">Not connected</span>,
        }),
        columnHelper.display({
            id: "actions",
            header: "",
            cell: (info) => (
                <Button size="sm" variant="ghost" onClick={() => onEdit(info.row.original)}>
                    <Edit3 className="h-3.5 w-3.5" />
                    Edit
                </Button>
            ),
        }),
    ];
}

interface PanelSlotRender {
    kind: "circuit" | "occupied_lower" | "unmapped_opening";
    position: number;
    circuit?: HouseCircuit;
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
                target.push({ kind: "unmapped_opening", position: pos });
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
    const [selectedPanelId, setSelectedPanelId] = useState<string>("elec-main");
    const [mobileView, setMobileView] = useState<"list" | "panel">("list");
    const [cautionOpen, setCautionOpen] = useState(false);
    const [searchFilter, setSearchFilter] = useState("");
    const [poleFilter, setPoleFilter] = useState<"all" | "1" | "2">("all");
    const [sorting, setSorting] = useState<SortingState>([]);
    const [editingCircuit, setEditingCircuit] = useState<HouseCircuit | null>(null);
    const [editLabel, setEditLabel] = useState("");
    const [editAmperes, setEditAmperes] = useState("");
    const [editStatus, setEditStatus] = useState("label_reported_untraced");
    const [editNote, setEditNote] = useState("");
    const [editLoadNotes, setEditLoadNotes] = useState("");

    const {
        data: liveCircuits,
        isLoading,
        isError: circuitsError,
    } = useQuery(sentinelQueries.houseCircuits(null));
    const { data: liveAssets } = useQuery(sentinelQueries.houseAssets("sys-electrical"));
    const { data: offlineCircuits = [] } = useQuery({
        queryKey: ["offline-vault-circuits"],
        queryFn: readOfflineCircuits,
        staleTime: Infinity,
    });
    const { data: offlineAssets = [] } = useQuery({
        queryKey: ["offline-vault-assets"],
        queryFn: readOfflineAssets,
        staleTime: Infinity,
    });

    useEffect(() => {
        if (liveCircuits && liveCircuits.length > 0) {
            void saveOfflineCircuits(liveCircuits);
        }
    }, [liveCircuits]);

    const usingOfflineVault = Boolean(circuitsError && offlineCircuits.length > 0);
    const circuits = liveCircuits && liveCircuits.length > 0 ? liveCircuits : offlineCircuits;
    const assets = liveAssets && liveAssets.length > 0 ? liveAssets : offlineAssets;

    const panels = useMemo(() => {
        const panelIds = Array.from(new Set(circuits.map((c) => c.panel_asset_id)));
        const electricalPanels = assets.filter(
            (a) => panelIds.includes(a.id) || a.id === "elec-main" || a.id === "elec-well-septic",
        );
        return electricalPanels.length > 0
            ? electricalPanels
            : panelIds.map((id) => ({
                  id,
                  name: id === "elec-main" ? "Main Panel" : id,
                  model: null,
                  candidate_model: null,
              }));
    }, [assets, circuits]);

    const activePanelId = panels.some((p) => p.id === selectedPanelId)
        ? selectedPanelId
        : (panels[0]?.id ?? "elec-main");

    const panelCircuits = useMemo(
        () => circuits.filter((c) => c.panel_asset_id === activePanelId),
        [circuits, activePanelId],
    );

    const filteredCircuits = useMemo(() => {
        const q = searchFilter.trim().toLowerCase();
        return panelCircuits.filter((c) => {
            if (poleFilter === "1" && c.pole_count !== 1) return false;
            if (poleFilter === "2" && c.pole_count !== 2) return false;
            if (!q) return true;
            return (
                c.label_verbatim.toLowerCase().includes(q) ||
                c.positions.join("/").includes(q) ||
                c.positions.join("-").includes(q) ||
                (c.note ?? "").toLowerCase().includes(q) ||
                (c.load_notes ?? "").toLowerCase().includes(q) ||
                String(c.amperes ?? "").includes(q)
            );
        });
    }, [panelCircuits, poleFilter, searchFilter]);

    const maxSlots = useMemo(() => {
        if (activePanelId === "elec-main") return 42;
        if (activePanelId === "elec-well-septic") return 12;
        const maxPos = panelCircuits.flatMap((c) => c.positions).reduce((m, v) => Math.max(m, v), 12);
        return maxPos % 2 === 0 ? maxPos : maxPos + 1;
    }, [activePanelId, panelCircuits]);

    const schedule = useMemo(() => buildPanelColumns(panelCircuits, maxSlots), [panelCircuits, maxSlots]);

    const openEdit = (c: HouseCircuit) => {
        setEditingCircuit(c);
        setEditLabel(c.label_verbatim);
        setEditAmperes(c.amperes !== null && c.amperes !== undefined ? String(c.amperes) : "");
        setEditStatus(c.verification_status);
        setEditNote(c.note ?? "");
        setEditLoadNotes(c.load_notes ?? "");
    };

    const updateMutation = useMutation({
        mutationFn: async () => {
            if (!editingCircuit) return;
            const parsedAmps = editAmperes.trim() ? Number.parseInt(editAmperes.trim(), 10) : null;
            return api.houseUpdateCircuit(editingCircuit.id, {
                label_verbatim: editLabel.trim() || null,
                amperes: Number.isNaN(parsedAmps ?? NaN) ? null : parsedAmps,
                verification_status: editStatus,
                note: editNote.trim() || null,
                load_notes: editLoadNotes.trim() || null,
            });
        },
        onSuccess: async () => {
            setEditingCircuit(null);
            await Promise.all([
                queryClient.invalidateQueries({ queryKey: ["house-circuits"] }),
                queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
                queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
            ]);
        },
    });

    const columns = useMemo(() => buildCircuitColumns(openEdit), []);

    const table = useReactTable({
        data: filteredCircuits,
        columns,
        state: { sorting },
        onSortingChange: setSorting,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
    });

    const renderSlot = (slot: PanelSlotRender) => {
        if (slot.kind === "unmapped_opening") {
            return (
                <div
                    key={`slot-${slot.position}`}
                    className="flex min-h-[50px] items-center justify-between gap-2 rounded-lg border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3 py-2 text-[13px] text-[var(--text-muted)] sm:min-h-[46px] sm:text-xs"
                >
                    <span className="font-mono text-[12px] sm:text-[11px]">{slot.position}</span>
                    <span className="truncate italic">Covered / unverified opening</span>
                </div>
            );
        }
        const c = slot.circuit;
        if (!c) return null;
        const isTwoPole = c.pole_count >= 2;
        const vMeta = verificationStatusMeta(c.verification_status);
        return (
            <button
                key={c.id}
                type="button"
                onClick={() => openEdit(c)}
                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg border px-3 py-2.5 text-left transition-colors active:scale-[0.99] hover:border-[var(--accent)] ${
                    isTwoPole
                        ? "min-h-[96px] border-[var(--accent)]/45 bg-[var(--accent-soft)]/35"
                        : "min-h-[52px] border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                }`}
            >
                <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[14px] font-semibold text-[var(--text-primary)] sm:text-xs">
                            {c.positions.join("–")}
                        </span>
                        <Badge tone={isTwoPole ? "accent" : "neutral"}>{c.pole_count}P</Badge>
                        {c.amperes ? (
                            <span className="font-mono text-[13px] font-semibold text-[var(--text-secondary)] sm:text-[11px]">
                                {c.amperes}A
                            </span>
                        ) : null}
                    </div>
                    <div className="mt-1 truncate text-[14.5px] font-medium text-[var(--text-primary)] sm:text-xs">
                        {c.label_verbatim}
                    </div>
                </div>
                <Badge tone={vMeta.tone} className="shrink-0">
                    {c.verification_status === "verified" ? "Verified" : "Untraced"}
                </Badge>
            </button>
        );
    };

    return (
        <div className="space-y-4 sm:space-y-5">
            <div className="hidden sm:block">
                <PageHeader
                    title="Electrical Panel & Circuit Directory"
                    description="Breaker schedules preserving verbatim panel labels, two-pole geometry, overcurrent ratings, and directory verification status."
                />
            </div>

            <HouseSubNav />

            {usingOfflineVault && (
                <div className="flex items-center gap-2 rounded-xl border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] px-3.5 py-2.5 text-[13px] font-medium text-[var(--status-info)]">
                    <WifiOff className="h-4 w-4 shrink-0" />
                    <span>
                        Viewing cached Offline Breaker Vault ({offlineCircuits.length} circuits) — ready even
                        when power or Wi-Fi is out.
                    </span>
                </div>
            )}

            {/* Panel Selector — Clean Segmented Bar on mobile */}
            <div className="flex flex-col gap-2.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="grid grid-cols-2 gap-2 sm:flex sm:flex-wrap">
                    {panels.map((p) => {
                        const count = circuits.filter((c) => c.panel_asset_id === p.id).length;
                        const shortTitle =
                            p.id === "elec-main"
                                ? "Main Panel"
                                : p.id === "elec-well-septic"
                                  ? "Well & Septic"
                                  : p.name;
                        const active = activePanelId === p.id;
                        return (
                            <button
                                key={p.id}
                                type="button"
                                onClick={() => setSelectedPanelId(p.id)}
                                className={`flex min-h-[46px] cursor-pointer items-center justify-center gap-2 rounded-xl border px-3 text-[14px] font-semibold transition-all active:scale-[0.98] sm:min-h-0 sm:h-9 sm:rounded-[var(--radius-sm)] sm:px-3.5 sm:text-xs ${
                                    active
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                }`}
                            >
                                <Zap className="h-4 w-4 shrink-0 sm:h-3.5 sm:w-3.5" />
                                <span className="truncate">{shortTitle}</span>
                                <span className="font-mono text-[12px] opacity-85">({count})</span>
                            </button>
                        );
                    })}
                </div>
                <Link
                    to="/house/assets/$assetId"
                    params={{ assetId: activePanelId }}
                    className="text-[13.5px] font-medium text-[var(--accent)] hover:underline sm:text-xs"
                >
                    Open full panel record →
                </Link>
            </div>

            {/* Compact Collapsible Caution Banner on mobile (always open on desktop) */}
            <div className="rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] text-[var(--status-warn)] sm:rounded-[var(--radius-md)]">
                <button
                    type="button"
                    onClick={() => setCautionOpen((o) => !o)}
                    className="flex min-h-[48px] w-full cursor-pointer items-center justify-between gap-2.5 px-3.5 py-2.5 text-left sm:hidden"
                >
                    <span className="flex items-center gap-2 text-[13.5px] font-semibold">
                        <AlertTriangle className="h-4 w-4 shrink-0" />
                        <span>HOMC42UC / HOMC12UC & untraced label notice</span>
                    </span>
                    <ChevronDown
                        className={`h-4 w-4 shrink-0 transition-transform ${cautionOpen ? "rotate-180" : ""}`}
                    />
                </button>
                <div
                    className={`px-3.5 pb-3.5 text-[13.5px] leading-relaxed sm:flex sm:items-start sm:gap-2.5 sm:p-3.5 sm:text-xs ${
                        cautionOpen ? "block" : "hidden sm:flex"
                    }`}
                >
                    <AlertTriangle className="mt-0.5 hidden h-4 w-4 shrink-0 sm:block" />
                    <div className="space-y-1">
                        <div className="hidden font-semibold sm:block">
                            Panel interior ratings, spare bus usability, and circuit tracing remain unverified
                        </div>
                        <p className="opacity-95">
                            <code className="font-mono">HOMC42UC</code> and{" "}
                            <code className="font-mono">HOMC12UC</code> are cover numbers — actual interior
                            models, bus ratings, and main amperage are unconfirmed. Breaker ratings (A) are
                            overcurrent ratings only, not measured current or nameplate demand (two 4.5 kW
                            Rheem water heaters = 9.0 kW / 37.5 A combined nameplate demand; left/right
                            mapping unknown).
                        </p>
                    </div>
                </div>
            </div>

            {/* Mobile View Switcher: Scannable Directory Cards vs Physical Panel Layout */}
            <div className="grid grid-cols-2 gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1 md:hidden">
                <button
                    type="button"
                    onClick={() => setMobileView("list")}
                    className={`flex min-h-[42px] cursor-pointer items-center justify-center gap-2 rounded-lg text-[14px] font-semibold transition-colors ${
                        mobileView === "list"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)]"
                    }`}
                >
                    <List className="h-4 w-4" />
                    Directory List
                </button>
                <button
                    type="button"
                    onClick={() => setMobileView("panel")}
                    className={`flex min-h-[42px] cursor-pointer items-center justify-center gap-2 rounded-lg text-[14px] font-semibold transition-colors ${
                        mobileView === "panel"
                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "text-[var(--text-secondary)]"
                    }`}
                >
                    <LayoutGrid className="h-4 w-4" />
                    Panel Layout
                </button>
            </div>

            {/* Search & Pole Filter (shown when in mobile list or always on desktop) */}
            <div className={mobileView === "panel" ? "hidden md:block" : "block"}>
                <div className="mb-3 flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="relative flex-1">
                        <Search className="pointer-events-none absolute top-1/2 left-3.5 h-4.5 w-4.5 -translate-y-1/2 text-[var(--text-muted)] sm:h-4 sm:w-4" />
                        <input
                            type="search"
                            value={searchFilter}
                            onChange={(e) => setSearchFilter(e.target.value)}
                            placeholder="Filter breaker labels, positions, amps…"
                            className="h-12 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-4 pl-10 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:rounded-[var(--radius-sm)] sm:text-xs"
                        />
                    </div>
                    <div className="grid grid-cols-3 gap-1.5 sm:flex">
                        {(["all", "1", "2"] as const).map((p) => (
                            <Button
                                key={p}
                                size="sm"
                                variant={poleFilter === p ? "primary" : "secondary"}
                                className="w-full sm:w-auto"
                                onClick={() => setPoleFilter(p)}
                            >
                                {p === "all" ? "All" : `${p}-Pole`}
                            </Button>
                        ))}
                    </div>
                </div>

                {/* MOBILE: Generous scannable Circuit Cards — ZERO horizontal scroll! */}
                <div className="space-y-2.5 md:hidden">
                    {isLoading ? (
                        <p className="py-6 text-center text-[14.5px] text-[var(--text-muted)]">
                            Loading circuits…
                        </p>
                    ) : filteredCircuits.length === 0 ? (
                        <p className="py-6 text-center text-[14.5px] text-[var(--text-muted)]">
                            No matching circuits.
                        </p>
                    ) : (
                        filteredCircuits.map((c) => {
                            const isTwoPole = c.pole_count >= 2;
                            const vMeta = verificationStatusMeta(c.verification_status);
                            return (
                                <button
                                    key={c.id}
                                    type="button"
                                    onClick={() => openEdit(c)}
                                    className={`flex w-full cursor-pointer items-center gap-3 rounded-xl border p-3.5 text-left transition-all active:scale-[0.985] ${
                                        isTwoPole
                                            ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/25"
                                            : "sentinel-surface-card border-[var(--border-subtle)]"
                                    }`}
                                >
                                    <div
                                        className={`flex min-w-[64px] shrink-0 flex-col items-center justify-center rounded-lg px-2 py-2 font-mono ${
                                            isTwoPole
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <span className="text-[15px] font-bold leading-tight">
                                            {c.positions.join("–")}
                                        </span>
                                        <span className="mt-0.5 text-[11.5px] font-semibold opacity-90">
                                            {c.pole_count}P {c.amperes ? `• ${c.amperes}A` : ""}
                                        </span>
                                    </div>
                                    <div className="min-w-0 flex-1">
                                        <div className="text-[15.5px] font-semibold leading-snug text-[var(--text-primary)]">
                                            {c.label_verbatim}
                                        </div>
                                        {c.note && (
                                            <div className="mt-0.5 line-clamp-2 text-[13px] text-[var(--text-secondary)]">
                                                {c.note}
                                            </div>
                                        )}
                                        <div className="mt-2 flex flex-wrap items-center gap-1.5">
                                            <Badge tone={vMeta.tone}>
                                                {c.verification_status === "verified"
                                                    ? "Verified"
                                                    : "Untraced label"}
                                            </Badge>
                                            <span className="text-[12px] text-[var(--text-muted)]">
                                                Measured: Not connected
                                            </span>
                                        </div>
                                    </div>
                                    <ChevronRight className="h-5 w-5 shrink-0 text-[var(--text-muted)]" />
                                </button>
                            );
                        })
                    )}
                </div>

                {/* DESKTOP: Full Searchable/Sortable TanStack Table */}
                <div className="hidden md:block">
                    <Section
                        title={`Circuit Directory Table (${filteredCircuits.length} of ${panelCircuits.length})`}
                        subtitle="Overcurrent breaker ratings are distinct from measured current and appliance nameplate demand."
                    >
                        <div className="overflow-x-auto">
                            <table className="w-full border-collapse text-left text-xs">
                                <thead>
                                    {table.getHeaderGroups().map((hg) => (
                                        <tr
                                            key={hg.id}
                                            className="border-b border-[var(--border-subtle)] text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
                                        >
                                            {hg.headers.map((header) => (
                                                <th key={header.id} className="px-3 py-2.5">
                                                    {header.isPlaceholder
                                                        ? null
                                                        : flexRender(
                                                              header.column.columnDef.header,
                                                              header.getContext(),
                                                          )}
                                                </th>
                                            ))}
                                        </tr>
                                    ))}
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)]">
                                    {table.getRowModel().rows.map((row) => (
                                        <tr key={row.id} className="hover:bg-[var(--bg-hover)]/50">
                                            {row.getVisibleCells().map((cell) => (
                                                <td key={cell.id} className="px-3 py-2.5 align-middle">
                                                    {flexRender(
                                                        cell.column.columnDef.cell,
                                                        cell.getContext(),
                                                    )}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    </Section>
                </div>
            </div>

            {/* Physical Two-Column Panel Schedule (toggled on mobile, always shown below on desktop) */}
            <div className={mobileView === "list" ? "hidden md:block" : "block"}>
                <Section
                    title={`Physical Panel Layout (${maxSlots} Cover Openings)`}
                    subtitle="Two-pole breakers span two positions as one circuit. Covered openings remain marked unverified."
                >
                    {isLoading ? (
                        <p className="text-[14px] text-[var(--text-muted)] sm:text-xs">
                            Loading panel schedule…
                        </p>
                    ) : (
                        <div className="grid gap-4 md:grid-cols-2">
                            <div className="space-y-2">
                                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Left Bus (Odd Positions)
                                </div>
                                {schedule.left.map(renderSlot)}
                            </div>
                            <div className="space-y-2">
                                <div className="text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Right Bus (Even Positions)
                                </div>
                                {schedule.right.map(renderSlot)}
                            </div>
                        </div>
                    )}
                </Section>
            </div>

            <ModalDialog
                open={Boolean(editingCircuit)}
                onOpenChange={(open) => {
                    if (!open) setEditingCircuit(null);
                }}
                title={
                    editingCircuit
                        ? `Circuit Pos ${editingCircuit.positions.join("–")} (${editingCircuit.pole_count}P)`
                        : "Edit Circuit"
                }
                description="Edits are preserved across future imports. Only mark Verified once physically traced."
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setEditingCircuit(null)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={updateMutation.isPending}
                            onClick={() => updateMutation.mutate()}
                        >
                            Save Circuit
                        </Button>
                    </>
                }
            >
                <div className="space-y-3 text-[14px] sm:text-xs">
                    <label className="block space-y-1">
                        <span className="font-medium text-[var(--text-primary)]">Directory Label</span>
                        <input
                            type="text"
                            value={editLabel}
                            onChange={(e) => setEditLabel(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:py-2 sm:text-xs"
                        />
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                            <span className="font-medium text-[var(--text-primary)]">
                                Breaker Rating (Amps)
                            </span>
                            <input
                                type="number"
                                value={editAmperes}
                                onChange={(e) => setEditAmperes(e.target.value)}
                                placeholder="e.g. 20 or 30"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:py-2 sm:text-xs"
                            />
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium text-[var(--text-primary)]">
                                Verification Status
                            </span>
                            <select
                                value={editStatus}
                                onChange={(e) => setEditStatus(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:py-2 sm:text-xs"
                            >
                                <option value="label_reported_untraced">Label Reported (Untraced)</option>
                                <option value="tentative">Tentative</option>
                                <option value="likely_unverified">Likely (Unverified)</option>
                                <option value="verified">Physically Verified / Traced</option>
                            </select>
                        </label>
                    </div>
                    <label className="block space-y-1">
                        <span className="font-medium text-[var(--text-primary)]">Tracing Notes</span>
                        <textarea
                            rows={2}
                            value={editNote}
                            onChange={(e) => setEditNote(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:p-2.5 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium text-[var(--text-primary)]">
                            Connected Load / Nameplate Notes
                        </span>
                        <textarea
                            rows={2}
                            value={editLoadNotes}
                            onChange={(e) => setEditLoadNotes(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:p-2.5 sm:text-xs"
                        />
                    </label>
                </div>
            </ModalDialog>
        </div>
    );
}
