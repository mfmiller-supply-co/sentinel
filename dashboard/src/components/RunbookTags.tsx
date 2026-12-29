import { useMemo, useRef, useState } from "react";
import { Plus, X } from "lucide-react";

export interface SemanticTone {
    colorVar: string;
}

const TAG_PALETTE: ReadonlyArray<string> = [
    "--accent",
    "--status-info",
    "--status-ok",
    "--chart-4",
    "--status-warn",
    "--chart-6",
];

const CATEGORY_TONES: Record<string, string> = {
    overview: "--accent",
    networking: "--status-info",
    security: "--status-err",
    storage: "--chart-4",
    compute: "--status-warn",
    media: "--chart-6",
    operations: "--status-ok",
    planning: "--accent-secondary",
};

function hashString(input: string): number {
    let h = 2166136261;
    for (let i = 0; i < input.length; i += 1) {
        h ^= input.charCodeAt(i);
        h = Math.imul(h, 16777619);
    }
    return h >>> 0;
}

/** Deterministic semantic CSS variable for any tag (zero hardcoded hex; adapts cleanly to every theme). */
export function getTagColorVar(tag: string): string {
    const clean = tag.trim().toLowerCase();
    const idx = hashString(clean) % TAG_PALETTE.length;
    return TAG_PALETTE[idx] ?? "--accent";
}

/** Curated semantic CSS variable for runbook categories. */
export function getCategoryColorVar(category: string): string {
    const clean = category.trim().toLowerCase();
    return CATEGORY_TONES[clean] ?? getTagColorVar(clean);
}

/** Normalizes user-entered tag text cleanly (strips leading #, trims, collapses spaces to dashes). */
export function normalizeTagInput(raw: string): string {
    return raw.trim().replace(/^#+/, "").replace(/\s+/g, "-").toLowerCase();
}

export function RunbookTagPill({
    tag,
    active = false,
    count,
    size = "sm",
    onClick,
    onRemove,
    removeLabel,
}: {
    tag: string;
    active?: boolean;
    count?: number;
    size?: "xs" | "sm";
    onClick?: () => void;
    onRemove?: () => void;
    removeLabel?: string;
}) {
    const displayTag = tag.trim().replace(/^#+/, "");
    const colorVar = getTagColorVar(displayTag);
    const pillStyle: React.CSSProperties = active
        ? {
              borderColor: `var(${colorVar})`,
              backgroundColor: `color-mix(in srgb, var(${colorVar}) 24%, var(--bg-surface))`,
              color: `var(--text-primary)`,
              boxShadow: `0 0 0 1px color-mix(in srgb, var(${colorVar}) 45%, transparent)`,
          }
        : {
              borderColor: `color-mix(in srgb, var(${colorVar}) 34%, var(--border-subtle))`,
              backgroundColor: `color-mix(in srgb, var(${colorVar}) 11%, var(--bg-surface))`,
              color: `var(--text-primary)`,
          };

    const heightCls = size === "xs" ? "h-6 text-[11px] px-2 gap-1.5" : "h-7 text-[12px] px-2.5 gap-1.5";

    return (
        <span
            style={pillStyle}
            className={`inline-flex shrink-0 items-center rounded-full border font-medium transition ${heightCls}`}
        >
            <button
                type="button"
                onClick={onClick}
                disabled={!onClick}
                className={`inline-flex items-center gap-1.5 ${
                    onClick ? "cursor-pointer hover:opacity-85" : "cursor-default"
                }`}
            >
                <span
                    aria-hidden="true"
                    className="h-1.5 w-1.5 shrink-0 rounded-full"
                    style={{ backgroundColor: `var(${colorVar})` }}
                />
                <span>{displayTag}</span>
                {count !== undefined && (
                    <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]">
                        {count}
                    </span>
                )}
            </button>

            {onRemove && (
                <button
                    type="button"
                    aria-label={removeLabel ?? `Remove tag ${displayTag}`}
                    onClick={(e) => {
                        e.stopPropagation();
                        onRemove();
                    }}
                    className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] transition hover:bg-[var(--bg-canvas)]/70 hover:text-[var(--text-primary)]"
                >
                    <X className="h-2.5 w-2.5" />
                </button>
            )}
        </span>
    );
}

/**
 * Compact inline `+ Add tag` control for Reading Mode so users can tag pages in 1 click
 * without entering full split-edit mode.
 */
export function InlineTagAdder({
    existingPageTags,
    allKnownTags,
    disabled = false,
    onAddTag,
}: {
    existingPageTags: string[];
    allKnownTags: string[];
    disabled?: boolean;
    onAddTag: (tag: string) => void;
}) {
    const [open, setOpen] = useState(false);
    const [value, setValue] = useState("");
    const inputRef = useRef<HTMLInputElement | null>(null);

    const existingSet = useMemo(
        () => new Set(existingPageTags.map((t) => t.toLowerCase())),
        [existingPageTags],
    );

    const suggestions = useMemo(() => {
        const q = normalizeTagInput(value);
        return allKnownTags
            .filter((t) => !existingSet.has(t.toLowerCase()))
            .filter((t) => !q || t.toLowerCase().includes(q))
            .slice(0, 6);
    }, [allKnownTags, existingSet, value]);

    const commit = (raw: string) => {
        const clean = normalizeTagInput(raw);
        if (!clean) return;
        if (!existingSet.has(clean)) {
            onAddTag(clean);
        }
        setValue("");
        setOpen(false);
    };

    if (!open) {
        return (
            <button
                type="button"
                disabled={disabled}
                onClick={() => {
                    setOpen(true);
                    window.setTimeout(() => inputRef.current?.focus(), 20);
                }}
                className="inline-flex h-7 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] bg-transparent px-2.5 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50 hover:text-[var(--accent)] disabled:opacity-40"
            >
                <Plus className="h-3 w-3" />
                <span>Add tag</span>
            </button>
        );
    }

    return (
        <div className="relative inline-flex items-center">
            <form
                onSubmit={(e) => {
                    e.preventDefault();
                    commit(value);
                }}
                className="inline-flex h-7 items-center gap-1 rounded-full border border-[var(--accent)] bg-[var(--bg-canvas)] pr-1 pl-2.5"
            >
                <input
                    ref={inputRef}
                    type="text"
                    value={value}
                    onChange={(e) => setValue(e.target.value)}
                    onKeyDown={(e) => {
                        if (e.key === "Escape") {
                            setValue("");
                            setOpen(false);
                        }
                    }}
                    placeholder="New tag…"
                    aria-label="Add tag to page"
                    className="w-24 bg-transparent text-[12px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none sm:w-28"
                />
                <button
                    type="submit"
                    disabled={!normalizeTagInput(value)}
                    className="inline-flex h-5 cursor-pointer items-center rounded-full bg-[var(--accent)] px-2 text-[10.5px] font-semibold text-[var(--accent-fg)] disabled:opacity-40"
                >
                    Add
                </button>
                <button
                    type="button"
                    aria-label="Cancel adding tag"
                    onClick={() => {
                        setValue("");
                        setOpen(false);
                    }}
                    className="inline-flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                >
                    <X className="h-3 w-3" />
                </button>
            </form>

            {suggestions.length > 0 && (
                <div className="absolute top-9 left-0 z-30 min-w-[200px] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface-solid)] p-2 shadow-lg">
                    <div className="mb-1.5 px-1 text-[10px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                        Existing tags
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        {suggestions.map((tag) => (
                            <RunbookTagPill key={tag} tag={tag} size="xs" onClick={() => commit(tag)} />
                        ))}
                    </div>
                </div>
            )}
        </div>
    );
}

/**
 * Interactive Tag Chip Editor for Split Edit Mode and New Page modal.
 * Press Enter or comma to add a tag; click × or press Backspace to remove; click suggestions below.
 */
export function RunbookTagEditorInput({
    tags,
    allKnownTags,
    onChange,
}: {
    tags: string[];
    allKnownTags: string[];
    onChange: (next: string[]) => void;
}) {
    const [draft, setDraft] = useState("");
    const existingSet = useMemo(() => new Set(tags.map((t) => t.toLowerCase())), [tags]);

    const suggestions = useMemo(() => {
        const q = normalizeTagInput(draft);
        return allKnownTags
            .filter((t) => !existingSet.has(t.toLowerCase()))
            .filter((t) => !q || t.toLowerCase().includes(q))
            .slice(0, 8);
    }, [allKnownTags, existingSet, draft]);

    const addTag = (raw: string) => {
        const clean = normalizeTagInput(raw);
        if (!clean || existingSet.has(clean)) {
            setDraft("");
            return;
        }
        onChange([...tags, clean]);
        setDraft("");
    };

    const removeTag = (target: string) => {
        onChange(tags.filter((t) => t !== target));
    };

    return (
        <div className="space-y-2">
            <div className="flex min-h-[38px] flex-wrap items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 focus-within:border-[var(--accent)]">
                {tags.map((tag) => (
                    <RunbookTagPill key={tag} tag={tag} size="xs" onRemove={() => removeTag(tag)} />
                ))}
                <input
                    type="text"
                    value={draft}
                    onChange={(e) => {
                        const val = e.target.value;
                        if (val.includes(",")) {
                            const parts = val.split(",");
                            const last = parts.pop() ?? "";
                            let next = [...tags];
                            for (const p of parts) {
                                const clean = normalizeTagInput(p);
                                if (clean && !next.some((x) => x.toLowerCase() === clean)) {
                                    next = [...next, clean];
                                }
                            }
                            onChange(next);
                            setDraft(last);
                        } else {
                            setDraft(val);
                        }
                    }}
                    onKeyDown={(e) => {
                        if (e.key === "Enter") {
                            e.preventDefault();
                            addTag(draft);
                        } else if (e.key === "Backspace" && !draft && tags.length > 0) {
                            onChange(tags.slice(0, -1));
                        }
                    }}
                    onBlur={() => {
                        if (draft.trim()) addTag(draft);
                    }}
                    placeholder={tags.length === 0 ? "Type a tag and press Enter…" : "Add tag…"}
                    aria-label="Edit page tags"
                    className="min-w-[120px] flex-1 bg-transparent text-[12.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:outline-none"
                />
            </div>

            {suggestions.length > 0 && (
                <div className="flex flex-wrap items-center gap-1.5">
                    <span className="text-[10.5px] font-medium text-[var(--text-muted)]">Quick add:</span>
                    {suggestions.map((tag) => (
                        <button
                            key={tag}
                            type="button"
                            onClick={() => addTag(tag)}
                            className="inline-flex h-5.5 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        >
                            <Plus className="h-2.5 w-2.5 text-[var(--accent)]" />
                            <span>{tag}</span>
                        </button>
                    ))}
                </div>
            )}
        </div>
    );
}
