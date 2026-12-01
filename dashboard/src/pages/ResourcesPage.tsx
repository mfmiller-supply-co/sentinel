import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getSortedRowModel,
    useReactTable,
    type SortingState,
} from "@tanstack/react-table";
import { Link } from "@tanstack/react-router";
import { ChevronRight, Search } from "lucide-react";
import { api, type Resource } from "../api/client";
import {
    Badge,
    EmptyState,
    PageHeader,
    Section,
    StatusDot,
    formatAppleHomeMode,
    healthTone,
} from "../components/ui";

const columnHelper = createColumnHelper<Resource>();

function formatKindLabel(kind: string): string {
    return kind.replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());
}

const RESOURCE_COLUMNS = [
    columnHelper.accessor("name", {
        header: "Device",
        cell: (info) => {
            const r = info.row.original;
            return (
                <Link
                    to="/resources/$resourceId"
                    params={{ resourceId: r.id }}
                    className="flex items-center gap-2.5 font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                >
                    <StatusDot
                        tone={r.health === "healthy" ? "ok" : r.health === "degraded" ? "warn" : "err"}
                    />
                    <div>
                        <div>{r.name}</div>
                        <div className="text-[11px] font-normal text-[var(--text-muted)]">
                            {[r.manufacturer, r.model].filter(Boolean).join(" ") || "Local device"}
                        </div>
                    </div>
                </Link>
            );
        },
    }),
    columnHelper.accessor("kind", {
        header: "Type",
        cell: (info) => <Badge>{formatKindLabel(info.getValue())}</Badge>,
    }),
    columnHelper.accessor("health", {
        header: "Status",
        cell: (info) => <Badge tone={healthTone(info.getValue())}>{info.getValue()}</Badge>,
    }),
    columnHelper.accessor("apple_home_mode", {
        header: "Apple Home",
        cell: (info) => {
            const ah = formatAppleHomeMode(info.getValue());
            return <Badge tone={ah.tone}>{ah.label}</Badge>;
        },
    }),
];

export function ResourcesPage() {
    const { data: resources = [], isLoading } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });
    const [search, setSearch] = useState("");
    const [kindFilter, setKindFilter] = useState("all");
    const [sorting, setSorting] = useState<SortingState>([{ id: "name", desc: false }]);

    const kinds = useMemo(
        () => ["all", ...Array.from(new Set(resources.map((r) => r.kind))).sort()],
        [resources],
    );

    const filtered = useMemo(() => {
        const q = search.trim().toLowerCase();
        return resources.filter((r) => {
            if (kindFilter !== "all" && r.kind !== kindFilter) return false;
            if (!q) return true;
            return (
                r.name.toLowerCase().includes(q) ||
                (r.model ?? "").toLowerCase().includes(q) ||
                (r.manufacturer ?? "").toLowerCase().includes(q) ||
                r.kind.toLowerCase().includes(q)
            );
        });
    }, [resources, search, kindFilter]);

    const table = useReactTable({
        data: filtered,
        columns: RESOURCE_COLUMNS,
        state: { sorting },
        onSortingChange: setSorting,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
    });

    return (
        <div className="mx-auto max-w-5xl space-y-4 pb-8">
            <PageHeader
                title="All Devices"
                description={`${resources.length} discovered cameras, lights, thermostats, switches, and hubs across your integrations.`}
            />

            <Section>
                <div className="space-y-3">
                    <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            type="search"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Search by device name, brand, or model…"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-3 pl-9 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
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
                                        className={`shrink-0 cursor-pointer rounded-full border px-3 py-1 text-xs font-medium transition ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {k === "all" ? `All (${resources.length})` : formatKindLabel(k)}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {isLoading ? (
                        <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                            Loading devices…
                        </div>
                    ) : filtered.length === 0 ? (
                        <EmptyState
                            title="No matching devices"
                            description="Try a different search term or filter."
                        />
                    ) : (
                        <>
                            {/* Mobile stacked device list */}
                            <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] md:hidden">
                                {filtered.map((r) => {
                                    const ah = formatAppleHomeMode(r.apple_home_mode);
                                    return (
                                        <Link
                                            key={r.id}
                                            to="/resources/$resourceId"
                                            params={{ resourceId: r.id }}
                                            className="flex items-center justify-between gap-3 px-3.5 py-3 active:bg-[var(--bg-hover)]"
                                        >
                                            <div className="min-w-0 flex-1">
                                                <div className="flex items-center gap-2">
                                                    <StatusDot
                                                        tone={
                                                            r.health === "healthy"
                                                                ? "ok"
                                                                : r.health === "degraded"
                                                                  ? "warn"
                                                                  : "err"
                                                        }
                                                    />
                                                    <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                        {r.name}
                                                    </span>
                                                </div>
                                                <div className="mt-1 flex flex-wrap items-center gap-1.5 pl-4">
                                                    <Badge>{formatKindLabel(r.kind)}</Badge>
                                                    <Badge tone={ah.tone}>{ah.label}</Badge>
                                                </div>
                                            </div>
                                            <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                                        </Link>
                                    );
                                })}
                            </div>

                            {/* Desktop sortable table */}
                            <div className="hidden overflow-x-auto md:block">
                                <table className="w-full border-collapse text-left">
                                    <thead>
                                        {table.getHeaderGroups().map((hg) => (
                                            <tr
                                                key={hg.id}
                                                className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]"
                                            >
                                                {hg.headers.map((header) => (
                                                    <th
                                                        key={header.id}
                                                        onClick={header.column.getToggleSortingHandler()}
                                                        className="cursor-pointer py-2 pr-3 font-medium select-none hover:text-[var(--text-primary)]"
                                                    >
                                                        {flexRender(
                                                            header.column.columnDef.header,
                                                            header.getContext(),
                                                        )}
                                                    </th>
                                                ))}
                                            </tr>
                                        ))}
                                    </thead>
                                    <tbody className="divide-y divide-[var(--border-subtle)] text-[13px]">
                                        {table.getRowModel().rows.map((row) => (
                                            <tr
                                                key={row.id}
                                                className="transition-colors hover:bg-[var(--bg-hover)]/45"
                                            >
                                                {row.getVisibleCells().map((cell) => (
                                                    <td key={cell.id} className="py-2.5 pr-3 align-middle">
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
                        </>
                    )}
                </div>
            </Section>
        </div>
    );
}
