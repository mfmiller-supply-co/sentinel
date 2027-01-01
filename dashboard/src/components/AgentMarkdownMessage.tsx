import { memo, useMemo, useState, type ReactNode } from "react";
import { Link } from "@tanstack/react-router";
import {
    AlertTriangle,
    Check,
    CheckSquare,
    Copy,
    ExternalLink,
    Info,
    Lightbulb,
    ShieldAlert,
    Square,
    WrapText,
} from "lucide-react";
import { HapticTapButton } from "./ui";

const CODE_KEYWORDS = new Set([
    // Rust / TS / JS / Python / Go
    "fn",
    "pub",
    "let",
    "mut",
    "const",
    "var",
    "async",
    "await",
    "return",
    "if",
    "else",
    "match",
    "for",
    "in",
    "while",
    "loop",
    "break",
    "continue",
    "struct",
    "enum",
    "impl",
    "trait",
    "type",
    "use",
    "mod",
    "crate",
    "self",
    "super",
    "where",
    "import",
    "export",
    "from",
    "default",
    "function",
    "class",
    "interface",
    "extends",
    "implements",
    "new",
    "try",
    "catch",
    "finally",
    "throw",
    "def",
    "lambda",
    "pass",
    "with",
    "as",
    "yield",
    "true",
    "false",
    "null",
    "nil",
    "None",
    "True",
    "False",
    "undefined",
    // Shell / Ops / Nginx / SQL
    "sudo",
    "systemctl",
    "journalctl",
    "nginx",
    "ssh",
    "curl",
    "cat",
    "grep",
    "rg",
    "sed",
    "awk",
    "mkdir",
    "chmod",
    "chown",
    "apt",
    "docker",
    "tailscale",
    "sysctl",
    "zfs",
    "mount",
    "umount",
    "sqlite3",
    "git",
    "cargo",
    "pnpm",
    "npm",
    "then",
    "fi",
    "do",
    "done",
    "server",
    "location",
    "listen",
    "allow",
    "deny",
    "proxy_pass",
    "proxy_set_header",
    "SELECT",
    "FROM",
    "WHERE",
    "INSERT",
    "INTO",
    "UPDATE",
    "DELETE",
    "CREATE",
    "TABLE",
    "ORDER",
    "GROUP",
    "BY",
    "LIMIT",
    "JOIN",
    "LEFT",
    "ON",
    "AND",
    "OR",
    "NOT",
    "AS",
]);

function normalizeLang(raw: string): string {
    const clean = raw.trim().toLowerCase();
    if (!clean) return "code";
    const aliases: Record<string, string> = {
        rs: "rust",
        ts: "typescript",
        tsx: "tsx",
        js: "javascript",
        jsx: "jsx",
        sh: "bash",
        shell: "bash",
        zsh: "bash",
        yml: "yaml",
        py: "python",
        conf: "nginx",
        md: "markdown",
        txt: "text",
        plain: "text",
        plaintext: "text",
        patch: "diff",
    };
    return aliases[clean] ?? clean;
}

function highlightMarkdownCodeLine(line: string): ReactNode {
    const trimmed = line.trim();
    if (/^(?:`{3,}|~{3,})/.test(trimmed)) {
        return <span className="text-[var(--syntax-comment)]">{line}</span>;
    }
    if (/^#{1,6}\s/.test(trimmed)) {
        return <span className="font-semibold text-[var(--syntax-type)]">{line}</span>;
    }
    if (trimmed.startsWith(">")) {
        return <span className="italic text-[var(--syntax-comment)]">{line}</span>;
    }
    const rx = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\)|^(\s*(?:[-*+]|\d+\.)\s+))/g;
    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null = rx.exec(line);
    let idx = 0;
    while (m !== null) {
        if (m.index > last) {
            parts.push(<span key={`mp-${idx++}`}>{line.slice(last, m.index)}</span>);
        }
        const tok = m[0];
        if (m[2] !== undefined) {
            parts.push(
                <span key={`ml-${idx++}`} className="font-semibold text-[var(--syntax-number)]">
                    {tok}
                </span>,
            );
        } else if (tok.startsWith("`")) {
            parts.push(
                <span key={`mc-${idx++}`} className="text-[var(--syntax-string)]">
                    {tok}
                </span>,
            );
        } else if (tok.startsWith("**")) {
            parts.push(
                <span key={`mb-${idx++}`} className="font-semibold text-[var(--text-primary)]">
                    {tok}
                </span>,
            );
        } else if (tok.startsWith("[")) {
            parts.push(
                <span key={`mk-${idx++}`} className="text-[var(--syntax-func)]">
                    {tok}
                </span>,
            );
        } else {
            parts.push(<span key={`mo-${idx++}`}>{tok}</span>);
        }
        last = m.index + tok.length;
        m = rx.exec(line);
    }
    if (last < line.length) {
        parts.push(<span key={`me-${idx}`}>{line.slice(last)}</span>);
    }
    return parts.length > 0 ? parts : line;
}

function highlightLogLine(line: string): ReactNode {
    const rx = /\b(ERROR|ERR|FATAL|CRIT|CRITICAL|WARN|WARNING|INFO|DEBUG|OK)\b/g;
    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null = rx.exec(line);
    let idx = 0;
    while (m !== null) {
        if (m.index > last) parts.push(<span key={`lp-${idx++}`}>{line.slice(last, m.index)}</span>);
        const tok = m[0];
        const cls =
            tok === "ERROR" || tok === "ERR" || tok === "FATAL" || tok === "CRIT" || tok === "CRITICAL"
                ? "font-semibold text-[var(--status-err)]"
                : tok === "WARN" || tok === "WARNING"
                  ? "font-semibold text-[var(--status-warn)]"
                  : tok === "OK"
                    ? "font-semibold text-[var(--status-ok)]"
                    : "text-[var(--syntax-func)]";
        parts.push(
            <span key={`lt-${idx++}`} className={cls}>
                {tok}
            </span>,
        );
        last = m.index + tok.length;
        m = rx.exec(line);
    }
    if (last < line.length) parts.push(<span key={`le-${idx}`}>{line.slice(last)}</span>);
    return parts.length > 0 ? parts : line;
}

function highlightCodeLine(line: string, lang: string): ReactNode {
    const trimmed = line.trim();
    if (!trimmed) return " ";

    if (lang === "diff") {
        if (line.startsWith("+") && !line.startsWith("+++")) {
            return (
                <span className="block -mx-3.5 bg-[var(--status-ok-bg)]/45 px-3.5 text-[var(--status-ok)]">
                    {line}
                </span>
            );
        }
        if (line.startsWith("-") && !line.startsWith("---")) {
            return (
                <span className="block -mx-3.5 bg-[var(--status-err-bg)]/45 px-3.5 text-[var(--status-err)]">
                    {line}
                </span>
            );
        }
        if (line.startsWith("@@") || line.startsWith("+++") || line.startsWith("---")) {
            return <span className="font-semibold text-[var(--accent)]">{line}</span>;
        }
        return <span className="text-[var(--text-secondary)]">{line}</span>;
    }

    if (lang === "markdown") {
        return highlightMarkdownCodeLine(line);
    }

    if (lang === "text" || lang === "output") {
        return line;
    }

    if (lang === "log") {
        return highlightLogLine(line);
    }

    const isHashCommentLang = ![
        "rust",
        "typescript",
        "tsx",
        "javascript",
        "jsx",
        "css",
        "sql",
        "json",
    ].includes(lang);
    if (
        (isHashCommentLang && trimmed.startsWith("#")) ||
        trimmed.startsWith("//") ||
        (lang === "sql" && trimmed.startsWith("--"))
    ) {
        return <span className="italic text-[var(--syntax-comment)]">{line}</span>;
    }

    // YAML / TOML / JSON key highlighting on key: value lines
    if (lang === "yaml" || lang === "toml") {
        const kv = /^(\s*)([A-Za-z0-9_.-]+)(\s*[:=]\s*)(.*)$/.exec(line);
        if (kv) {
            return (
                <>
                    <span>{kv[1]}</span>
                    <span className="font-medium text-[var(--syntax-func)]">{kv[2]}</span>
                    <span className="text-[var(--text-muted)]">{kv[3]}</span>
                    {highlightCodeTokens(kv[4] ?? "", lang)}
                </>
            );
        }
    }

    return highlightCodeTokens(line, lang);
}

function highlightCodeTokens(segment: string, lang: string): ReactNode {
    if (!segment) return null;
    const tokenRx =
        /(\/\/.*$|#[^"'\n]*$|"(?:[^"\\]|\\.)*"(?=\s*:)|"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'|`(?:[^`\\]|\\.)*`|--?[a-zA-Z0-9_-]+|\b[A-Z][A-Za-z0-9_]+\b|\b[a-zA-Z_][a-zA-Z0-9_]*(?=\s*\()|\b\d+(?:\.\d+)*(?:\/\d+)?(?:ms|s|m|h|d|px|rem|%|GB|MB|KiB|GiB)?\b|\b[a-zA-Z_][a-zA-Z0-9_]*\b)/g;

    const parts: ReactNode[] = [];
    let last = 0;
    let m: RegExpExecArray | null = tokenRx.exec(segment);
    let idx = 0;
    const allowHashInline = !["rust", "typescript", "tsx", "javascript", "jsx", "css", "json"].includes(lang);

    while (m !== null) {
        const tok = m[0];
        if (tok.startsWith("#") && !allowHashInline) {
            m = tokenRx.exec(segment);
            continue;
        }
        if (m.index > last) {
            parts.push(<span key={`p-${idx++}`}>{segment.slice(last, m.index)}</span>);
        }

        let cls: string | null = null;
        if (tok.startsWith("//") || (tok.startsWith("#") && allowHashInline)) {
            cls = "italic text-[var(--syntax-comment)]";
        } else if (
            tok.startsWith('"') &&
            segment
                .slice(m.index + tok.length)
                .trimStart()
                .startsWith(":")
        ) {
            cls = "font-medium text-[var(--syntax-func)]";
        } else if (tok.startsWith('"') || tok.startsWith("'") || tok.startsWith("`")) {
            cls = "text-[var(--syntax-string)]";
        } else if (tok.startsWith("-")) {
            cls = "text-[var(--syntax-func)]";
        } else if (/^\d/.test(tok)) {
            cls = "text-[var(--syntax-number)]";
        } else if (CODE_KEYWORDS.has(tok)) {
            cls = "font-medium text-[var(--syntax-keyword)]";
        } else if (/^[A-Z][A-Za-z0-9_]+$/.test(tok)) {
            cls = "text-[var(--syntax-type)]";
        } else if (
            segment
                .slice(m.index + tok.length)
                .trimStart()
                .startsWith("(")
        ) {
            cls = "text-[var(--syntax-func)]";
        }

        parts.push(
            cls ? (
                <span key={`t-${idx++}`} className={cls}>
                    {tok}
                </span>
            ) : (
                <span key={`t-${idx++}`}>{tok}</span>
            ),
        );
        last = m.index + tok.length;
        m = tokenRx.exec(segment);
    }
    if (last < segment.length) {
        parts.push(<span key={`e-${idx}`}>{segment.slice(last)}</span>);
    }
    return parts.length > 0 ? parts : segment;
}

const CodeBlock = memo(function CodeBlock({
    lang,
    code,
    streaming = false,
}: {
    lang: string;
    code: string;
    streaming?: boolean;
}) {
    const [copied, setCopied] = useState(false);
    const [wrapLines, setWrapLines] = useState(false);
    const displayLang = normalizeLang(lang);
    const lines = useMemo(() => code.replace(/\n$/, "").split("\n"), [code]);

    const handleCopy = () => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        void navigator.clipboard.writeText(code).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        });
    };

    const lineClass = wrapLines
        ? "min-h-[1.25em] whitespace-pre-wrap break-words"
        : "min-h-[1.25em] whitespace-pre";

    return (
        <div className="my-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] shadow-xs">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/35 px-3 py-1.5">
                <div className="flex items-center gap-2">
                    <span className="font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        {displayLang}
                    </span>
                    {lines.length > 4 && (
                        <span className="font-mono text-[10px] tabular-nums text-[var(--text-muted)]/75">
                            {lines.length} lines
                        </span>
                    )}
                </div>
                <div className="flex items-center gap-1.5">
                    <HapticTapButton
                        scrollSafe
                        hapticStyle="light"
                        onClick={() => setWrapLines((v) => !v)}
                        ariaLabel={wrapLines ? "Disable line wrap" : "Wrap long lines"}
                        title={wrapLines ? "Switch to horizontal scroll" : "Wrap long lines"}
                        className={`inline-flex cursor-pointer items-center gap-1 rounded-md border px-2 py-0.5 text-[10.5px] font-medium transition active:scale-95 ${
                            wrapLines
                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <WrapText className="h-3 w-3" />
                        <span className="hidden sm:inline">{wrapLines ? "Wrapped" : "Wrap"}</span>
                    </HapticTapButton>
                    <HapticTapButton
                        scrollSafe
                        hapticStyle="light"
                        onClick={handleCopy}
                        ariaLabel={copied ? "Copied code" : "Copy code"}
                        className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] active:scale-95"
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
                    </HapticTapButton>
                </div>
            </div>
            <pre className="overflow-x-auto px-3.5 py-3 font-mono text-[12px] leading-[1.6] text-[var(--text-primary)]">
                <code>
                    {lines.map((line, i) => (
                        <div
                            key={i}
                            className={`${lineClass}${streaming && i >= lines.length - 4 ? " sentinel-stream-word" : ""}`}
                        >
                            {highlightCodeLine(line, displayLang)}
                        </div>
                    ))}
                </code>
            </pre>
        </div>
    );
});

function renderLinkNode(label: string, href: string, key: string): ReactNode {
    if (href.startsWith("/")) {
        return (
            <Link
                key={key}
                to={href as never}
                className="inline-flex items-baseline gap-0.5 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 transition hover:decoration-[var(--accent)]"
            >
                <span>{label}</span>
            </Link>
        );
    }
    if (/^https?:\/\//i.test(href)) {
        return (
            <a
                key={key}
                href={href}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-baseline gap-1 font-medium text-[var(--accent)] underline decoration-[var(--accent)]/45 underline-offset-2 transition hover:decoration-[var(--accent)]"
            >
                <span className="break-all sm:break-normal">{label}</span>
                <ExternalLink className="inline h-3 w-3 shrink-0 translate-y-[1px] opacity-75" />
            </a>
        );
    }
    return <span key={key}>{label}</span>;
}

function pushPlainText(out: ReactNode[], text: string, animateWords: boolean, keyPrefix: string) {
    if (!text) return;
    if (!animateWords) {
        out.push(text);
        return;
    }
    const parts = text.split(/(\s+)/);
    // Keep DOM lean during long streaming paragraphs: render settled prefix as one text node
    // and only animate the newest trailing words so 60/120fps streaming stays effortless.
    const animateStartIdx = Math.max(0, parts.length - 24);
    if (animateStartIdx > 0) {
        out.push(parts.slice(0, animateStartIdx).join(""));
    }
    for (let i = animateStartIdx; i < parts.length; i++) {
        const part = parts[i];
        if (!part) continue;
        if (/^\s+$/.test(part)) {
            out.push(part);
        } else {
            out.push(
                <span key={`${keyPrefix}-w-${i}`} className="sentinel-stream-word">
                    {part}
                </span>,
            );
        }
    }
}

function renderInline(raw: string, inTable = false, animateWords = false): ReactNode[] {
    const out: ReactNode[] = [];
    // Order matters: inline code -> <kbd> -> markdown links -> bare https:// URLs -> bold -> strike -> italic
    const rx =
        /`([^`]+)`|<kbd>([^<]+)<\/kbd>|\[([^\]]+)\]\(([^)\s]+)\)|(https?:\/\/[^\s<>()]+(?<![.,;:!?]))|\*\*((?:(?!\*\*).)+?)\*\*|~~([^~\n]+?)~~|(?<!\*)\*([^*\n]+?)\*(?!\*)/g;
    let last = 0;
    let m: RegExpExecArray | null = rx.exec(raw);
    let idx = 0;
    const animCls = animateWords ? " sentinel-stream-word" : "";

    while (m !== null) {
        if (m.index > last) {
            pushPlainText(out, raw.slice(last, m.index), animateWords, `p-${idx++}`);
        }

        if (m[1] !== undefined) {
            const codeText = m[1];
            const codeWrapClass = inTable
                ? codeText.length <= 36 && !codeText.includes(" ")
                    ? "whitespace-nowrap"
                    : "break-words"
                : "";
            out.push(
                <code
                    key={`c-${idx++}`}
                    className={`rounded-md border border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/90 px-1.5 py-0.5 font-mono text-[0.85em] text-[var(--accent)] ${codeWrapClass}${animCls}`}
                >
                    {codeText}
                </code>,
            );
        } else if (m[2] !== undefined) {
            out.push(
                <kbd
                    key={`k-${idx++}`}
                    className={`inline-flex items-center rounded-md border border-[var(--border-strong)] bg-[var(--bg-surface)] px-1.5 py-0.5 font-mono text-[0.8em] font-semibold text-[var(--text-primary)] shadow-[0_1px_0_var(--border-strong)]${animCls}`}
                >
                    {m[2]}
                </kbd>,
            );
        } else if (m[3] !== undefined && m[4] !== undefined) {
            const node = renderLinkNode(m[3], m[4], `l-${idx++}`);
            out.push(
                animateWords ? (
                    <span key={`lw-${idx}`} className="sentinel-stream-word">
                        {node}
                    </span>
                ) : (
                    node
                ),
            );
        } else if (m[5] !== undefined) {
            const url = m[5];
            const cleanLabel = url.replace(/^https?:\/\//i, "").replace(/\/$/, "");
            const node = renderLinkNode(cleanLabel, url, `u-${idx++}`);
            out.push(
                animateWords ? (
                    <span key={`uw-${idx}`} className="sentinel-stream-word">
                        {node}
                    </span>
                ) : (
                    node
                ),
            );
        } else if (m[6] !== undefined) {
            out.push(
                <strong key={`b-${idx++}`} className={`font-semibold text-[var(--text-primary)]${animCls}`}>
                    {renderInline(m[6], inTable, animateWords)}
                </strong>,
            );
        } else if (m[7] !== undefined) {
            out.push(
                <del key={`s-${idx++}`} className={`text-[var(--text-muted)] line-through${animCls}`}>
                    {m[7]}
                </del>,
            );
        } else if (m[8] !== undefined) {
            out.push(
                <em key={`i-${idx++}`} className={`italic text-[var(--text-secondary)]${animCls}`}>
                    {m[8]}
                </em>,
            );
        }

        last = m.index + m[0].length;
        m = rx.exec(raw);
    }

    if (last < raw.length) {
        pushPlainText(out, raw.slice(last), animateWords, `e-${idx}`);
    }
    return out;
}

type Block =
    | { kind: "code"; lang: string; code: string }
    | { kind: "heading"; level: number; text: string }
    | { kind: "table"; headers: string[]; rows: string[][] }
    | { kind: "quote"; callout?: "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION"; lines: string[] }
    | { kind: "ul"; items: Array<{ checked: boolean | null; text: string }> }
    | { kind: "ol"; items: Array<{ num: string; text: string }> }
    | { kind: "hr" }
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

        // Fenced code block (CommonMark-aware fence lengths + nested inner ```lang fences)
        const openFence = /^(`{3,}|~{3,})(.*)$/.exec(trimmed);
        if (openFence) {
            const fenceToken = openFence[1] ?? "```";
            const fenceChar = fenceToken[0] ?? "`";
            const fenceLen = fenceToken.length;
            const lang = (openFence[2] ?? "").trim();
            const codeLines: string[] = [];
            let nestedDepth = 0;
            i++;
            while (i < lines.length) {
                const rawLine = lines[i] ?? "";
                const curTrim = rawLine.trim();
                const innerFence = /^(`{3,}|~{3,})(.*)$/.exec(curTrim);
                if (innerFence && (innerFence[1] ?? "")[0] === fenceChar) {
                    const innerLen = (innerFence[1] ?? "").length;
                    const innerInfo = (innerFence[2] ?? "").trim();
                    if (innerInfo.length > 0 && fenceChar === "`") {
                        // Opening of a nested fenced snippet inside e.g. ```markdown
                        nestedDepth++;
                        codeLines.push(rawLine);
                        i++;
                        continue;
                    }
                    if (innerInfo.length === 0 && nestedDepth > 0 && innerLen <= fenceLen) {
                        // Closing of the nested fenced snippet
                        nestedDepth--;
                        codeLines.push(rawLine);
                        i++;
                        continue;
                    }
                    if (innerInfo.length === 0 && innerLen >= fenceLen) {
                        i++;
                        break;
                    }
                }
                codeLines.push(rawLine);
                i++;
            }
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

        // Blockquote / GitHub-style Callout
        if (trimmed.startsWith(">")) {
            const qLines: string[] = [];
            while (i < lines.length && (lines[i] ?? "").trim().startsWith(">")) {
                qLines.push((lines[i] ?? "").trim().replace(/^>\s?/, ""));
                i++;
            }
            let callout: "NOTE" | "TIP" | "IMPORTANT" | "WARNING" | "CAUTION" | undefined;
            const first = qLines[0] ?? "";
            const cm = /^\[!(NOTE|TIP|IMPORTANT|WARNING|CAUTION)\]\s*(.*)$/i.exec(first);
            if (cm) {
                callout = cm[1]?.toUpperCase() as typeof callout;
                if (cm[2]?.trim()) {
                    qLines[0] = cm[2].trim();
                } else {
                    qLines.shift();
                }
            }
            blocks.push({ kind: "quote", callout, lines: qLines });
            continue;
        }

        // Unordered list (including GFM task list `- [x]` / `- [ ]`)
        if (/^[-*•]\s+/.test(trimmed)) {
            const items: Array<{ checked: boolean | null; text: string }> = [];
            while (i < lines.length) {
                const t = (lines[i] ?? "").trim();
                const m = /^[-*•]\s+(.*)$/.exec(t);
                if (!m) break;
                const body = m[1] ?? "";
                const taskM = /^\[([ xX])\]\s+(.*)$/.exec(body);
                if (taskM) {
                    items.push({ checked: taskM[1]?.toLowerCase() === "x", text: taskM[2] ?? "" });
                } else {
                    items.push({ checked: null, text: body });
                }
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
            blocks.push({ kind: "hr" });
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

const MarkdownTable = memo(function MarkdownTable({
    headers,
    rows,
    streaming = false,
}: {
    headers: string[];
    rows: string[][];
    streaming?: boolean;
}) {
    const [copied, setCopied] = useState(false);

    // Classify each column: compact/identifier/numeric columns stay single-line so tables scroll
    // horizontally instead of crushing service names or hostnames character-by-character.
    const colKinds = headers.map((hdr, ci) => {
        const lowerHdr = hdr.toLowerCase();
        const isProseHeader =
            /description|summary|detail|notes|reason|action|message|explanation|issue|finding/.test(lowerHdr);
        let maxLen = hdr.length;
        let hasMultiWordSentence = false;
        for (const row of rows) {
            const raw = (row[ci] ?? "").replace(/[`*_~]/g, "").trim();
            if (raw.length > maxLen) maxLen = raw.length;
            if (raw.length > 34 && raw.split(/\s+/).length >= 5) {
                hasMultiWordSentence = true;
            }
        }
        if (isProseHeader || hasMultiWordSentence || maxLen > 44) {
            return "prose" as const;
        }
        if (/count|port|cpu|ram|mem|latency|ms|%|pct|uptime|vmid|vlan|watts|temp|score|days/.test(lowerHdr)) {
            return "metric" as const;
        }
        return "compact" as const;
    });

    const handleCopyTable = () => {
        if (typeof navigator === "undefined" || !navigator.clipboard) return;
        const tsv = [
            headers.join("\t"),
            ...rows.map((r) => headers.map((_, ci) => (r[ci] ?? "").replace(/[`*_~]/g, "")).join("\t")),
        ].join("\n");
        void navigator.clipboard.writeText(tsv).then(() => {
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1600);
        });
    };

    return (
        <div className="my-2.5 overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] shadow-2xs">
            <div className="flex items-center justify-between gap-2 border-b border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 px-3 py-1.5">
                <span className="font-mono text-[10px] font-semibold uppercase tracking-wider tabular-nums text-[var(--text-muted)]">
                    {rows.length} {rows.length === 1 ? "row" : "rows"}
                    <span className="ml-1.5 font-sans font-normal normal-case tracking-normal opacity-80 sm:hidden">
                        · Swipe horizontally →
                    </span>
                </span>
                <HapticTapButton
                    scrollSafe
                    hapticStyle="light"
                    onClick={handleCopyTable}
                    ariaLabel={copied ? "Copied table" : "Copy table"}
                    className="inline-flex cursor-pointer items-center gap-1 rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)] active:scale-95"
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
                </HapticTapButton>
            </div>
            <div
                className="w-full overflow-x-auto overscroll-x-contain"
                style={{ WebkitOverflowScrolling: "touch", touchAction: "pan-x pan-y" }}
            >
                <table className="w-max min-w-full border-collapse text-left text-[12.5px]">
                    <thead>
                        <tr className="border-b border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55">
                            {headers.map((h, hi) => (
                                <th
                                    key={hi}
                                    className={`whitespace-nowrap px-3 py-2 font-mono text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)] ${
                                        colKinds[hi] === "metric" ? "text-right" : ""
                                    }`}
                                >
                                    {renderInline(h, true)}
                                </th>
                            ))}
                        </tr>
                    </thead>
                    <tbody className="divide-y divide-[var(--border-subtle)]/65">
                        {rows.map((row, ri) => (
                            <tr
                                key={ri}
                                className={`transition-colors hover:bg-[var(--bg-hover)]/40 ${
                                    streaming ? "sentinel-stream-word" : ""
                                }`}
                            >
                                {headers.map((_, ci) => {
                                    const kind = colKinds[ci];
                                    const cellCls =
                                        kind === "prose"
                                            ? "min-w-[230px] max-w-[360px] whitespace-normal leading-[1.55]"
                                            : kind === "metric"
                                              ? "whitespace-nowrap text-right font-mono text-[12px] font-medium text-[var(--text-primary)]"
                                              : "whitespace-nowrap font-medium text-[var(--text-primary)]";
                                    return (
                                        <td
                                            key={ci}
                                            className={`px-3 py-2.5 align-top tabular-nums text-[var(--text-secondary)] ${cellCls}`}
                                        >
                                            {renderInline(row[ci] ?? "", true)}
                                        </td>
                                    );
                                })}
                            </tr>
                        ))}
                    </tbody>
                </table>
            </div>
        </div>
    );
});

const MarkdownBlockView = memo(
    function MarkdownBlockView({
        block,
        compact,
        isLiveBlock,
    }: {
        block: Block;
        compact: boolean;
        isLiveBlock: boolean;
    }) {
        if (block.kind === "code") {
            return <CodeBlock lang={block.lang} code={block.code} streaming={isLiveBlock} />;
        }
        if (block.kind === "hr") {
            return <hr className="my-2 border-0 border-t border-[var(--border-subtle)]/70" />;
        }
        if (block.kind === "table") {
            return <MarkdownTable headers={block.headers} rows={block.rows} streaming={isLiveBlock} />;
        }
        if (block.kind === "heading") {
            const cls =
                block.level <= 2
                    ? compact
                        ? "pt-1 text-[13.5px] font-bold tracking-tight text-[var(--text-primary)]"
                        : "pt-1.5 text-[15.5px] font-bold tracking-tight text-[var(--text-primary)]"
                    : compact
                      ? "pt-0.5 text-[13px] font-semibold text-[var(--text-primary)]"
                      : "pt-1 text-[14px] font-semibold text-[var(--text-primary)]";
            return <div className={cls}>{renderInline(block.text, false, isLiveBlock)}</div>;
        }
        if (block.kind === "quote") {
            if (block.callout) {
                const tone =
                    block.callout === "CAUTION"
                        ? "border-[var(--status-err)]/45 bg-[var(--status-err-bg)]/30 text-[var(--status-err)]"
                        : block.callout === "WARNING"
                          ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/30 text-[var(--status-warn)]"
                          : block.callout === "TIP"
                            ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]/25 text-[var(--status-ok)]"
                            : "border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 text-[var(--accent)]";
                const CalloutIcon =
                    block.callout === "CAUTION"
                        ? ShieldAlert
                        : block.callout === "WARNING"
                          ? AlertTriangle
                          : block.callout === "TIP"
                            ? Lightbulb
                            : Info;
                return (
                    <div className={`my-2 rounded-xl border px-3 py-2.5 ${tone}`}>
                        <div className="mb-1 flex items-center gap-1.5 font-mono text-[10.5px] font-bold uppercase tracking-wider">
                            <CalloutIcon className="h-3.5 w-3.5 shrink-0" />
                            <span>{block.callout}</span>
                        </div>
                        <div className="space-y-1 text-[13px] text-[var(--text-primary)]">
                            {block.lines.map((ql, qi) => (
                                <p key={qi} className="m-0">
                                    {renderInline(ql, false, isLiveBlock && qi === block.lines.length - 1)}
                                </p>
                            ))}
                        </div>
                    </div>
                );
            }
            return (
                <blockquote className="border-l-2 border-[var(--accent)]/60 pl-3 text-[var(--text-secondary)] italic">
                    {block.lines.map((ql, qi) => (
                        <p key={qi} className="m-0">
                            {renderInline(ql, false, isLiveBlock && qi === block.lines.length - 1)}
                        </p>
                    ))}
                </blockquote>
            );
        }
        if (block.kind === "ul") {
            return (
                <ul className="m-0 list-none space-y-1.5 pl-0">
                    {block.items.map((item, ii) => (
                        <li key={ii} className="flex items-start gap-2">
                            {item.checked === true ? (
                                <CheckSquare className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                            ) : item.checked === false ? (
                                <Square className="mt-[3px] h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                            ) : (
                                <span
                                    aria-hidden="true"
                                    className="mt-[8px] h-1.5 w-1.5 shrink-0 rounded-full bg-[var(--accent)]/85"
                                />
                            )}
                            <span className="min-w-0 flex-1">
                                {renderInline(item.text, false, isLiveBlock && ii === block.items.length - 1)}
                            </span>
                        </li>
                    ))}
                </ul>
            );
        }
        if (block.kind === "ol") {
            return (
                <ol className="m-0 list-none space-y-1.5 pl-0">
                    {block.items.map((item, ii) => (
                        <li key={ii} className="flex items-start gap-2">
                            <span className="shrink-0 font-mono text-[11.5px] font-semibold tabular-nums text-[var(--accent)]">
                                {item.num}.
                            </span>
                            <span className="min-w-0 flex-1">
                                {renderInline(item.text, false, isLiveBlock && ii === block.items.length - 1)}
                            </span>
                        </li>
                    ))}
                </ol>
            );
        }
        return <p className="m-0">{renderInline(block.text, false, isLiveBlock)}</p>;
    },
    (prev, next) =>
        prev.compact === next.compact &&
        prev.isLiveBlock === next.isLiveBlock &&
        !next.isLiveBlock &&
        JSON.stringify(prev.block) === JSON.stringify(next.block),
);

/**
 * Rich Markdown renderer for Sentinel AI chat across AssistantPage, DesktopAiChatDock,
 * and HomeAgentInlineBar. Supports semantic syntax-highlighted code blocks with haptic Copy &
 * line-wrap toggle, clickable external/internal links & bare URL autolinking, GFM tables,
 * task lists, callouts, inline code, strikethrough, and sculpted `<kbd>` keycaps.
 */
export const AgentMarkdownMessage = memo(function AgentMarkdownMessage({
    text,
    compact = false,
    streaming = false,
}: {
    text: string;
    compact?: boolean;
    streaming?: boolean;
}) {
    const blocks = useMemo(() => parseMarkdownBlocks(text), [text]);
    const bodyTextClass = compact
        ? "space-y-2 text-[13px] leading-[1.58] text-[var(--text-primary)]"
        : "space-y-2.5 text-[15px] leading-[1.62] text-[var(--text-primary)] sm:text-[14px]";
    const lastBlockIdx = blocks.length - 1;

    return (
        <div className={`${bodyTextClass} min-w-0 break-words`}>
            {blocks.map((b, idx) => (
                <MarkdownBlockView
                    key={idx}
                    block={b}
                    compact={compact}
                    isLiveBlock={streaming && idx === lastBlockIdx}
                />
            ))}
        </div>
    );
});
