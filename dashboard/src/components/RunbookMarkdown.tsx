import { useMemo, useState, type ReactNode } from "react";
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

/** Strips inline Markdown punctuation (backticks, bold/italic markers) for clean TOC labels. */
export function cleanHeadingLabel(raw: string): string {
    return raw
        .replace(/`([^`]+)`/g, "$1")
        .replace(/\*\*([^*]+)\*\*/g, "$1")
        .replace(/\*([^*]+)\*/g, "$1")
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
    const trimmed = line.trim();
    if (trimmed.startsWith("#") || trimmed.startsWith("//") || (lang === "sql" && trimmed.startsWith("--"))) {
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

function CodeBlock({ code, lang }: { code: string; lang: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = () => {
        void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
        });
    };

    const lines = code.replace(/\n$/, "").split("\n");

    return (
        <div className="my-5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)]">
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

function renderInline(
    text: string,
    onNavigatePage: (target: string, anchor?: string) => void,
    keyPrefix = "in",
): ReactNode[] {
    const out: ReactNode[] = [];
    // Matches: ![alt](src), [label](href), `code`, **bold**, ~~strike~~, *italic*, bare https:// URLs
    const regex =
        /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*|(https?:\/\/[^\s<>()]+[^\s<>().,;:!?"'])/g;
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
                        {renderInline(label, onNavigatePage, `${k}-lbl`)}
                    </button>,
                );
            } else if (href.startsWith("#")) {
                out.push(
                    <a
                        key={k}
                        href={href}
                        className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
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
                        className="inline-flex items-center gap-1 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
                    >
                        <FileText className="h-3.5 w-3.5 shrink-0" />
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
                        className="inline-flex items-center gap-1 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-[3px] hover:decoration-[var(--accent)]"
                    >
                        <span>{renderInline(label, onNavigatePage, `${k}-ext`)}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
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
            out.push(
                <code
                    key={k}
                    className="rounded-md border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/80 px-1.5 py-[1px] font-mono text-[0.87em] font-medium text-[var(--text-primary)]"
                >
                    {m[5]}
                </code>,
            );
        } else if (m[6] !== undefined) {
            out.push(
                <strong key={k} className="font-semibold text-[var(--text-primary)]">
                    {renderInline(m[6], onNavigatePage, `${k}-b`)}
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
                    {renderInline(m[8], onNavigatePage, `${k}-i`)}
                </em>,
            );
        } else if (m[9] !== undefined) {
            const url = m[9];
            const displayUrl = url.replace(/^https?:\/\//, "");
            out.push(
                <a
                    key={k}
                    href={url}
                    target="_blank"
                    rel="noreferrer"
                    className="inline-flex items-center gap-1 font-mono text-[0.88em] font-medium text-[var(--accent)] underline decoration-[var(--accent)]/35 underline-offset-[3px] transition hover:decoration-[var(--accent)]"
                >
                    <span>{displayUrl}</span>
                    <ExternalLink className="h-3 w-3 shrink-0 opacity-70" />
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
            className={`my-5 rounded-xl border ${cfg.border} ${cfg.bg} px-4 py-3.5 text-[13.5px] leading-[1.65]`}
        >
            <div
                className={`mb-1.5 flex items-center gap-1.5 text-[11.5px] font-bold uppercase tracking-[0.08em] ${cfg.ink}`}
            >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{customLabel || cfg.label}</span>
            </div>
            <div className="space-y-1.5 text-[var(--text-primary)]">
                {lines.map((l, i) => (
                    <p key={i} className="m-0">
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

            // Horizontal rule — skip redundant `---` directly before an `## H2` (since H2 has its own clean chapter divider)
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
                        ? "mt-2 mb-5 scroll-mt-24 border-b border-[var(--border-subtle)]/70 pb-3 text-[24px] font-bold tracking-tight text-[var(--text-primary)]"
                        : level === 2
                          ? "mt-10 mb-4 scroll-mt-24 border-b border-[var(--border-subtle)]/55 pb-2.5 text-[19px] font-semibold tracking-tight text-[var(--text-primary)] first:mt-0"
                          : level === 3
                            ? "mt-7 mb-2.5 scroll-mt-24 text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)]"
                            : "mt-5 mb-2 scroll-mt-24 text-[13px] font-semibold uppercase tracking-[0.06em] text-[var(--text-secondary)]";

                const inner = (
                    <span className="group inline-flex items-center gap-2">
                        <span>{renderInline(text, onNavigatePage, key)}</span>
                        <a
                            href={`#${id}`}
                            aria-label={`Copy anchor to ${cleanHeadingLabel(text)}`}
                            className="text-[var(--text-muted)] opacity-0 transition group-hover:opacity-75 hover:text-[var(--accent)]"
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

            // GFM Table (breathes to full article width so multi-column VLAN/port maps stay crisp!)
            if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparator(lines[i + 1] ?? "")) {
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
                    <div
                        key={key}
                        className="my-5 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45"
                    >
                        <table className="w-full border-collapse text-[13px] leading-[1.55]">
                            <thead>
                                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/75">
                                    {headers.map((h, ci) => (
                                        <th
                                            key={ci}
                                            className={`whitespace-nowrap px-3.5 py-2.5 text-[11px] font-semibold uppercase tracking-[0.07em] text-[var(--text-muted)] ${alignments[ci] ?? "text-left"}`}
                                        >
                                            {renderInline(h, onNavigatePage, `${key}-th-${ci}`)}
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
                                            const isShortToken =
                                                rawCell.length <= 22 &&
                                                (/^`[^`]+`$/.test(rawCell) ||
                                                    /^\d{1,3}(?:\.\d{1,3}){3}/.test(rawCell));
                                            return (
                                                <td
                                                    key={ci}
                                                    className={`px-3.5 py-2.5 align-top text-[var(--text-secondary)] ${
                                                        isShortToken ? "whitespace-nowrap" : ""
                                                    } ${alignments[ci] ?? "text-left"}`}
                                                >
                                                    {renderInline(
                                                        rawCell,
                                                        onNavigatePage,
                                                        `${key}-td-${ri}-${ci}`,
                                                    )}
                                                </td>
                                            );
                                        })}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>,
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
                            className="my-5 max-w-[72ch] space-y-1.5 rounded-r-xl border-l-2 border-[var(--accent)] bg-[var(--bg-subtle)]/40 py-3 pr-4 pl-4 text-[14px] leading-[1.7] text-[var(--text-secondary)]"
                        >
                            {quoteLines.map((ql, qi) => (
                                <p key={qi} className="m-0">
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
                        className={`my-3.5 max-w-[72ch] space-y-2 text-[14.5px] leading-[1.7] text-[var(--text-secondary)] ${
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
                                        className={`min-w-0 flex-1 ${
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

            // Ordered List
            if (/^\d+\.\s+/.test(trimmed)) {
                const items: Array<{ num: string; text: string }> = [];
                while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i] ?? "")) {
                    const match = /^\s*(\d+)\.\s+(.*)$/.exec(lines[i] ?? "");
                    if (match) {
                        items.push({ num: match[1] ?? "1", text: match[2] ?? "" });
                    }
                    i += 1;
                }
                const key = `ol-${blockIdx++}`;
                nodes.push(
                    <ol
                        key={key}
                        className="my-3.5 max-w-[72ch] list-none space-y-2 pl-0 text-[14.5px] leading-[1.7] text-[var(--text-secondary)]"
                    >
                        {items.map((it, li) => (
                            <li key={li} className="flex items-start gap-2.5">
                                <span className="mt-[2px] inline-flex min-w-[22px] shrink-0 justify-end font-mono text-[12px] font-semibold tabular-nums text-[var(--accent)]/85">
                                    {it.num}.
                                </span>
                                <span className="min-w-0 flex-1">
                                    {renderInline(it.text, onNavigatePage, `${key}-${li}`)}
                                </span>
                            </li>
                        ))}
                    </ol>,
                );
                continue;
            }

            // Paragraph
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
                !/^([-*_])\1{2,}$/.test((lines[i] ?? "").trim())
            ) {
                paraLines.push(lines[i] ?? "");
                i += 1;
            }
            const key = `p-${blockIdx++}`;
            nodes.push(
                <p
                    key={key}
                    className="my-3.5 max-w-[72ch] text-[14.5px] leading-[1.76] text-[var(--text-secondary)]"
                >
                    {renderInline(paraLines.join(" "), onNavigatePage, key)}
                </p>,
            );
        }

        return nodes;
    }, [markdown, pageTitle, onNavigatePage]);

    return <div className="min-w-0 break-words">{blocks}</div>;
}
