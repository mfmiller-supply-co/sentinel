import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Copy, ExternalLink, Trash2 } from "lucide-react";
import { api, type CreatedToken, type PermissionScope } from "../api/client";
import { Badge, Button, PageHeader, Section } from "../components/ui";
import { toast } from "../store/toastStore";

const ALL_SCOPES: PermissionScope[] = ["observe", "control", "security", "admin"];

export function AiApiPage() {
    const qc = useQueryClient();
    const { data: tokens = [] } = useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });
    const { data: commands = [] } = useQuery({ queryKey: ["commands"], queryFn: api.listCommands });

    const [name, setName] = useState("");
    const [agentType, setAgentType] = useState("mcp");
    const [scopes, setScopes] = useState<PermissionScope[]>(["observe"]);
    const [justCreated, setJustCreated] = useState<CreatedToken | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);

    const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8443";
    const tokenPlaceholder = justCreated?.plaintext_token ?? "<YOUR_SENTINEL_TOKEN>";

    const remoteCliSnippet = `curl -fsSL https://raw.githubusercontent.com/thesandybridge/sentinel/main/scripts/install-cli.sh | \\
  bash -s -- --url ${origin} --token ${tokenPlaceholder}`;

    const remoteMcpJson = JSON.stringify(
        {
            mcpServers: {
                sentinel: {
                    url: `${origin}/mcp`,
                    headers: {
                        Authorization: `Bearer ${tokenPlaceholder}`,
                    },
                },
            },
        },
        null,
        2,
    );

    const remoteZeroInstallPrompt = `Read the Sentinel agent skill at ${origin}/skill.md and operate my Sentinel home server at ${origin} using Bearer token ${tokenPlaceholder}.`;

    const copySnippet = async (key: string, text: string, label: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedKey(key);
            toast.ok(`Copied ${label}`);
            window.setTimeout(() => setCopiedKey((prev) => (prev === key ? null : prev)), 2000);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    const createMut = useMutation({
        mutationFn: api.createToken,
        onSuccess: (created) => {
            setJustCreated(created);
            setName("");
            void qc.invalidateQueries({ queryKey: ["tokens"] });
            void qc.invalidateQueries({ queryKey: ["security-posture"] });
        },
    });

    const revokeMut = useMutation({
        mutationFn: api.revokeToken,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["tokens"] });
            void qc.invalidateQueries({ queryKey: ["security-posture"] });
        },
    });

    const toggleScope = (scope: PermissionScope) => {
        setScopes((prev) => (prev.includes(scope) ? prev.filter((s) => s !== scope) : [...prev, scope]));
    };

    const handleCreate = (e: FormEvent) => {
        e.preventDefault();
        if (!name.trim() || scopes.length === 0) return;
        createMut.mutate({ name: name.trim(), agent_type: agentType, scopes });
    };

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="AI Agents (MCP) & API"
                description="Manage revocable least-privilege agent credentials, MCP stdio & Streamable HTTP endpoints, and the canonical command catalog."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <a
                            href="/skill.md"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            Agent SKILL.md <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <a
                            href="/api/v1/openapi.json"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            OpenAPI 3.1 JSON <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>
                }
            />

            {justCreated && (
                <Section
                    title="New Token Issued (Shown Once)"
                    subtitle="Copy this credential now; Sentinel stores only a SHA-256 hash."
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded bg-[var(--bg-subtle)] px-3 py-2 font-mono text-xs">
                        <span className="break-all">{justCreated.plaintext_token}</span>
                        <Button
                            size="sm"
                            onClick={() => navigator.clipboard.writeText(justCreated.plaintext_token)}
                        >
                            <Copy className="h-3.5 w-3.5" /> Copy
                        </Button>
                    </div>
                </Section>
            )}

            <div className="grid gap-5 lg:grid-cols-3">
                <Section title="Agent & API Credentials" className="lg:col-span-2">
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {tokens.length === 0 ? (
                            <div className="text-xs text-[var(--text-muted)]">
                                No scoped credentials minted yet. Create an observe-only or scoped MCP token
                                on the right.
                            </div>
                        ) : (
                            tokens.map((tok) => (
                                <div
                                    key={tok.id}
                                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                                >
                                    <div>
                                        <div className="flex items-center gap-2">
                                            <span className="font-medium text-[var(--text-primary)]">
                                                {tok.name}
                                            </span>
                                            <span className="font-mono text-[var(--text-muted)]">
                                                {tok.prefix}…
                                            </span>
                                            <Badge>{tok.agent_type}</Badge>
                                            {tok.revoked && <Badge tone="err">Revoked</Badge>}
                                        </div>
                                        <div className="mt-1 flex flex-wrap gap-1">
                                            {tok.scopes.map((s) => (
                                                <Badge key={s} tone="accent">
                                                    {s}
                                                </Badge>
                                            ))}
                                        </div>
                                    </div>
                                    {!tok.revoked && (
                                        <Button
                                            size="sm"
                                            variant="danger"
                                            onClick={() => revokeMut.mutate(tok.id)}
                                        >
                                            <Trash2 className="h-3.5 w-3.5" /> Revoke
                                        </Button>
                                    )}
                                </div>
                            ))
                        )}
                    </div>
                </Section>

                <Section title="Mint Scoped Token" subtitle="Explicit least-privilege scopes">
                    <form onSubmit={handleCreate} className="space-y-3">
                        <div>
                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">Label</label>
                            <input
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Claude Desktop (Read-Only)"
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                Client Type
                            </label>
                            <select
                                value={agentType}
                                onChange={(e) => setAgentType(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                            >
                                <option value="mcp">MCP Agent</option>
                                <option value="cli">CLI</option>
                                <option value="api">Programmatic API</option>
                            </select>
                        </div>
                        <div>
                            <div className="mb-1 text-xs text-[var(--text-secondary)]">Permission Scopes</div>
                            <div className="grid grid-cols-2 gap-1.5">
                                {ALL_SCOPES.map((s) => (
                                    <label
                                        key={s}
                                        className="flex cursor-pointer items-center gap-1.5 rounded border border-[var(--border-subtle)] px-2 py-1 text-xs"
                                    >
                                        <input
                                            type="checkbox"
                                            checked={scopes.includes(s)}
                                            onChange={() => toggleScope(s)}
                                        />
                                        {s}
                                    </label>
                                ))}
                            </div>
                        </div>
                        <Button type="submit" variant="primary" size="sm" disabled={createMut.isPending}>
                            Mint Token
                        </Button>
                    </form>
                </Section>
            </div>

            <Section
                title="Connect Any Remote AI Agent (No Server Access Needed)"
                subtitle={
                    justCreated
                        ? "Snippets below are pre-filled with your newly minted token — copy and paste onto your laptop or agent."
                        : "Run agents on your Mac, Linux laptop, Windows PC, or cloud IDE while Sentinel stays on your home server. Mint a token above to auto-fill these commands."
                }
            >
                <div className="grid gap-4 lg:grid-cols-2">
                    <div className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5">
                        <div>
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                    1. Remote Laptop CLI + Agent Skill (macOS / Linux)
                                </span>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() =>
                                        void copySnippet("cli", remoteCliSnippet, "remote CLI installer")
                                    }
                                >
                                    {copiedKey === "cli" ? (
                                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                    Copy
                                </Button>
                            </div>
                            <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                                Installs the lightweight standalone <code>sentinel-cli</code> binary (~3 MB,
                                no sudo), installs <code>SKILL.md</code> for Claude/Cursor/Codex/Antigravity,
                                and pairs with this server automatically.
                            </p>
                        </div>
                        <pre className="mt-2.5 overflow-x-auto rounded-lg bg-[var(--bg-canvas)] p-3 font-mono text-[11px] text-[var(--text-primary)]">
                            {remoteCliSnippet}
                        </pre>
                    </div>

                    <div className="flex flex-col justify-between rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5">
                        <div>
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-xs font-semibold text-[var(--text-primary)]">
                                    2. Remote Streamable HTTP MCP (Zero Binary Needed)
                                </span>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    onClick={() => void copySnippet("mcp", remoteMcpJson, "MCP config JSON")}
                                >
                                    {copiedKey === "mcp" ? (
                                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                    Copy
                                </Button>
                            </div>
                            <p className="mt-1 text-[11.5px] text-[var(--text-muted)]">
                                Drop into Claude Code, Cursor, Antigravity, or Windsurf MCP settings to
                                connect directly over HTTPS / LAN without installing anything locally.
                            </p>
                        </div>
                        <pre className="mt-2.5 overflow-x-auto rounded-lg bg-[var(--bg-canvas)] p-3 font-mono text-[11px] text-[var(--text-primary)]">
                            {remoteMcpJson}
                        </pre>
                    </div>
                </div>

                <div className="mt-4 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div>
                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                3. Zero-Install Remote Agent Prompt (Self-Hosted <code>/skill.md</code>)
                            </span>
                            <p className="mt-0.5 text-[11.5px] text-[var(--text-muted)]">
                                Paste into any web/cloud/sandboxed agent — Sentinel serves its own{" "}
                                <a
                                    href="/skill.md"
                                    target="_blank"
                                    rel="noreferrer"
                                    className="font-mono text-[var(--accent)] hover:underline"
                                >
                                    {origin}/skill.md
                                </a>{" "}
                                directly.
                            </p>
                        </div>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                                void copySnippet("prompt", remoteZeroInstallPrompt, "remote agent prompt")
                            }
                        >
                            {copiedKey === "prompt" ? (
                                <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                            Copy Prompt
                        </Button>
                    </div>
                    <pre className="mt-2 overflow-x-auto rounded-lg bg-[var(--bg-canvas)] p-2.5 font-mono text-[11px] text-[var(--text-secondary)]">
                        {remoteZeroInstallPrompt}
                    </pre>
                </div>
            </Section>

            <Section
                title="Canonical Command Catalog"
                subtitle="Shared identically across Dashboard, CLI, HTTP API, WebSockets, HomeKit, Automations, and MCP"
            >
                <div className="divide-y divide-[var(--border-subtle)]">
                    {commands.map((cmd) => (
                        <div
                            key={cmd.name}
                            className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                        >
                            <div>
                                <span className="font-mono font-semibold text-[var(--text-primary)]">
                                    {cmd.name}
                                </span>
                                <span className="ml-2 text-[var(--text-secondary)]">{cmd.description}</span>
                            </div>
                            <div className="flex items-center gap-1.5">
                                <Badge tone="info">{cmd.required_scope}</Badge>
                                {cmd.required_capability && <Badge>{cmd.required_capability}</Badge>}
                                {cmd.requires_confirmation && (
                                    <Badge tone="warn">Confirmation required</Badge>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </Section>
        </div>
    );
}
