import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import {
    AlertTriangle,
    Check,
    Copy,
    ExternalLink,
    FileText,
    Info,
    Lightbulb,
    Link2,
    ShieldAlert,
} from "lucide-react";

/**
 * Matches the backend's heading slugifier exactly so right-hand TOC anchors
 * scroll cleanly to rendered headings.
 */
export function slugifyHeading(text: string): string {
    let out = "";
    let prevDash = false;
    for (const ch of text) {
        if (/[a-zA-Z0-9]/.test(ch)) {
            out += ch.toLowerCase();
            prevDash = false;
        } else if ((ch === " " || ch === "-" || ch === "_" || ch === "/") && !prevDash && out.length > 0) {
            out += "-";
            prevDash = true;
        }
    }
    const clean = out.replace(/^-+|-+$/g, "");
    return clean || "section";
}

/** Strips inline Markdown punctuation (backticks, bold/italic markers) for clean TOC labels & width heuristics. */
export function cleanHeadingLabel(raw: string): string {
    return raw
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*((?:(?!\*\*).)+?)\*\*/g, "$1")
        .replace(/(?<!\*)\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)/g, "$1")
        .replace(/~~([^~]+)~~/g, "$1")
        .replace(/\[([^\]]+)\]\([^)]+\)/g, "$1")
        .trim();
}

function isRelativeMarkdownHref(href: string): boolean {
    if (!href || /^(https?:|mailto:|tel:|\/|#)/i.test(href)) return false;
    const [pathPart] = href.split("#");
    return Boolean(pathPart && /\.md$/i.test(pathPart));
}

function highlightCodeLine(line: string, lang: string): ReactNode {
    const norm = lang.trim().toLowerCase();
    const trimmed = line.trim();
    if (!trimmed) return " ";

    if (norm === "diff" || norm === "patch") {
        if (line.startsWith("+") && !line.startsWith("+++")) {
            return <span className="text-[var(--status-ok)]">{line}</span>;
        }
        if (line.startsWith("-") && !line.startsWith("---")) {
            return <span className="text-[var(--status-err)]">{line}</span>;
        }
        if (line.startsWith("@@") || line.startsWith("+++") || line.startsWith("---")) {
            return <span className="font-semibold text-[var(--accent)]">{line}</span>;
        }
        return <span className="text-[var(--text-secondary)]">{line}</span>;
    }

    if (norm === "text" || norm === "txt" || norm === "plain" || norm === "plaintext") {
        return line;
    }

    if (norm === "md" || norm === "markdown") {
        if (/^#{1,6}\s/.test(trimmed)) {
            return <span className="font-semibold text-[var(--syntax-type)]">{line}</span>;
        }
        if (trimmed.startsWith(">") || /^(?:`{3,}|~{3,})/.test(trimmed)) {
            return <span className="italic text-[var(--syntax-comment)]">{line}</span>;
        }
        return line;
    }

    if (trimmed.startsWith("#") || trimmed.startsWith("//") || (norm === "sql" && trimmed.startsWith("--"))) {
        return <span className="text-[var(--syntax-comment)]">{line}</span>;
    }

    const tokenRegex =
        /("(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|\b(?:sudo|systemctl|nginx|ssh|curl|cat|grep|rg|mkdir|chmod|chown|pacman|apt|docker|tailscale|sysctl|zfs|mount|umount|true|false|null|server|location|listen|allow|deny|proxy_pass|proxy_set_header|return|if|then|fi|for|in|do|done|export|SELECT|FROM|WHERE)\b|\b\d+(?:\.\d+)*(?:\/\d+)?\b|--?[a-zA-Z0-9-]+)/g;

    const parts: ReactNode[] = [];
    let lastIndex = 0;
    let match: RegExpExecArray | null = tokenRegex.exec(line);
    let idx = 0;
    while (match !== null) {
        if (match.index > lastIndex) {
            parts.push(<span key={`t-${idx++}`}>{line.slice(lastIndex, match.index)}</span>);
        }
        const tok = match[0];
        let cls = "text-[var(--text-primary)]";
        if (tok.startsWith('"') || tok.startsWith("'")) {
            cls = "text-[var(--syntax-string)]";
        } else if (tok.startsWith("-")) {
            cls = "text-[var(--syntax-func)]";
        } else if (/^\d/.test(tok)) {
            cls = "text-[var(--syntax-number)]";
        } else {
            cls = "font-medium text-[var(--syntax-keyword)]";
        }
        parts.push(
            <span key={`m-${idx++}`} className={cls}>
                {tok}
            </span>,
        );
        lastIndex = match.index + tok.length;
        match = tokenRegex.exec(line);
    }
    if (lastIndex < line.length) {
        parts.push(<span key={`e-${idx}`}>{line.slice(lastIndex)}</span>);
    }
    return parts.length > 0 ? parts : line;
}

function CodeBlock({ code, lang, compact = false }: { code: string; lang: string; compact?: boolean }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = () => {
        void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
        });
    };

    const lines = code.replace(/\n$/, "").split("\n");

    return (
        <div
            className={`${compact ? "my-2.5" : "my-5"} overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)]`}
        >
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/40 px-3.5 py-2">
                <span className="font-mono text-[11px] font-semibold uppercase tracking-[0.08em] text-[var(--text-muted)]">
                    {lang || "code"}
                </span>
                <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                >
                    {copied ? (
                        <>
                            <Check className="h-3 w-3 text-[var(--status-ok)]" />
                            <span className="text-[var(--status-ok)]">Copied</span>
                        </>
                    ) : (
                        <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                        </>
                    )}
                </button>
            </div>
            <pre className="overflow-x-auto px-4 py-3.5 font-mono text-[12.5px] leading-[1.65] text-[var(--text-primary)]">
                <code>
                    {lines.map((line, idx) => (
                        <div key={idx} className="min-h-[1.25em]">
                            {highlightCodeLine(line, lang)}
                        </div>
                    ))}
                </code>
            </pre>
        </div>
    );
}

interface InlineOptions {
    inTable?: boolean;
}

function renderInline(
    text: string,
    onNavigatePage: (target: string, anchor?: string) => void,
    keyPrefix = "in",
    options?: InlineOptions,
): ReactNode[] {
    const out: ReactNode[] = [];
    // Matches:
    // 1-2: ![alt](src)
    // 3-4: [label](href)
    // 5:   `code`
    // 6:   **bold** (allows single * inside like **`*.example.com`**)
    // 7:   ~~strike~~
    // 8:   *italic* (CommonMark flanking — ignores literal `*arr` or standalone `*`)
    // 9:   bare https:// URLs
    const regex =
        /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*((?:(?!\*\*).)+?)\*\*|~~([^~]+)~~|(?<!\*)\*(?!\s|\*)([^*\n]+?)(?<!\s)\*(?!\*)|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'])/g;
    let last = 0;
    let m: RegExpExecArray | null = regex.exec(text);
    let idx = 0;

    while (m !== null) {
        if (m.index > last) {
            out.push(text.slice(last, m.index));
        }
        const k = `${keyPrefix}-${idx++}`;
        if (m[2] !== undefined) {
            const alt = m[1] || "Runbook attachment";
            const src = m[2];
            const safeSrc =
                src.startsWith("/api/runbook/assets/") ||
                src.startsWith("https://") ||
                src.startsWith("http://")
                    ? src
                    : src.startsWith("./_assets/") || src.startsWith("_assets/")
                      ? `/api/runbook/assets/${encodeURIComponent(src.replace(/^\.?\/?_assets\//, ""))}`
                      : null;
            if (safeSrc) {
                out.push(
                    <figure
                        key={k}
                        className="my-4 block overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                        <img
                            src={safeSrc}
                            alt={alt}
                            loading="lazy"
                            className="max-h-[500px] w-full bg-[var(--bg-canvas)]/50 object-contain"
                        />
                        {alt && alt !== "Runbook attachment" && (
                            <figcaption className="border-t border-[var(--border-subtle)]/70 px-3.5 py-2 text-[12px] text-[var(--text-muted)]">
                                {alt}
                            </figcaption>
                        )}
                    </figure>,
                );
            }
        } else if (m[4] !== undefined) {
            const label = m[3] || m[4];
            const href = m[4];
            if (isRelativeMarkdownHref(href)) {
                const [filePart, anchor] = href.split("#");
                const cleanTarget = (filePart ?? "").replace(/^\.\//, "");
                out.push(
                    <button
                        key={k}
                        type="button"
                        onClick={() => onNavigatePage(cleanTarget, anchor)}
                        className="inline cursor-pointer text-left font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] transition hover:decoration-[var(--accent)]"
                    >
                        {renderInline(label, onNavigatePage, `${k}-lbl`, options)}
                    </button>,
                );
            } else if (href.startsWith("#")) {
                out.push(
                    <a
                        key={k}
                        href={href}
                        className="inline font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
                    >
                        {label}
                    </a>,
                );
            } else if (href.startsWith("/api/runbook/assets/")) {
                out.push(
                    <a
                        key={k}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
                    >
                        <FileText className="mr-1 inline-block h-3.5 w-3.5 align-[-2px]" />
                        <span>{label}</span>
                    </a>,
                );
            } else if (/^https?:\/\//i.test(href)) {
                out.push(
                    <a
                        key={k}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="inline font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
                    >
                        <span>{renderInline(label, onNavigatePage, `${k}-ext`, options)}</span>
                        <ExternalLink className="ml-1 inline-block h-3 w-3 align-[-1px] opacity-70" />
                    </a>,
                );
            } else {
                out.push(
                    <span key={k} className="text-[var(--text-secondary)]">
                        {label}
                    </span>,
                );
            }
        } else if (m[5] !== undefined) {
            const codeText = m[5];
            // Keep short identifiers (IPs, ports, hostnames, VLANs, flags) unbroken so code pills never split awkwardly mid-token.
            // Long CLI commands & paths (> 28 chars) wrap cleanly with cloned pill borders.
            const keepTogether = codeText.length <= 28;
            out.push(
                <code
                    key={k}
                    className={`rounded-md border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/80 px-1.5 py-[1px] font-mono text-[0.86em] font-medium text-[var(--text-primary)] ${
                        keepTogether ? "whitespace-nowrap" : "break-words [box-decoration-break:clone]"
                    }`}
                >
                    {codeText}
                </code>,
            );
        } else if (m[6] !== undefined) {
            out.push(
                <strong key={k} className="font-semibold text-[var(--text-primary)]">
                    {renderInline(m[6], onNavigatePage, `${k}-b`, options)}
                </strong>,
            );
        } else if (m[7] !== undefined) {
            out.push(
                <del key={k} className="text-[var(--text-muted)] line-through">
                    {m[7]}
                </del>,
            );
        } else if (m[8] !== undefined) {
            out.push(
                <em key={k} className="italic text-[var(--text-primary)]">
                    {renderInline(m[8], onNavigatePage, `${k}-i`, options)}
                </em>,
            );
        } else if (m[9] !== undefined) {
            const url = m[9];
            const displayUrl = url.replace(/^https?:\/\//, "").replace(/\/$/, "");
            out.push(
                <a
                    key={k}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className={`inline font-mono text-[0.86em] font-medium text-[var(--accent)] underline decoration-[var(--accent)]/35 underline-offset-[3px] transition hover:decoration-[var(--accent)] ${
                        options?.inTable ? "whitespace-nowrap" : "break-words"
                    }`}
                >
                    <span>{displayUrl}</span>
                    <ExternalLink className="ml-1 inline-block h-3 w-3 align-[-1px] opacity-70" />
                </a>,
            );
        }

        last = m.index + m[0].length;
        m = regex.exec(text);
    }

    if (last < text.length) {
        out.push(text.slice(last));
    }
    return out;
}

function splitTableRow(line: string): string[] {
    let trimmed = line.trim();
    if (trimmed.startsWith("|")) trimmed = trimmed.slice(1);
    if (trimmed.endsWith("|")) trimmed = trimmed.slice(0, -1);
    return trimmed.split("|").map((c) => c.trim());
}

function isTableSeparator(line: string): boolean {
    const t = line.trim();
    if (!t.includes("|") && !t.includes("-")) return false;
    const cells = splitTableRow(t);
    return cells.length > 0 && cells.every((c) => /^:?-{3,}:?$/.test(c));
}

function isTableStart(lines: string[], idx: number): boolean {
    const curr = (lines[idx] ?? "").trim();
    const next = (lines[idx + 1] ?? "").trim();
    return curr.includes("|") && next.length > 0 && isTableSeparator(next);
}

/**
 * Computes smart per-column sizing classes so wide multi-column tables never crush
 * columns or split words mid-syllable. Compact identifiers, IPs, VLANs, scopes, and
 * URLs stay crisp on a single line while description/notes columns get generous
 * minimum widths and wrap cleanly only at natural word boundaries.
 */
function computeTableColumnClasses(headers: string[], rows: string[][]): string[] {
    return headers.map((header, ci) => {
        const plainValues = rows.map((r) => cleanHeadingLabel(r[ci] ?? ""));
        const nonEmpty = plainValues.filter((v) => v.length > 0 && v !== "—" && v !== "-");
        const maxLen = Math.max(cleanHeadingLabel(header).length, ...plainValues.map((v) => v.length));
        const allUrls =
            nonEmpty.length > 0 &&
            nonEmpty.every((v) => /^https?:\/\//i.test(v) || /^[a-z0-9.-]+\.[a-z]{2,}(\/|$)/i.test(v));
        const mostlyCompactTokens =
            nonEmpty.length > 0 &&
            nonEmpty.every(
                (v) =>
                    v.length <= 28 &&
                    (/^[\d.:/\-–—]+$/.test(v) ||
                        v.split(/\s+/).length <= 4 ||
                        /^\d{1,3}(?:\.\d{1,3}){3}/.test(v)),
            );

        // Short identifiers, status flags, IPs, VLANs, scopes, and pure URL columns never wrap awkwardly
        if (allUrls || maxLen <= 22 || mostlyCompactTokens) {
            return "whitespace-nowrap";
        }
        // Medium target / device / channel columns get a healthy floor so they never squeeze into vertical stacks
        if (maxLen <= 46) {
            return "min-w-[180px] break-normal";
        }
        // Long description / notes / purpose columns stay wide & readable (table scrolls horizontally if needed)
        if (maxLen <= 95) {
            return "min-w-[260px] break-normal";
        }
        return "min-w-[310px] break-normal";
    });
}

function RunbookTable({
    headers,
    alignments,
    rows,
    tableKey,
    onNavigatePage,
}: {
    headers: string[];
    alignments: string[];
    rows: string[][];
    tableKey: string;
    onNavigatePage: (target: string, anchor?: string) => void;
}) {
    const scrollRef = useRef<HTMLDivElement | null>(null);
    const [scrollCue, setScrollCue] = useState<{ left: boolean; right: boolean }>({
        left: false,
        right: false,
    });

    const columnClasses = useMemo(() => computeTableColumnClasses(headers, rows), [headers, rows]);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el) return;

        const measure = () => {
            const left = el.scrollLeft > 4;
            const right = el.scrollWidth - el.clientWidth - el.scrollLeft > 4;
            setScrollCue((prev) => (prev.left === left && prev.right === right ? prev : { left, right }));
        };

        const ro = typeof ResizeObserver !== "undefined" ? new ResizeObserver(measure) : null;
        ro?.observe(el);
        const raf = window.requestAnimationFrame(measure);
        el.addEventListener("scroll", measure, { passive: true });
        return () => {
            window.cancelAnimationFrame(raf);
            ro?.disconnect();
            el.removeEventListener("scroll", measure);
        };
    }, []);

    return (
        <div className="relative my-5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45">
            <div ref={scrollRef} className="overflow-x-auto overscroll-x-contain">
                <table className="min-w-full border-collapse text-[13px] leading-[1.6] tabular-nums">
                    <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75">
                            {headers.map((h, ci) => (
                                <th
                                    key={ci}
                                    className={`whitespace-nowrap px-4 py-2.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--text-muted)] ${alignments[ci] ?? "text-left"}`}
                                >
                                    {renderInline(h, onNavigatePage, `${tableKey}-th-${ci}`, {
                                        inTable: true,
                                    })}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]/55">
                        {rows.map((row, ri) => (
                            <tr
                                key={ri}
                                className={`transition-colors hover:bg-[var(--bg-subtle)]/45 ${
                                    ri % 2 === 1 ? "bg-[var(--bg-subtle)]/18" : ""
                                }`}
                            >
                                {headers.map((_, ci) => {
                                    const rawCell = row[ci] ?? "";
                                    const colCls = columnClasses[ci] ?? "break-normal";
                                    const firstColEmphasis =
                                        ci === 0
                                            ? "text-[var(--text-primary)]"
                                            : "text-[var(--text-secondary)]";
                                    return (
                                        <td
                                            key={ci}
                                            className={`px-4 py-2.5 align-top ${firstColEmphasis} ${colCls} ${alignments[ci] ?? "text-left"}`}
                                        >
                                            {renderInline(
                                                rawCell,
                                                onNavigatePage,
                                                `${tableKey}-td-${ri}-${ci}`,
                                                {
                                                    inTable: true,
                                                },
                                            )}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>

            {/* Subtle horizontal scroll-edge cues when a dense table overflows horizontally */}
            {scrollCue.left && (
                <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 left-0 w-6 bg-gradient-to-r from-[var(--bg-surface)]/90 to-transparent"
                />
            )}
            {scrollCue.right && (
                <div
                    aria-hidden="true"
                    className="pointer-events-none absolute inset-y-0 right-0 w-8 bg-gradient-to-l from-[var(--bg-surface)]/95 to-transparent"
                />
            )}
        </div>
    );
}

type CalloutKind = "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION";

function renderCallout(
    kind: CalloutKind,
    lines: string[],
    onNavigatePage: (target: string, anchor?: string) => void,
    key: string,
    customLabel?: string,
): ReactNode {
    const meta: Record<
        CalloutKind,
        { label: string; border: string; bg: string; ink: string; Icon: typeof Info }
    > = {
        NOTE: {
            label: "Note",
            border: "border-[var(--status-info)]/35",
            bg: "bg-[var(--status-info-bg)]/80",
            ink: "text-[var(--status-info)]",
            Icon: Info,
        },
        TIP: {
            label: "Tip",
            border: "border-[var(--status-ok)]/35",
            bg: "bg-[var(--status-ok-bg)]/80",
            ink: "text-[var(--status-ok)]",
            Icon: Lightbulb,
        },
        IMPORTANT: {
            label: "Important",
            border: "border-[var(--accent)]/35",
            bg: "bg-[var(--accent-soft)]/70",
            ink: "text-[var(--accent)]",
            Icon: Info,
        },
        WARNING: {
            label: "Warning",
            border: "border-[var(--status-warn)]/35",
            bg: "bg-[var(--status-warn-bg)]/80",
            ink: "text-[var(--status-warn)]",
            Icon: AlertTriangle,
        },
        CAUTION: {
            label: "Caution",
            border: "border-[var(--status-err)]/35",
            bg: "bg-[var(--status-err-bg)]/80",
            ink: "text-[var(--status-err)]",
            Icon: ShieldAlert,
        },
    };
    const cfg = meta[kind];
    const Icon = cfg.Icon;
    return (
        <div
            key={key}
            className={`my-5 max-w-[74ch] rounded-xl border ${cfg.border} ${cfg.bg} px-4 py-3.5 text-[13.5px] leading-[1.65]`}
        >
            <div
                className={`mb-1.5 flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] ${cfg.ink}`}
            >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{customLabel || cfg.label}</span>
            </div>
            <div className="space-y-1.5 text-[var(--text-primary)]">
                {lines.map((l, i) => (
                    <p key={i} className="m-0 text-pretty">
                        {renderInline(l, onNavigatePage, `${key}-c-${i}`)}
                    </p>
                ))}
            </div>
        </div>
    );
}

interface ParsedListItem {
    indent: number;
    checked: boolean | null;
    text: string;
}

type OrderedSubBlock =
    | { kind: "bullets"; items: string[] }
    | { kind: "code"; lang: string; code: string }
    | { kind: "text"; text: string };

interface ParsedOrderedItem {
    num: string;
    text: string;
    subBlocks: OrderedSubBlock[];
}

export function RunbookMarkdown({
    markdown,
    pageTitle,
    onNavigatePage,
}: {
    markdown: string;
    /** When provided, omits a redundant leading `# Title` matching the article header title. */
    pageTitle?: string;
    onNavigatePage: (target: string, anchor?: string) => void;
}) {
    const blocks = useMemo(() => {
        const lines = markdown.replace(/\r\n/g, "\n").split("\n");
        const nodes: ReactNode[] = [];
        const seenHeadings = new Map<string, number>();

        let i = 0;
        let blockIdx = 0;
        let skippedLeadingTitle = false;

        const peekNextNonEmpty = (startIdx: number): string => {
            for (let j = startIdx; j < lines.length; j += 1) {
                const t = (lines[j] ?? "").trim();
                if (t) return t;
            }
            return "";
        };

        while (i < lines.length) {
            const line = lines[i] ?? "";
            const trimmed = line.trim();

            if (!trimmed) {
                i += 1;
                continue;
            }

            // Fenced code block
            if (trimmed.startsWith("```") || trimmed.startsWith("~~~")) {
                const marker = trimmed.startsWith("```") ? "```" : "~~~";
                const lang = trimmed.slice(3).trim();
                const codeLines: string[] = [];
                i += 1;
                while (i < lines.length && !(lines[i] ?? "").trim().startsWith(marker)) {
                    codeLines.push(lines[i] ?? "");
                    i += 1;
                }
                if (i < lines.length) i += 1;
                nodes.push(<CodeBlock key={`code-${blockIdx++}`} code={codeLines.join("\n")} lang={lang} />);
                continue;
            }

            // Horizontal rule — skip redundant `---` directly before an `## H2` (H2 already carries its own section divider)
            if (/^([-*_])\1{2,}$/.test(trimmed)) {
                const nextLine = peekNextNonEmpty(i + 1);
                if (!/^##\s+/.test(nextLine)) {
                    nodes.push(
                        <hr
                            key={`hr-${blockIdx++}`}
                            className="my-7 border-0 border-t border-[var(--border-subtle)]/75"
                        />,
                    );
                }
                i += 1;
                continue;
            }

            // Headings (# .. ####)
            const headingMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
            if (headingMatch) {
                const level = headingMatch[1]?.length ?? 2;
                const text = headingMatch[2] ?? "";
                const base = slugifyHeading(text);
                const count = seenHeadings.get(base) ?? 0;
                const id = count === 0 ? base : `${base}-${count}`;
                seenHeadings.set(base, count + 1);

                // Omit duplicate leading H1 when the article header already renders the identical title
                if (
                    level === 1 &&
                    !skippedLeadingTitle &&
                    nodes.length === 0 &&
                    pageTitle &&
                    cleanHeadingLabel(text).toLowerCase() === pageTitle.trim().toLowerCase()
                ) {
                    skippedLeadingTitle = true;
                    i += 1;
                    continue;
                }

                const key = `h-${blockIdx++}`;
                const cls =
                    level === 1
                        ? "mt-2 mb-5 scroll-mt-24 text-balance border-b border-[var(--border-subtle)]/70 pb-3 text-[24px] font-bold tracking-tight text-[var(--text-primary)]"
                        : level === 2
                          ? "mt-10 mb-4 scroll-mt-24 text-balance border-b border-[var(--border-subtle)]/55 pb-2.5 text-[19px] font-semibold tracking-tight text-[var(--text-primary)] first:mt-0"
                          : level === 3
                            ? "mt-7 mb-2.5 scroll-mt-24 text-balance text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]"
                            : "mt-5 mb-2 scroll-mt-24 text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]";

                const inner = (
                    <span className="group inline-flex items-center gap-2">
                        <span>{renderInline(text, onNavigatePage, key)}</span>
                        <a
                            href={`#${id}`}
                            aria-label={`Copy anchor to ${cleanHeadingLabel(text)}`}
                            className="shrink-0 text-[var(--text-muted)] opacity-0 transition group-hover:opacity-75 hover:text-[var(--accent)]"
                        >
                            <Link2 className="h-3.5 w-3.5" />
                        </a>
                    </span>
                );

                if (level === 1)
                    nodes.push(
                        <h1 key={key} id={id} className={cls}>
                            {inner}
                        </h1>,
                    );
                else if (level === 2)
                    nodes.push(
                        <h2 key={key} id={id} className={cls}>
                            {inner}
                        </h2>,
                    );
                else if (level === 3)
                    nodes.push(
                        <h3 key={key} id={id} className={cls}>
                            {inner}
                        </h3>,
                    );
                else
                    nodes.push(
                        <h4 key={key} id={id} className={cls}>
                            {inner}
                        </h4>,
                    );

                i += 1;
                continue;
            }

            // GFM Table
            if (isTableStart(lines, i)) {
                const headers = splitTableRow(line);
                const alignments = splitTableRow(lines[i + 1] ?? "").map((cell) => {
                    if (cell.startsWith(":") && cell.endsWith(":")) return "text-center";
                    if (cell.endsWith(":")) return "text-right";
                    return "text-left";
                });
                i += 2;
                const rows: string[][] = [];
                while (i < lines.length && (lines[i] ?? "").trim().includes("|")) {
                    rows.push(splitTableRow(lines[i] ?? ""));
                    i += 1;
                }
                const key = `tbl-${blockIdx++}`;
                nodes.push(
                    <RunbookTable
                        key={key}
                        tableKey={key}
                        headers={headers}
                        alignments={alignments}
                        rows={rows}
                        onNavigatePage={onNavigatePage}
                    />,
                );
                continue;
            }

            // Blockquote / GitHub Callout / Bold-Prefix Security/Note Callout
            if (trimmed.startsWith(">")) {
                const quoteLines: string[] = [];
                while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
                    quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
                    i += 1;
                }
                const first = quoteLines[0] ?? "";
                const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(first);
                const boldPrefixMatch = /^\*\*([A-Za-z][A-Za-z0-9\s/-]{1,28}):\*\*\s*(.+)$/.exec(first);
                const key = `bq-${blockIdx++}`;
                if (calloutMatch) {
                    const kind = (calloutMatch[1] ?? "NOTE").toUpperCase() as CalloutKind;
                    const restFirst = calloutMatch[2]?.trim();
                    const content = [
                        ...(restFirst ? [restFirst] : []),
                        ...quoteLines.slice(1).filter((l) => l.trim().length > 0),
                    ];
                    nodes.push(renderCallout(kind, content, onNavigatePage, key));
                } else if (boldPrefixMatch) {
                    const heading = (boldPrefixMatch[1] ?? "Note").trim();
                    const lower = heading.toLowerCase();
                    const kind: CalloutKind =
                        lower.includes("security") || lower.includes("caution") || lower.includes("danger")
                            ? "CAUTION"
                            : lower.includes("warn") || lower.includes("important")
                              ? "WARNING"
                              : lower.includes("tip")
                                ? "TIP"
                                : "NOTE";
                    const content = [
                        boldPrefixMatch[2] ?? "",
                        ...quoteLines.slice(1).filter((l) => l.trim().length > 0),
                    ];
                    nodes.push(renderCallout(kind, content, onNavigatePage, key, heading));
                } else {
                    nodes.push(
                        <blockquote
                            key={key}
                            className="my-5 max-w-[74ch] space-y-1.5 rounded-r-xl border-l-2 border-[var(--accent)] bg-[var(--bg-subtle)]/40 py-3 pr-4 pl-4 text-[14px] leading-[1.7] text-[var(--text-secondary)]"
                        >
                            {quoteLines.map((ql, qi) => (
                                <p key={qi} className="m-0 text-pretty">
                                    {renderInline(ql, onNavigatePage, `${key}-${qi}`)}
                                </p>
                            ))}
                        </blockquote>,
                    );
                }
                continue;
            }

            // Unordered / Task List (preserves nested indentation cleanly)
            if (/^[-*+]\s+/.test(trimmed)) {
                const items: ParsedListItem[] = [];
                while (i < lines.length && /^\s*[-*+]\s+/.test(lines[i] ?? "")) {
                    const rawLine = lines[i] ?? "";
                    const indent = rawLine.length - rawLine.trimStart().length;
                    const rawItem = rawLine.trim().replace(/^[-*+]\s+/, "");
                    const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(rawItem);
                    if (taskMatch) {
                        items.push({
                            indent,
                            checked: (taskMatch[1] ?? "").toLowerCase() === "x",
                            text: taskMatch[2] ?? "",
                        });
                    } else {
                        items.push({ indent, checked: null, text: rawItem });
                    }
                    i += 1;
                }
                const key = `ul-${blockIdx++}`;
                const hasTasks = items.some((it) => it.checked !== null);
                nodes.push(
                    <ul
                        key={key}
                        className={`my-3.5 max-w-[74ch] space-y-2 text-[14.5px] leading-[1.7] text-[var(--text-secondary)] ${
                            hasTasks ? "list-none pl-0.5" : "list-none pl-0"
                        }`}
                    >
                        {items.map((it, li) => {
                            const depth = Math.min(2, Math.floor(it.indent / 2));
                            const padCls = depth === 0 ? "" : depth === 1 ? "pl-5" : "pl-9";
                            return (
                                <li key={li} className={`flex items-start gap-2.5 ${padCls}`}>
                                    {it.checked !== null ? (
                                        <span
                                            aria-hidden="true"
                                            className={`mt-[5px] inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                                it.checked
                                                    ? "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : "border-[var(--border-strong)] bg-[var(--bg-surface)]"
                                            }`}
                                        >
                                            {it.checked ? <Check className="h-3 w-3" /> : null}
                                        </span>
                                    ) : (
                                        <span
                                            aria-hidden="true"
                                            className={`mt-[10px] shrink-0 rounded-full ${
                                                depth === 0
                                                    ? "h-1.5 w-1.5 bg-[var(--accent)]/75"
                                                    : "h-1 w-1 bg-[var(--text-muted)]/75"
                                            }`}
                                        />
                                    )}
                                    <span
                                        className={`min-w-0 flex-1 text-pretty ${
                                            it.checked ? "text-[var(--text-muted)] line-through" : ""
                                        }`}
                                    >
                                        {renderInline(it.text, onNavigatePage, `${key}-${li}`)}
                                    </span>
                                </li>
                            );
                        })}
                    </ul>,
                );
                continue;
            }

            // Ordered List (absorbs indented sub-bullets & indented fenced code blocks inside each numbered step!)
            if (/^\d+\.\s+/.test(trimmed)) {
                const items: ParsedOrderedItem[] = [];
                while (i < lines.length) {
                    const rawLine = lines[i] ?? "";
                    const stepMatch = /^\s*(\d+)\.\s+(.*)$/.exec(rawLine);
                    if (!stepMatch) break;

                    const item: ParsedOrderedItem = {
                        num: stepMatch[1] ?? "1",
                        text: stepMatch[2] ?? "",
                        subBlocks: [],
                    };
                    i += 1;

                    // Absorb indented child blocks belonging to this numbered step
                    while (i < lines.length) {
                        const nextRaw = lines[i] ?? "";
                        const nextTrim = nextRaw.trim();
                        if (!nextTrim) {
                            // Keep going only if the line after blank line is indented continuation
                            const afterBlank = lines[i + 1] ?? "";
                            if (/^\s{2,}(?:[-*+]\s+|```|~~~)/.test(afterBlank)) {
                                i += 1;
                                continue;
                            }
                            break;
                        }
                        if (/^\s*\d+\.\s+/.test(nextRaw)) break;

                        const indentLen = nextRaw.length - nextRaw.trimStart().length;
                        if (indentLen < 2) break;

                        // Indented fenced code block inside step
                        if (nextTrim.startsWith("```") || nextTrim.startsWith("~~~")) {
                            const marker = nextTrim.startsWith("```") ? "```" : "~~~";
                            const lang = nextTrim.slice(3).trim();
                            const codeLines: string[] = [];
                            i += 1;
                            while (i < lines.length && !(lines[i] ?? "").trim().startsWith(marker)) {
                                const codeLine = lines[i] ?? "";
                                // Strip shared step indentation cleanly
                                codeLines.push(
                                    codeLine.startsWith(" ".repeat(indentLen))
                                        ? codeLine.slice(indentLen)
                                        : codeLine.trimStart(),
                                );
                                i += 1;
                            }
                            if (i < lines.length) i += 1;
                            item.subBlocks.push({ kind: "code", lang, code: codeLines.join("\n") });
                            continue;
                        }

                        // Indented bullet sub-list inside step
                        if (/^[-*+]\s+/.test(nextTrim)) {
                            const subBullets: string[] = [];
                            while (i < lines.length && /^\s{2,}[-*+]\s+/.test(lines[i] ?? "")) {
                                subBullets.push((lines[i] ?? "").trim().replace(/^[-*+]\s+/, ""));
                                i += 1;
                            }
                            item.subBlocks.push({ kind: "bullets", items: subBullets });
                            continue;
                        }

                        // Indented continuation paragraph inside step
                        item.subBlocks.push({ kind: "text", text: nextTrim });
                        i += 1;
                    }

                    items.push(item);
                }

                const key = `ol-${blockIdx++}`;
                nodes.push(
                    <ol
                        key={key}
                        className="my-4 max-w-[74ch] list-none space-y-2.5 pl-0 text-[14.5px] leading-[1.7] text-[var(--text-secondary)]"
                    >
                        {items.map((it, li) => (
                            <li key={li} className="flex items-start gap-2.5">
                                <span className="mt-[2px] inline-flex min-w-[22px] shrink-0 justify-end font-mono text-[12px] font-semibold tabular-nums text-[var(--accent)]/85">
                                    {it.num}.
                                </span>
                                <div className="min-w-0 flex-1 space-y-2">
                                    <div className="text-pretty">
                                        {renderInline(it.text, onNavigatePage, `${key}-${li}`)}
                                    </div>
                                    {it.subBlocks.map((sub, si) => {
                                        if (sub.kind === "code") {
                                            return (
                                                <CodeBlock
                                                    key={`${key}-${li}-c-${si}`}
                                                    code={sub.code}
                                                    lang={sub.lang}
                                                    compact
                                                />
                                            );
                                        }
                                        if (sub.kind === "bullets") {
                                            return (
                                                <ul
                                                    key={`${key}-${li}-b-${si}`}
                                                    className="list-none space-y-1.5 pl-1 text-[14px] leading-[1.65]"
                                                >
                                                    {sub.items.map((subText, sbi) => (
                                                        <li key={sbi} className="flex items-start gap-2">
                                                            <span
                                                                aria-hidden="true"
                                                                className="mt-[10px] h-1 w-1 shrink-0 rounded-full bg-[var(--text-muted)]/75"
                                                            />
                                                            <span className="min-w-0 flex-1 text-pretty">
                                                                {renderInline(
                                                                    subText,
                                                                    onNavigatePage,
                                                                    `${key}-${li}-b-${si}-${sbi}`,
                                                                )}
                                                            </span>
                                                        </li>
                                                    ))}
                                                </ul>
                                            );
                                        }
                                        return (
                                            <p key={`${key}-${li}-t-${si}`} className="m-0 text-pretty">
                                                {renderInline(
                                                    sub.text,
                                                    onNavigatePage,
                                                    `${key}-${li}-t-${si}`,
                                                )}
                                            </p>
                                        );
                                    })}
                                </div>
                            </li>
                        ))}
                    </ol>,
                );
                continue;
            }

            // Paragraph (stops cleanly before tables, headings, lists, fences, quotes, or rules)
            const paraLines: string[] = [];
            while (
                i < lines.length &&
                (lines[i] ?? "").trim().length > 0 &&
                !(lines[i] ?? "").trim().startsWith("#") &&
                !(lines[i] ?? "").trim().startsWith("```") &&
                !(lines[i] ?? "").trim().startsWith("~~~") &&
                !(lines[i] ?? "").trim().startsWith(">") &&
                !/^\s*[-*+]\s+/.test(lines[i] ?? "") &&
                !/^\s*\d+\.\s+/.test(lines[i] ?? "") &&
                !/^([-*_])\1{2,}$/.test((lines[i] ?? "").trim()) &&
                !isTableStart(lines, i)
            ) {
                paraLines.push(lines[i] ?? "");
                i += 1;
            }
            const key = `p-${blockIdx++}`;
            nodes.push(
                <p
                    key={key}
                    className="my-3.5 max-w-[74ch] text-pretty text-[14.5px] leading-[1.76] text-[var(--text-secondary)]"
                >
                    {renderInline(paraLines.join(" "), onNavigatePage, key)}
                </p>,
            );
        }

        return nodes;
    }, [markdown, pageTitle, onNavigatePage]);

    return <div className="min-w-0">{blocks}</div>;
}
