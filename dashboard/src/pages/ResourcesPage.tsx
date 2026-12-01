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
import { Search } from "lucide-react";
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

const RESOURCE_COLUMNS = [
    columnHelper.accessor("name", {
        header: "Resource",
        cell: (info) => {
            const r = info.row.original;
            return (
                <Link
                    to="/resources/$resourceId"
                    params={{ resourceId: r.id }}
                    className="flex items-center gap-2 font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                >
                    <StatusDot
                        tone={r.health === "healthy" ? "ok" : r.health === "degraded" ? "warn" : "err"}
                    />
                    <div>
                        <div>{r.name}</div>
                        <div className="text-[11px] font-normal text-[var(--text-muted)]">
                            {r.manufacturer ?? "Local"} {r.model ?? ""}
                        </div>
                    </div>
                </Link>
            );
        },
    }),
    columnHelper.accessor("kind", {
        header: "Kind",
        cell: (info) => <Badge>{info.getValue()}</Badge>,
    }),
    columnHelper.accessor("trust_state", {
        header: "Trust",
        cell: (info) => <Badge tone={healthTone(info.getValue())}>{info.getValue()}</Badge>,
    }),
    columnHelper.accessor("apple_home_mode", {
        header: "Apple Home",
        cell: (info) => {
            const ah = formatAppleHomeMode(info.getValue());
            return <Badge tone={ah.tone}>{ah.label}</Badge>;
        },
    }),
    columnHelper.display({
        id: "capabilities",
        header: "Capabilities",
        cell: (info) => (
            <div className="flex flex-wrap gap-1">
                {info.row.original.capabilities.slice(0, 4).map((c) => (
                    <span
                        key={c.kind}
                        className="rounded bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] text-[var(--text-secondary)]"
                    >
                        {c.kind}
                    </span>
                ))}
                {info.row.original.capabilities.length > 4 && (
                    <span className="text-[11px] text-[var(--text-muted)]">
                        +{info.row.original.capabilities.length - 4}
                    </span>
                )}
            </div>
        ),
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
                r.kind.toLowerCase().includes(q) ||
                r.capabilities.some((c) => c.kind.toLowerCase().includes(q))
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
        <div className="mx-auto max-w-6xl space-y-4">
            <PageHeader
                title="Resources"
                description="Unified household inventory across cameras, sensors, lighting, compute hosts, storage volumes, and services."
            />

            <Section>
                <div className="mb-3 flex flex-wrap items-center gap-2.5">
                    <div className="relative flex-1 min-w-[220px]">
                        <Search className="pointer-events-none absolute top-1/2 left-2.5 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Filter by name, model, kind, or capability..."
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-3 pl-8 text-[13px]"
                        />
                    </div>
                    <select
                        aria-label="Filter by resource kind"
                        value={kindFilter}
                        onChange={(e) => setKindFilter(e.target.value)}
                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-[13px]"
                    >
                        {kinds.map((k) => (
                            <option key={k} value={k}>
                                {k === "all" ? "All kinds" : k}
                            </option>
                        ))}
                    </select>
                </div>

                {isLoading ? (
                    <div className="py-8 text-center text-xs text-[var(--text-muted)]">
                        Loading inventory...
                    </div>
                ) : filtered.length === 0 ? (
                    <EmptyState
                        title="No matching resources"
                        description="Adjust search filters or sync integrations."
                    />
                ) : (
                    <div className="overflow-x-auto">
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
                                                className="cursor-pointer px-3 py-2 font-medium select-none"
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
                            <tbody className="divide-y divide-[var(--border-subtle)]">
                                {table.getRowModel().rows.map((row) => (
                                    <tr key={row.id} className="hover:bg-[var(--bg-subtle)]/50">
                                        {row.getVisibleCells().map((cell) => (
                                            <td key={cell.id} className="px-3 py-2.5 align-middle">
                                                {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>
                )}
            </Section>
        </div>
    );
}
