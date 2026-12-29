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

    // Lightweight token pass using Sentinel semantic syntax tokens (no unsafe HTML)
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
            cls = "text-[var(--syntax-keyword)] font-medium";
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
        <div className="my-4 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 px-3 py-1.5">
                <span className="font-mono text-[11px] font-medium uppercase tracking-wider text-[var(--text-muted)]">
                    {lang || "text"}
                </span>
                <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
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
            <pre className="overflow-x-auto p-3.5 font-mono text-[12.5px] leading-[1.6] text-[var(--text-primary)]">
                <code>
                    {lines.map((line, idx) => (
                        <div key={idx} className="min-h-[1.2em]">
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
    // Matches: ![alt](src), [label](href), `code`, **bold**, ~~strike~~, *italic*
    const regex =
        /!\[([^\]]*)\]\(([^)\s]+)\)|\[([^\]]+)\]\(([^)\s]+)\)|`([^`]+)`|\*\*([^*]+)\*\*|~~([^~]+)~~|\*([^*]+)\*/g;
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
                        className="my-3 block overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                        <img
                            src={safeSrc}
                            alt={alt}
                            loading="lazy"
                            className="max-h-[480px] w-full object-contain bg-[var(--bg-canvas)]/50"
                        />
                        {alt && alt !== "Runbook attachment" && (
                            <figcaption className="border-t border-[var(--border-subtle)]/70 px-3 py-1.5 text-[11.5px] text-[var(--text-muted)]">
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
                        className="inline cursor-pointer font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 transition hover:decoration-[var(--accent)]"
                    >
                        {label}
                    </button>,
                );
            } else if (href.startsWith("#")) {
                out.push(
                    <a
                        key={k}
                        href={href}
                        className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 hover:decoration-[var(--accent)]"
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
                        className="inline-flex items-center gap-1 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 hover:decoration-[var(--accent)]"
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
                        className="inline-flex items-center gap-0.5 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 hover:decoration-[var(--accent)]"
                    >
                        <span>{label}</span>
                        <ExternalLink className="h-3 w-3 shrink-0 opacity-75" />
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
                    className="rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/85 px-1.5 py-0.5 font-mono text-[12px] text-[var(--accent)]"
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
                    {m[8]}
                </em>,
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
): ReactNode {
    const meta: Record<
        CalloutKind,
        { label: string; border: string; bg: string; ink: string; Icon: typeof Info }
    > = {
        NOTE: {
            label: "Note",
            border: "border-[var(--status-info)]/45",
            bg: "bg-[var(--status-info-bg)]",
            ink: "text-[var(--status-info)]",
            Icon: Info,
        },
        TIP: {
            label: "Tip",
            border: "border-[var(--status-ok)]/45",
            bg: "bg-[var(--status-ok-bg)]",
            ink: "text-[var(--status-ok)]",
            Icon: Lightbulb,
        },
        IMPORTANT: {
            label: "Important",
            border: "border-[var(--accent)]/45",
            bg: "bg-[var(--accent-soft)]",
            ink: "text-[var(--accent)]",
            Icon: Info,
        },
        WARNING: {
            label: "Warning",
            border: "border-[var(--status-warn)]/45",
            bg: "bg-[var(--status-warn-bg)]",
            ink: "text-[var(--status-warn)]",
            Icon: AlertTriangle,
        },
        CAUTION: {
            label: "Caution",
            border: "border-[var(--status-err)]/45",
            bg: "bg-[var(--status-err-bg)]",
            ink: "text-[var(--status-err)]",
            Icon: ShieldAlert,
        },
    };
    const cfg = meta[kind];
    const Icon = cfg.Icon;
    return (
        <div
            key={key}
            className={`my-4 rounded-xl border ${cfg.border} ${cfg.bg} px-4 py-3 text-[13.5px] leading-relaxed`}
        >
            <div
                className={`mb-1 flex items-center gap-1.5 text-[12px] font-bold uppercase tracking-wider ${cfg.ink}`}
            >
                <Icon className="h-3.5 w-3.5" />
                <span>{cfg.label}</span>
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

export function RunbookMarkdown({
    markdown,
    onNavigatePage,
}: {
    markdown: string;
    onNavigatePage: (target: string, anchor?: string) => void;
}) {
    const blocks = useMemo(() => {
        const lines = markdown.replace(/\r\n/g, "\n").split("\n");
        const nodes: ReactNode[] = [];
        const seenHeadings = new Map<string, number>();

        let i = 0;
        let blockIdx = 0;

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

            // Horizontal rule
            if (/^([-*_])\1{2,}$/.test(trimmed)) {
                nodes.push(
                    <hr
                        key={`hr-${blockIdx++}`}
                        className="my-6 border-0 border-t border-[var(--border-subtle)]"
                    />,
                );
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
                const key = `h-${blockIdx++}`;

                const cls =
                    level === 1
                        ? "mt-2 mb-4 scroll-mt-20 border-b border-[var(--border-subtle)]/75 pb-2.5 text-[24px] font-bold tracking-tight text-[var(--text-primary)]"
                        : level === 2
                          ? "mt-7 mb-3 scroll-mt-20 text-[18px] font-semibold tracking-tight text-[var(--text-primary)]"
                          : level === 3
                            ? "mt-5 mb-2 scroll-mt-20 text-[15px] font-semibold text-[var(--text-primary)]"
                            : "mt-4 mb-1.5 scroll-mt-20 text-[13.5px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]";

                const inner = (
                    <span className="group inline-flex items-center gap-1.5">
                        <span>{renderInline(text, onNavigatePage, key)}</span>
                        <a
                            href={`#${id}`}
                            aria-label={`Link to ${text}`}
                            className="text-[var(--text-muted)] opacity-0 transition group-hover:opacity-80 hover:text-[var(--accent)]"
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
                        className="my-4 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                    >
                        <table className="w-full border-collapse text-[13px]">
                            <thead>
                                <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65">
                                    {headers.map((h, ci) => (
                                        <th
                                            key={ci}
                                            className={`px-3 py-2 text-[11.5px] font-semibold uppercase tracking-wider text-[var(--text-secondary)] ${alignments[ci] ?? "text-left"}`}
                                        >
                                            {renderInline(h, onNavigatePage, `${key}-th-${ci}`)}
                                        </th>
                                    ))}
                                </tr>
                            </thead>
                            <tbody className="divide-y divide-[var(--border-subtle)]/65">
                                {rows.map((row, ri) => (
                                    <tr key={ri} className="transition-colors hover:bg-[var(--bg-subtle)]/35">
                                        {headers.map((_, ci) => (
                                            <td
                                                key={ci}
                                                className={`px-3 py-2 align-top text-[var(--text-primary)] ${alignments[ci] ?? "text-left"}`}
                                            >
                                                {renderInline(
                                                    row[ci] ?? "",
                                                    onNavigatePage,
                                                    `${key}-td-${ri}-${ci}`,
                                                )}
                                            </td>
                                        ))}
                                    </tr>
                                ))}
                            </tbody>
                        </table>
                    </div>,
                );
                continue;
            }

            // Blockquote / GitHub Callout
            if (trimmed.startsWith(">")) {
                const quoteLines: string[] = [];
                while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
                    quoteLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
                    i += 1;
                }
                const first = quoteLines[0] ?? "";
                const calloutMatch = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(first);
                const key = `bq-${blockIdx++}`;
                if (calloutMatch) {
                    const kind = (calloutMatch[1] ?? "NOTE").toUpperCase() as CalloutKind;
                    const restFirst = calloutMatch[2]?.trim();
                    const content = [
                        ...(restFirst ? [restFirst] : []),
                        ...quoteLines.slice(1).filter((l) => l.trim().length > 0),
                    ];
                    nodes.push(renderCallout(kind, content, onNavigatePage, key));
                } else {
                    nodes.push(
                        <blockquote
                            key={key}
                            className="my-4 space-y-1.5 border-l-3 border-[var(--accent)]/70 bg-[var(--bg-subtle)]/40 py-2.5 pr-4 pl-4 text-[13.5px] leading-relaxed text-[var(--text-secondary)]"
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

            // Unordered / Task List
            if (/^[-*+]\s+/.test(trimmed)) {
                const items: Array<{ checked: boolean | null; text: string }> = [];
                while (i < lines.length && /^[-*+]\s+/.test((lines[i] ?? "").trim())) {
                    const rawItem = (lines[i] ?? "").trim().replace(/^[-*+]\s+/, "");
                    const taskMatch = /^\[( |x|X)\]\s+(.*)$/.exec(rawItem);
                    if (taskMatch) {
                        items.push({
                            checked: (taskMatch[1] ?? "").toLowerCase() === "x",
                            text: taskMatch[2] ?? "",
                        });
                    } else {
                        items.push({ checked: null, text: rawItem });
                    }
                    i += 1;
                }
                const key = `ul-${blockIdx++}`;
                const hasTasks = items.some((it) => it.checked !== null);
                nodes.push(
                    <ul
                        key={key}
                        className={`my-3 space-y-1.5 text-[14px] leading-[1.68] text-[var(--text-secondary)] ${
                            hasTasks ? "list-none pl-1" : "list-disc pl-5"
                        }`}
                    >
                        {items.map((it, li) => (
                            <li key={li} className="pl-0.5">
                                {it.checked !== null ? (
                                    <span className="inline-flex items-start gap-2">
                                        <span
                                            aria-hidden="true"
                                            className={`mt-1 inline-flex h-4 w-4 shrink-0 items-center justify-center rounded border text-[10px] ${
                                                it.checked
                                                    ? "border-[var(--status-ok)] bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : "border-[var(--border-strong)] bg-[var(--bg-surface)]"
                                            }`}
                                        >
                                            {it.checked ? <Check className="h-3 w-3" /> : null}
                                        </span>
                                        <span
                                            className={
                                                it.checked ? "text-[var(--text-muted)] line-through" : ""
                                            }
                                        >
                                            {renderInline(it.text, onNavigatePage, `${key}-${li}`)}
                                        </span>
                                    </span>
                                ) : (
                                    renderInline(it.text, onNavigatePage, `${key}-${li}`)
                                )}
                            </li>
                        ))}
                    </ul>,
                );
                continue;
            }

            // Ordered List
            if (/^\d+\.\s+/.test(trimmed)) {
                const items: string[] = [];
                while (i < lines.length && /^\d+\.\s+/.test((lines[i] ?? "").trim())) {
                    items.push((lines[i] ?? "").trim().replace(/^\d+\.\s+/, ""));
                    i += 1;
                }
                const key = `ol-${blockIdx++}`;
                nodes.push(
                    <ol
                        key={key}
                        className="my-3 list-decimal space-y-1.5 pl-5 text-[14px] leading-[1.68] text-[var(--text-secondary)]"
                    >
                        {items.map((it, li) => (
                            <li key={li} className="pl-0.5">
                                {renderInline(it, onNavigatePage, `${key}-${li}`)}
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
                !/^[-*+]\s+/.test((lines[i] ?? "").trim()) &&
                !/^\d+\.\s+/.test((lines[i] ?? "").trim()) &&
                !/^([-*_])\1{2,}$/.test((lines[i] ?? "").trim())
            ) {
                paraLines.push(lines[i] ?? "");
                i += 1;
            }
            const key = `p-${blockIdx++}`;
            nodes.push(
                <p key={key} className="my-3 text-[14.5px] leading-[1.72] text-[var(--text-secondary)]">
                    {renderInline(paraLines.join(" "), onNavigatePage, key)}
                </p>,
            );
        }

        return nodes;
    }, [markdown, onNavigatePage]);

    return <div className="min-w-0 break-words">{blocks}</div>;
}
