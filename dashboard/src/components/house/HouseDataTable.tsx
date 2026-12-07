import { useState, type MouseEvent, type ReactNode } from "react";
import {
    flexRender,
    getCoreRowModel,
    getFilteredRowModel,
    getSortedRowModel,
    useReactTable,
    type ColumnDef,
    type SortingState,
} from "@tanstack/react-table";
import { ArrowDown, ArrowUp, ArrowUpDown, Search } from "lucide-react";

export interface HouseDataTableProps<T> {
    data: T[];
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    columns: ColumnDef<T, any>[];
    initialSorting?: SortingState;
    searchPlaceholder?: string;
    globalFilter?: string;
    onGlobalFilterChange?: (value: string) => void;
    onRowClick?: (row: T) => void;
    getRowId?: (row: T, index: number) => string;
    renderMobileCard: (row: T) => ReactNode;
    emptyState?: ReactNode;
    toolbarLeft?: ReactNode;
    toolbarRight?: ReactNode;
    compact?: boolean;
    /** Highlight a specific row (e.g. currently open PDF manual) */
    isRowHighlighted?: (row: T) => boolean;
}

function isInteractiveTarget(target: EventTarget | null): boolean {
    if (!(target instanceof Element)) return false;
    return Boolean(target.closest("a, button, input, select, textarea, [role='button']"));
}

export function HouseDataTable<T>({
    data,
    columns,
    initialSorting = [],
    searchPlaceholder,
    globalFilter: controlledFilter,
    onGlobalFilterChange,
    onRowClick,
    getRowId,
    renderMobileCard,
    emptyState,
    toolbarLeft,
    toolbarRight,
    compact = false,
    isRowHighlighted,
}: HouseDataTableProps<T>) {
    const [sorting, setSorting] = useState<SortingState>(initialSorting);
    const [internalFilter, setInternalFilter] = useState("");

    const activeFilter = controlledFilter !== undefined ? controlledFilter : internalFilter;
    const setFilter = (next: string) => {
        if (onGlobalFilterChange) {
            onGlobalFilterChange(next);
        } else {
            setInternalFilter(next);
        }
    };

    const table = useReactTable({
        data,
        columns,
        state: {
            sorting,
            globalFilter: activeFilter,
        },
        onSortingChange: setSorting,
        onGlobalFilterChange: setFilter,
        getRowId,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
        getFilteredRowModel: getFilteredRowModel(),
    });

    const rows = table.getRowModel().rows;
    const showToolbar = Boolean(searchPlaceholder || toolbarLeft || toolbarRight);

    const handleRowClick = (e: MouseEvent<HTMLTableRowElement>, rowData: T) => {
        if (!onRowClick || isInteractiveTarget(e.target)) return;
        onRowClick(rowData);
    };

    const cellPad = compact ? "px-3 py-2" : "px-4 py-3";
    const headPad = compact ? "px-3 py-2" : "px-4 py-2.5";

    return (
        <div className="min-w-0 space-y-3">
            {showToolbar && (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2">
                        {searchPlaceholder && (
                            <div className="relative w-full sm:max-w-xs">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    type="search"
                                    value={activeFilter}
                                    onChange={(e) => setFilter(e.target.value)}
                                    placeholder={searchPlaceholder}
                                    aria-label={searchPlaceholder}
                                    className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] pr-3 pl-8.5 text-[15px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                                />
                            </div>
                        )}
                        {toolbarLeft}
                    </div>
                    {toolbarRight && <div className="flex shrink-0 items-center gap-2">{toolbarRight}</div>}
                </div>
            )}

            {rows.length === 0 ? (
                (emptyState ?? (
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]/70 px-4 py-8 text-center text-xs text-[var(--text-muted)]">
                        {activeFilter ? `No matches for "${activeFilter}".` : "Nothing here yet."}
                    </div>
                ))
            ) : (
                <>
                    {/* Mobile stacked cards (< md) — zero horizontal scrolling */}
                    <div className="space-y-2.5 md:hidden">
                        {rows.map((row) => (
                            <div key={row.id}>{renderMobileCard(row.original)}</div>
                        ))}
                    </div>

                    {/* Desktop sortable TanStack Table (md+) */}
                    <div className="sentinel-surface-card hidden overflow-hidden rounded-2xl md:block">
                        <div className="overflow-x-auto">
                            <table className="w-full border-collapse text-left text-xs">
                                <thead>
                                    {table.getHeaderGroups().map((hg) => (
                                        <tr
                                            key={hg.id}
                                            className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
                                        >
                                            {hg.headers.map((header) => {
                                                const canSort = header.column.getCanSort();
                                                const sorted = header.column.getIsSorted();
                                                const alignRight =
                                                    (
                                                        header.column.columnDef.meta as
                                                            | { align?: "left" | "right" }
                                                            | undefined
                                                    )?.align === "right";
                                                return (
                                                    <th
                                                        key={header.id}
                                                        className={`${headPad} whitespace-nowrap font-semibold ${
                                                            alignRight ? "text-right" : "text-left"
                                                        }`}
                                                    >
                                                        {header.isPlaceholder ? null : canSort ? (
                                                            <button
                                                                type="button"
                                                                onClick={header.column.getToggleSortingHandler()}
                                                                className={`inline-flex cursor-pointer items-center gap-1 transition-colors hover:text-[var(--text-primary)] ${
                                                                    alignRight ? "ml-auto" : ""
                                                                } ${
                                                                    sorted ? "text-[var(--text-primary)]" : ""
                                                                }`}
                                                            >
                                                                {flexRender(
                                                                    header.column.columnDef.header,
                                                                    header.getContext(),
                                                                )}
                                                                {sorted === "asc" ? (
                                                                    <ArrowUp className="h-3 w-3 text-[var(--accent)]" />
                                                                ) : sorted === "desc" ? (
                                                                    <ArrowDown className="h-3 w-3 text-[var(--accent)]" />
                                                                ) : (
                                                                    <ArrowUpDown className="h-3 w-3 opacity-45" />
                                                                )}
                                                            </button>
                                                        ) : (
                                                            flexRender(
                                                                header.column.columnDef.header,
                                                                header.getContext(),
                                                            )
                                                        )}
                                                    </th>
                                                );
                                            })}
                                        </tr>
                                    ))}
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)]/60">
                                    {rows.map((row) => {
                                        const highlighted = isRowHighlighted?.(row.original) ?? false;
                                        return (
                                            <tr
                                                key={row.id}
                                                onClick={(e) => handleRowClick(e, row.original)}
                                                className={`transition-colors ${
                                                    onRowClick ? "cursor-pointer" : ""
                                                } ${
                                                    highlighted
                                                        ? "bg-[var(--accent-soft)]/35 hover:bg-[var(--accent-soft)]/45"
                                                        : "hover:bg-[var(--bg-hover)]/65"
                                                }`}
                                            >
                                                {row.getVisibleCells().map((cell) => {
                                                    const alignRight =
                                                        (
                                                            cell.column.columnDef.meta as
                                                                | { align?: "left" | "right" }
                                                                | undefined
                                                        )?.align === "right";
                                                    return (
                                                        <td
                                                            key={cell.id}
                                                            className={`${cellPad} align-middle ${
                                                                alignRight ? "text-right" : "text-left"
                                                            }`}
                                                        >
                                                            {flexRender(
                                                                cell.column.columnDef.cell,
                                                                cell.getContext(),
                                                            )}
                                                        </td>
                                                    );
                                                })}
                                            </tr>
                                        );
                                    })}
                                </tbody>
                            </table>
                        </div>
                    </div>
                </>
            )}
        </div>
    );
}
