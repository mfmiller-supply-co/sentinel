import { useEffect, useMemo, useRef, useState } from "react";
import { Calendar, Check, ChevronDown, Flower2, Leaf, Search, Snowflake, Sun, Trees, X } from "lucide-react";
import { Badge, IosSwitch } from "../ui";
import { SEASONAL_PRESET_META, isSeasonalRuleActive, type TwinSeasonalRule } from "./twinDevices";
import type { TwinCatalogPrefab } from "./twinTypes";

export interface SearchablePickerOption {
    value: string;
    label: string;
    subtitle?: string;
    group?: string;
    badge?: string;
    dotColor?: string;
    keywords?: string;
}

/**
 * Tactile searchable dropdown combobox for long lists (live smart devices, House Registry items, 3D model library).
 * Replaces ugly native HTML `<select>` menus with live search, category/group badges, clear button, and keyboard close.
 */
export function SearchablePicker({
    ariaLabel,
    value,
    options,
    placeholder = "Choose…",
    emptyOptionLabel,
    searchPlaceholder = "Search…",
    filterChips,
    onChange,
}: {
    ariaLabel: string;
    value: string;
    options: ReadonlyArray<SearchablePickerOption>;
    placeholder?: string;
    emptyOptionLabel?: string;
    searchPlaceholder?: string;
    filterChips?: ReadonlyArray<{ id: string; label: string }>;
    onChange: (nextValue: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [query, setQuery] = useState("");
    const [activeGroup, setActiveGroup] = useState("all");
    const rootRef = useRef<HTMLDivElement | null>(null);
    const inputRef = useRef<HTMLInputElement | null>(null);

    const selected = useMemo(() => options.find((o) => o.value === value) ?? null, [options, value]);

    const filtered = useMemo(() => {
        const q = query.trim().toLowerCase();
        return options.filter((o) => {
            if (activeGroup !== "all" && o.group !== activeGroup) return false;
            if (!q) return true;
            const hay = `${o.label} ${o.subtitle ?? ""} ${o.badge ?? ""} ${o.keywords ?? ""}`.toLowerCase();
            return hay.includes(q);
        });
    }, [options, query, activeGroup]);

    useEffect(() => {
        if (!open) return;
        const onDocClick = (e: MouseEvent) => {
            if (rootRef.current && !rootRef.current.contains(e.target as Node)) {
                setOpen(false);
            }
        };
        const onKey = (e: KeyboardEvent) => {
            if (e.key === "Escape") setOpen(false);
        };
        document.addEventListener("mousedown", onDocClick);
        document.addEventListener("keydown", onKey);
        const timer = window.setTimeout(() => inputRef.current?.focus(), 20);
        return () => {
            document.removeEventListener("mousedown", onDocClick);
            document.removeEventListener("keydown", onKey);
            window.clearTimeout(timer);
        };
    }, [open]);

    return (
        <div ref={rootRef} className="relative">
            <div className="flex items-center gap-1">
                <button
                    type="button"
                    aria-label={ariaLabel}
                    aria-expanded={open}
                    onClick={() => {
                        setOpen((v) => !v);
                        setQuery("");
                    }}
                    className={`flex h-9 min-w-0 flex-1 cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 text-left text-xs transition ${
                        open
                            ? "border-[var(--accent)] bg-[var(--bg-canvas)] ring-2 ring-[var(--accent)]/20"
                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/85 hover:border-[var(--border-strong)]"
                    }`}
                >
                    <span className="flex min-w-0 items-center gap-2">
                        {selected?.dotColor && (
                            <span
                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                style={{ backgroundColor: selected.dotColor }}
                            />
                        )}
                        <span
                            className={`truncate font-medium ${
                                selected ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                            }`}
                        >
                            {selected ? selected.label : placeholder}
                        </span>
                        {selected?.badge && (
                            <span className="shrink-0 rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                {selected.badge}
                            </span>
                        )}
                    </span>
                    <ChevronDown
                        className={`h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                            open ? "rotate-180" : ""
                        }`}
                    />
                </button>
                {value && emptyOptionLabel && (
                    <button
                        type="button"
                        onClick={() => onChange("")}
                        title={`Clear (${emptyOptionLabel})`}
                        aria-label={`Clear ${ariaLabel}`}
                        className="flex h-9 w-8 shrink-0 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-muted)] transition hover:border-[var(--status-err)]/40 hover:text-[var(--status-err)]"
                    >
                        <X className="h-3.5 w-3.5" />
                    </button>
                )}
            </div>

            {open && (
                <div className="mt-1.5 overflow-hidden rounded-xl border border-[var(--border-strong)]/90 bg-[var(--bg-surface)] shadow-xl">
                    {/* Search bar */}
                    <div className="flex items-center gap-2 border-b border-[var(--border-subtle)]/80 px-2.5 py-2">
                        <Search className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                        <input
                            ref={inputRef}
                            type="text"
                            value={query}
                            onChange={(e) => setQuery(e.target.value)}
                            placeholder={searchPlaceholder}
                            className="min-w-0 flex-1 bg-transparent text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                        />
                        {query && (
                            <button
                                type="button"
                                onClick={() => setQuery("")}
                                className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                <X className="h-3 w-3" />
                            </button>
                        )}
                    </div>

                    {/* Optional category filter chips */}
                    {filterChips && filterChips.length > 0 && (
                        <div className="flex flex-wrap gap-1 border-b border-[var(--border-subtle)]/60 px-2.5 py-1.5">
                            <button
                                type="button"
                                onClick={() => setActiveGroup("all")}
                                className={`cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                    activeGroup === "all"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                All ({options.length})
                            </button>
                            {filterChips.map((chip) => {
                                const active = activeGroup === chip.id;
                                return (
                                    <button
                                        key={chip.id}
                                        type="button"
                                        onClick={() => setActiveGroup(chip.id)}
                                        className={`cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-semibold transition ${
                                            active
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {chip.label}
                                    </button>
                                );
                            })}
                        </div>
                    )}

                    {/* Scrollable options list */}
                    <div className="max-h-52 overflow-y-auto overscroll-contain p-1">
                        {emptyOptionLabel && !query.trim() && activeGroup === "all" && (
                            <button
                                type="button"
                                onClick={() => {
                                    onChange("");
                                    setOpen(false);
                                }}
                                className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-xs transition ${
                                    !value
                                        ? "bg-[var(--accent-soft)] font-semibold text-[var(--accent)]"
                                        : "text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <span>{emptyOptionLabel}</span>
                                {!value && <Check className="h-3.5 w-3.5 shrink-0" />}
                            </button>
                        )}
                        {filtered.length === 0 ? (
                            <div className="px-3 py-4 text-center text-[11px] text-[var(--text-muted)]">
                                No matches for “{query}”
                            </div>
                        ) : (
                            filtered.map((opt) => {
                                const isSel = opt.value === value;
                                return (
                                    <button
                                        key={opt.value}
                                        type="button"
                                        onClick={() => {
                                            onChange(opt.value);
                                            setOpen(false);
                                        }}
                                        className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-lg px-2.5 py-1.5 text-left transition ${
                                            isSel
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                        }`}
                                    >
                                        <div className="flex min-w-0 items-center gap-2">
                                            {opt.dotColor && (
                                                <span
                                                    className="h-2 w-2 shrink-0 rounded-full"
                                                    style={{ backgroundColor: opt.dotColor }}
                                                />
                                            )}
                                            <div className="min-w-0">
                                                <div className="truncate text-xs font-medium">
                                                    {opt.label}
                                                </div>
                                                {opt.subtitle && (
                                                    <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                        {opt.subtitle}
                                                    </div>
                                                )}
                                            </div>
                                        </div>
                                        <div className="flex shrink-0 items-center gap-1.5">
                                            {opt.badge && (
                                                <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                                    {opt.badge}
                                                </span>
                                            )}
                                            {isSel && <Check className="h-3.5 w-3.5 text-[var(--accent)]" />}
                                        </div>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

const MONTH_OPTIONS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];

/**
 * Tactile iOS-style Seasonal Toggle + 5-pill Season Picker (replaces the clunky native dropdown).
 */
export function SeasonalityToggleCard({
    seasonalRule,
    onChange,
}: {
    seasonalRule: TwinSeasonalRule | null;
    onChange: (next: TwinSeasonalRule | null) => void;
}) {
    const enabled = Boolean(seasonalRule);
    const activeToday = seasonalRule ? isSeasonalRuleActive(seasonalRule) : true;

    const seasonPills = [
        { id: "spring", label: "Spring", Icon: Flower2, color: "text-[var(--chart-5)]" },
        { id: "summer", label: "Summer", Icon: Sun, color: "text-[var(--status-warn)]" },
        { id: "fall_halloween", label: "Fall", Icon: Leaf, color: "text-[var(--accent)]" },
        { id: "winter_holiday", label: "Winter", Icon: Snowflake, color: "text-[var(--status-info)]" },
        { id: "custom", label: "Custom", Icon: Calendar, color: "text-[var(--status-warn)]" },
    ] as const;

    return (
        <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                        <Calendar className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                        <span className="text-xs font-semibold text-[var(--text-primary)]">
                            Seasonal Visibility
                        </span>
                        {enabled && (
                            <Badge tone={activeToday ? "ok" : "neutral"}>
                                {activeToday ? "Active" : "Off-season"}
                            </Badge>
                        )}
                    </div>
                    <p className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                        {enabled && seasonalRule
                            ? `${SEASONAL_PRESET_META[seasonalRule.preset].label} · ${SEASONAL_PRESET_META[seasonalRule.preset].rangeLabel}`
                            : "Visible year-round in 3D"}
                    </p>
                </div>
                <IosSwitch
                    checked={enabled}
                    ariaLabel="Enable seasonal visibility schedule"
                    onChange={(on) => {
                        if (!on) onChange(null);
                        else onChange({ preset: "winter_holiday" });
                    }}
                />
            </div>

            {enabled && seasonalRule && (
                <>
                    <div
                        role="group"
                        aria-label="Choose active season"
                        className="grid grid-cols-5 gap-1 pt-0.5"
                    >
                        {seasonPills.map(({ id, label, Icon, color }) => {
                            const active = seasonalRule.preset === id;
                            return (
                                <button
                                    key={id}
                                    type="button"
                                    aria-pressed={active}
                                    onClick={() => {
                                        if (id === "custom") {
                                            onChange({
                                                preset: "custom",
                                                startMonth: seasonalRule.startMonth ?? 10,
                                                startDay: seasonalRule.startDay ?? 1,
                                                endMonth: seasonalRule.endMonth ?? 10,
                                                endDay: seasonalRule.endDay ?? 31,
                                            });
                                        } else {
                                            onChange({ preset: id });
                                        }
                                    }}
                                    className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-xl border py-2 text-[10px] font-semibold transition ${
                                        active
                                            ? "border-[var(--status-warn)]/75 bg-[var(--status-warn-bg)] text-[var(--status-warn)] shadow-xs"
                                            : "border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon
                                        className={`h-3.5 w-3.5 ${active ? "text-[var(--status-warn)]" : color}`}
                                    />
                                    <span>{label}</span>
                                </button>
                            );
                        })}
                    </div>

                    {seasonalRule.preset === "custom" && (
                        <div className="grid grid-cols-2 gap-2 pt-1">
                            <div className="space-y-1">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Starts
                                </span>
                                <div className="flex gap-1">
                                    <select
                                        aria-label="Season start month"
                                        value={seasonalRule.startMonth ?? 10}
                                        onChange={(e) =>
                                            onChange({
                                                ...seasonalRule,
                                                startMonth: Number(e.target.value),
                                            })
                                        }
                                        className="h-7 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)]"
                                    >
                                        {MONTH_OPTIONS.map((m, i) => (
                                            <option key={m} value={i + 1}>
                                                {m}
                                            </option>
                                        ))}
                                    </select>
                                    <input
                                        type="number"
                                        aria-label="Season start day"
                                        min={1}
                                        max={31}
                                        value={seasonalRule.startDay ?? 1}
                                        onChange={(e) =>
                                            onChange({
                                                ...seasonalRule,
                                                startDay: Math.max(
                                                    1,
                                                    Math.min(31, Number(e.target.value) || 1),
                                                ),
                                            })
                                        }
                                        className="h-7 w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-center font-mono text-[11px] text-[var(--text-primary)]"
                                    />
                                </div>
                            </div>
                            <div className="space-y-1">
                                <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Ends
                                </span>
                                <div className="flex gap-1">
                                    <select
                                        aria-label="Season end month"
                                        value={seasonalRule.endMonth ?? 10}
                                        onChange={(e) =>
                                            onChange({
                                                ...seasonalRule,
                                                endMonth: Number(e.target.value),
                                            })
                                        }
                                        className="h-7 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-[11px] text-[var(--text-primary)]"
                                    >
                                        {MONTH_OPTIONS.map((m, i) => (
                                            <option key={m} value={i + 1}>
                                                {m}
                                            </option>
                                        ))}
                                    </select>
                                    <input
                                        type="number"
                                        aria-label="Season end day"
                                        min={1}
                                        max={31}
                                        value={seasonalRule.endDay ?? 31}
                                        onChange={(e) =>
                                            onChange({
                                                ...seasonalRule,
                                                endDay: Math.max(
                                                    1,
                                                    Math.min(31, Number(e.target.value) || 1),
                                                ),
                                            })
                                        }
                                        className="h-7 w-12 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-1.5 text-center font-mono text-[11px] text-[var(--text-primary)]"
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </>
            )}
        </div>
    );
}

export interface TreeSpeciesGroup {
    speciesId: string;
    displayName: string;
    foliageType: "deciduous" | "evergreen";
    springHex: string;
    summerHex: string;
    autumnHex: string;
    mature?: TwinCatalogPrefab;
    sapling?: TwinCatalogPrefab;
}

/**
 * Visual card grid for swapping tree species (with seasonal foliage swatch dots) + Mature / Sapling toggle.
 */
export function TreeSpeciesVisualGrid({
    groups,
    activeSpeciesId,
    activeStage,
    onSelect,
    onReset,
}: {
    groups: ReadonlyArray<TreeSpeciesGroup>;
    activeSpeciesId: string;
    activeStage: "mature" | "sapling";
    onSelect: (speciesId: string, stage: "mature" | "sapling") => void;
    onReset: () => void;
}) {
    return (
        <div className="space-y-2.5">
            <div className="flex items-center justify-between gap-2">
                <span className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-[var(--status-ok)]">
                    <Trees className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                    Species &amp; Stage
                </span>
                <div className="flex items-center gap-1.5">
                    {activeSpeciesId && (
                        <div
                            role="group"
                            aria-label="Tree growth stage"
                            className="inline-flex rounded-lg border border-[var(--status-ok)]/35 bg-[var(--bg-canvas)]/75 p-0.5"
                        >
                            {(["mature", "sapling"] as const).map((st) => {
                                const active = activeStage === st;
                                return (
                                    <button
                                        key={st}
                                        type="button"
                                        aria-pressed={active}
                                        onClick={() => onSelect(activeSpeciesId, st)}
                                        className={`cursor-pointer rounded-md px-2 py-0.5 text-[10.5px] font-semibold capitalize transition ${
                                            active
                                                ? "bg-[var(--status-ok)] text-[var(--accent-fg)]"
                                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {st}
                                    </button>
                                );
                            })}
                        </div>
                    )}
                    {activeSpeciesId && (
                        <button
                            type="button"
                            onClick={onReset}
                            className="cursor-pointer text-[10.5px] font-medium text-[var(--status-ok)] hover:underline"
                        >
                            Reset
                        </button>
                    )}
                </div>
            </div>

            <div className="grid grid-cols-2 gap-1.5">
                {groups.map((g) => {
                    const active = g.speciesId === activeSpeciesId;
                    return (
                        <button
                            key={g.speciesId}
                            type="button"
                            aria-pressed={active}
                            onClick={() => onSelect(g.speciesId, activeStage)}
                            className={`flex cursor-pointer flex-col gap-1 rounded-xl border px-2.5 py-2 text-left transition ${
                                active
                                    ? "border-[var(--status-ok)]/80 bg-[var(--status-ok-bg)] text-[var(--text-primary)] shadow-xs"
                                    : "border-[var(--border-subtle)]/75 bg-[var(--bg-canvas)]/65 text-[var(--text-secondary)] hover:border-[var(--status-ok)]/45 hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <div className="flex items-center justify-between gap-1">
                                <span className="truncate text-[11.5px] font-semibold">{g.displayName}</span>
                                <span
                                    className="flex shrink-0 items-center gap-0.5"
                                    title="Spring / Summer / Autumn foliage"
                                >
                                    <span
                                        className="h-2 w-2 rounded-full border border-black/25"
                                        style={{ backgroundColor: g.springHex }}
                                    />
                                    <span
                                        className="h-2 w-2 rounded-full border border-black/25"
                                        style={{ backgroundColor: g.summerHex }}
                                    />
                                    <span
                                        className="h-2 w-2 rounded-full border border-black/25"
                                        style={{ backgroundColor: g.autumnHex }}
                                    />
                                </span>
                            </div>
                            <span className="text-[10px] text-[var(--text-muted)]">
                                {g.foliageType === "evergreen" ? "Evergreen" : "Deciduous"}
                            </span>
                        </button>
                    );
                })}
            </div>
        </div>
    );
}
