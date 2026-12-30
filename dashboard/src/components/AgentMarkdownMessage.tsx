import { useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import { Check, Copy } from "lucide-react";

function CodeBlock({ lang, code }: { lang: string; code: string }) {
    const [copied, setCopied] = useState(false);

    const handleCopy = () => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        });
    };

    return (
        <div className="my-2 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)]">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/60 px-3 py-1.5">
                <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    {lang || "code"}
                </span>
                <button
                    type="button"
                    onClick={handleCopy}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                >
                    {copied ? (
                        <>
                            <Check className="h-3 w-3 text-[var(--status-ok)]" />
                            <span>Copied</span>
                        </>
                    ) : (
                        <>
                            <Copy className="h-3 w-3" />
                            <span>Copy</span>
                        </>
                    )}
                </button>
            </div>
            <pre className="overflow-x-auto p-3 font-mono text-[12px] leading-relaxed text-[var(--text-primary)]">
                <code>{code}</code>
            </pre>
        </div>
    );
}

function renderInline(raw: string): ReactNode[] {
    const out: ReactNode[] = [];
    const rx = /`([^`]+)`|\[([^\]]+)\]\(([^)\s]+)\)|\*\*((?:(?!\*\*).)+?)\*\*|\*([^*\n]+?)\*/g;
    let last = 0;
    let m: RegExpExecArray | null = rx.exec(raw);
    let idx = 0;

    while (m !== null) {
        if (m.index > last) out.push(raw.slice(last, m.index));

        if (m[1] !== undefined) {
            out.push(
                <code
                    key={`c-${idx++}`}
                    className="rounded-md border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/85 px-1.5 py-0.5 font-mono text-[0.86em] text-[var(--accent)]"
                >
                    {m[1]}
                </code>,
            );
        } else if (m[2] !== undefined && m[3] !== undefined) {
            const label = m[2];
            const href = m[3];
            if (href.startsWith("/")) {
                out.push(
                    <Link
                        key={`l-${idx++}`}
                        to={href as never}
                        className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 transition hover:decoration-[var(--accent)]"
                    >
                        {label}
                    </Link>,
                );
            } else if (/^https?:\/\//i.test(href)) {
                out.push(
                    <a
                        key={`a-${idx++}`}
                        href={href}
                        target="_blank"
                        rel="noreferrer"
                        className="font-medium text-[var(--accent)] underline decoration-[var(--accent)]/40 underline-offset-2 transition hover:decoration-[var(--accent)]"
                    >
                        {label}
                    </a>,
                );
            } else {
                out.push(<span key={`t-${idx++}`}>{label}</span>);
            }
        } else if (m[4] !== undefined) {
            out.push(
                <strong key={`b-${idx++}`} className="font-semibold text-[var(--text-primary)]">
                    {m[4]}
                </strong>,
            );
        } else if (m[5] !== undefined) {
            out.push(
                <em key={`i-${idx++}`} className="italic text-[var(--text-secondary)]">
                    {m[5]}
                </em>,
            );
        }

        last = m.index + m[0].length;
        m = rx.exec(raw);
    }

    if (last < raw.length) out.push(raw.slice(last));
    return out;
}

type Block =
    | { kind: "code"; lang: string; code: string }
    | { kind: "heading"; level: number; text: string }
    | { kind: "table"; headers: string[]; rows: string[][] }
    | { kind: "quote"; lines: string[] }
    | { kind: "ul"; items: string[] }
    | { kind: "ol"; items: Array<{ num: string; text: string }> }
    | { kind: "paragraph"; text: string };

function splitTableCells(line: string): string[] {
    return line
        .trim()
        .replace(/^\|/, "")
        .replace(/\|$/, "")
        .split("|")
        .map((c) => c.trim());
}

function isTableSeparatorRow(line: string): boolean {
    const trimmed = line.trim();
    if (!trimmed.includes("|") || !trimmed.includes("-")) return false;
    const cells = splitTableCells(trimmed);
    return cells.length > 0 && cells.every((c) => /^:?-{2,}:?$/.test(c));
}

function parseMarkdownBlocks(raw: string): Block[] {
    const lines = raw.replace(/\r\n/g, "\n").split("\n");
    const blocks: Block[] = [];
    let i = 0;

    while (i < lines.length) {
        const line = lines[i] ?? "";
        const trimmed = line.trim();

        if (!trimmed) {
            i++;
            continue;
        }

        // Fenced code block
        if (trimmed.startsWith("```")) {
            const lang = trimmed.slice(3).trim();
            const codeLines: string[] = [];
            i++;
            while (i < lines.length && !(lines[i] ?? "").trim().startsWith("```")) {
                codeLines.push(lines[i] ?? "");
                i++;
            }
            if (i < lines.length) i++;
            blocks.push({ kind: "code", lang, code: codeLines.join("\n") });
            continue;
        }

        // Heading
        const hMatch = /^(#{1,4})\s+(.+?)\s*#*$/.exec(trimmed);
        if (hMatch) {
            blocks.push({
                kind: "heading",
                level: hMatch[1]?.length ?? 3,
                text: hMatch[2] ?? "",
            });
            i++;
            continue;
        }

        // GFM Markdown Table
        if (trimmed.includes("|") && i + 1 < lines.length && isTableSeparatorRow(lines[i + 1] ?? "")) {
            const headers = splitTableCells(trimmed);
            i += 2;
            const rows: string[][] = [];
            while (i < lines.length) {
                const rowLine = (lines[i] ?? "").trim();
                if (!rowLine || !rowLine.includes("|")) break;
                rows.push(splitTableCells(rowLine));
                i++;
            }
            blocks.push({ kind: "table", headers, rows });
            continue;
        }

        // Blockquote
        if (trimmed.startsWith(">")) {
            const qLines: string[] = [];
            while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
                qLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
                i++;
            }
            blocks.push({ kind: "quote", lines: qLines });
            continue;
        }

        // Unordered list
        if (/^[-*•]\s+/.test(trimmed)) {
            const items: string[] = [];
            while (i < lines.length) {
                const t = (lines[i] ?? "").trim();
                const m = /^[-*•]\s+(.*)$/.exec(t);
                if (!m) break;
                items.push(m[1] ?? "");
                i++;
            }
            blocks.push({ kind: "ul", items });
            continue;
        }

        // Ordered list
        if (/^\d+\.\s+/.test(trimmed)) {
            const items: Array<{ num: string; text: string }> = [];
            while (i < lines.length) {
                const t = (lines[i] ?? "").trim();
                const m = /^(\d+)\.\s+(.*)$/.exec(t);
                if (!m) break;
                items.push({ num: m[1] ?? "1", text: m[2] ?? "" });
                i++;
            }
            blocks.push({ kind: "ol", items });
            continue;
        }

        // Horizontal rule
        if (/^[-*_]{3,}$/.test(trimmed)) {
            i++;
            continue;
        }

        // Paragraph (merge contiguous plain lines)
        const paraLines: string[] = [trimmed];
        i++;
        while (i < lines.length) {
            const next = (lines[i] ?? "").trim();
            if (
                !next ||
                next.startsWith("```") ||
                /^(#{1,4})\s+/.test(next) ||
                next.startsWith(">") ||
                /^[-*•]\s+/.test(next) ||
                /^\d+\.\s+/.test(next) ||
                /^[-*_]{3,}$/.test(next)
            ) {
                break;
            }
            paraLines.push(next);
            i++;
        }
        blocks.push({ kind: "paragraph", text: paraLines.join(" ") });
    }

    return blocks;
}

/**
 * Shared clean Markdown renderer across Sentinel's AssistantPage, DesktopAiChatDock,
 * and HomeAgentInlineBar. Supports headings, lists, blockquotes, fenced code blocks with
 * 1-click Copy, inline code, and clickable `/runbook/...` links.
 */
export function AgentMarkdownMessage({ text, compact = false }: { text: string; compact?: boolean }) {
    const blocks = parseMarkdownBlocks(text);
    const bodyTextClass = compact
        ? "space-y-2 text-[13px] leading-[1.58] text-[var(--text-primary)]"
        : "space-y-2.5 text-[15px] leading-[1.6] text-[var(--text-primary)] sm:text-[14px]";

    return (
        <div className={`${bodyTextClass} min-w-0 break-words`}>
            {blocks.map((b, idx) => {
                if (b.kind === "code") {
                    return <CodeBlock key={idx} lang={b.lang} code={b.code} />;
                }
                if (b.kind === "table") {
                    return (
                        <div
                            key={idx}
                            className="my-2 overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                        >
                            <table className="w-full border-collapse text-left text-[12px]">
                                <thead>
                                    <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70">
                                        {b.headers.map((h, hi) => (
                                            <th
                                                key={hi}
                                                className="px-3 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]"
                                            >
                                                {renderInline(h)}
                                            </th>
                                        ))}
                                    </tr>
                                </thead>
                                <tbody className="divide-y divide-[var(--border-subtle)]/65">
                                    {b.rows.map((row, ri) => (
                                        <tr
                                            key={ri}
                                            className="transition-colors hover:bg-[var(--bg-hover)]/40"
                                        >
                                            {b.headers.map((_, ci) => (
                                                <td
                                                    key={ci}
                                                    className="px-3 py-2 align-top tabular-nums text-[var(--text-secondary)]"
                                                >
                                                    {renderInline(row[ci] ?? "")}
                                                </td>
                                            ))}
                                        </tr>
                                    ))}
                                </tbody>
                            </table>
                        </div>
                    );
                }
                if (b.kind === "heading") {
                    const cls =
                        b.level <= 2
                            ? compact
                                ? "pt-1 text-[13.5px] font-bold tracking-tight text-[var(--text-primary)]"
                                : "pt-1.5 text-[15.5px] font-bold tracking-tight text-[var(--text-primary)]"
                            : compact
                              ? "pt-0.5 text-[13px] font-semibold text-[var(--text-primary)]"
                              : "pt-1 text-[14px] font-semibold text-[var(--text-primary)]";
                    return (
                        <div key={idx} className={cls}>
                            {renderInline(b.text)}
                        </div>
                    );
                }
                if (b.kind === "quote") {
                    return (
                        <blockquote
                            key={idx}
                            className="border-l-2 border-[var(--accent)]/60 pl-3 text-[var(--text-secondary)] italic"
                        >
                            {b.lines.map((ql, qi) => (
                                <p key={qi} className="m-0">
                                    {renderInline(ql)}
                                </p>
                            ))}
                        </blockquote>
                    );
                }
                if (b.kind === "ul") {
                    return (
                        <ul key={idx} className="m-0 list-none space-y-1.5 pl-0">
                            {b.items.map((item, ii) => (
                                <li key={ii} className="flex items-start gap-2">
                                    <span
                                        aria-hidden="true"
                                        className="mt-[8px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/85"
                                    />
                                    <span className="min-w-0 flex-1">{renderInline(item)}</span>
                                </li>
                            ))}
                        </ul>
                    );
                }
                if (b.kind === "ol") {
                    return (
                        <ol key={idx} className="m-0 list-none space-y-1.5 pl-0">
                            {b.items.map((item, ii) => (
                                <li key={ii} className="flex items-start gap-2">
                                    <span className="shrink-0 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--accent)]">
                                        {item.num}.
                                    </span>
                                    <span className="min-w-0 flex-1">{renderInline(item.text)}</span>
                                </li>
                            ))}
                        </ol>
                    );
                }
                return (
                    <p key={idx} className="m-0">
                        {renderInline(b.text)}
                    </p>
                );
            })}
        </div>
    );
}
