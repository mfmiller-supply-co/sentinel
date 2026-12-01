import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, ChevronDown, Copy, ExternalLink, Search, Trash2 } from "lucide-react";
import { api, type CreatedToken, type PermissionScope } from "../api/client";
import { Badge, Button, PageHeader, Section } from "../components/ui";
import { toast } from "../store/toastStore";

const ALL_SCOPES: PermissionScope[] = ["observe", "control", "security", "admin"];

export function AiApiPage() {
    const qc = useQueryClient();
    const { data: tokens = [] } = useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });
    const { data: commands = [] } = useQuery({ queryKey: ["commands"], queryFn: api.listCommands });

    const [name, setName] = useState("Claude Desktop");
    const [agentType, setAgentType] = useState("mcp");
    const [scopes, setScopes] = useState<PermissionScope[]>(["observe"]);
    const [justCreated, setJustCreated] = useState<CreatedToken | null>(null);
    const [copiedKey, setCopiedKey] = useState<string | null>(null);
    const [setupTab, setSetupTab] = useState<"mcp" | "cli" | "prompt">("mcp");
    const [catalogOpen, setCatalogOpen] = useState(false);
    const [cmdSearch, setCmdSearch] = useState("");

    const origin =
        typeof window !== "undefined" && window.location?.origin
            ? window.location.origin
            : "http://localhost:8443";
    const tokenPlaceholder = justCreated?.plaintext_token ?? "<YOUR_SENTINEL_TOKEN>";

    const remoteCliSnippet = `curl -fsSL ${origin}/install-cli.sh | sh
sentinel-cli login --url ${origin} --token "${tokenPlaceholder}" --install-skill`;

    const remoteMcpJson = JSON.stringify(
        {
            mcpServers: {
                sentinel: {
                    type: "http",
                    url: `${origin}/api/v1/mcp`,
                    headers: {
                        Authorization: `Bearer ${tokenPlaceholder}`,
                    },
                },
            },
        },
        null,
        2,
    );

    const remoteZeroInstallPrompt = `Read ${origin}/skill.md and use SENTINEL_URL=${origin} with SENTINEL_TOKEN=${tokenPlaceholder} to inspect or control my Sentinel smart home.`;

    const copySnippet = async (key: string, text: string, label: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopiedKey(key);
            toast.ok(`Copied ${label}`);
            window.setTimeout(() => setCopiedKey((cur) => (cur === key ? null : cur)), 2000);
        } catch {
            toast.err("Clipboard access denied");
        }
    };

    const createMut = useMutation({
        mutationFn: api.createToken,
        onSuccess: (created) => {
            setJustCreated(created);
            toast.ok(`Created token "${created.summary.name}"`);
            void qc.invalidateQueries({ queryKey: ["tokens"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not create token");
        },
    });

    const revokeMut = useMutation({
        mutationFn: api.revokeToken,
        onSuccess: () => {
            toast.info("Token revoked");
            void qc.invalidateQueries({ queryKey: ["tokens"] });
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

    const filteredCommands = useMemo(() => {
        const q = cmdSearch.trim().toLowerCase();
        if (!q) return commands;
        return commands.filter(
            (c) => c.name.toLowerCase().includes(q) || c.description.toLowerCase().includes(q),
        );
    }, [commands, cmdSearch]);

    const activeSnippet =
        setupTab === "mcp"
            ? {
                  key: "mcp",
                  label: "MCP JSON config",
                  hint: "Paste into Claude Code, Cursor, Antigravity, or Windsurf MCP settings.",
                  code: remoteMcpJson,
              }
            : setupTab === "cli"
              ? {
                    key: "cli",
                    label: "CLI installer",
                    hint: "Installs sentinel-cli (~3 MB, no sudo) and pairs with this server.",
                    code: remoteCliSnippet,
                }
              : {
                    key: "prompt",
                    label: "agent prompt",
                    hint: `Works in any web or sandboxed agent via ${origin}/skill.md.`,
                    code: remoteZeroInstallPrompt,
                };

    return (
        <div className="mx-auto max-w-5xl space-y-5 pb-8">
            <PageHeader
                title="AI & API"
                description="Create scoped access tokens and connect Claude, Cursor, CLI tools, or scripts."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <a
                            href="/skill.md"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            SKILL.md <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                        <a
                            href="/api/v1/openapi.json"
                            target="_blank"
                            rel="noreferrer"
                            className="inline-flex h-8 items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                        >
                            OpenAPI <ExternalLink className="h-3.5 w-3.5" />
                        </a>
                    </div>
                }
            />

            {justCreated && (
                <Section
                    title="Token Created — Copy Now"
                    subtitle="Shown once. Setup snippets below are automatically pre-filled with this token."
                >
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)] px-3.5 py-2.5 font-mono text-xs">
                        <span className="break-all text-[var(--text-primary)]">
                            {justCreated.plaintext_token}
                        </span>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() =>
                                void copySnippet("token", justCreated.plaintext_token, "API token")
                            }
                        >
                            {copiedKey === "token" ? (
                                <Check className="h-3.5 w-3.5" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedKey === "token" ? "Copied" : "Copy"}
                        </Button>
                    </div>
                </Section>
            )}

            <div className="grid gap-5 lg:grid-cols-5">
                <Section title="Active Tokens" className="lg:col-span-3">
                    {tokens.length === 0 ? (
                        <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-6 text-center text-xs text-[var(--text-muted)]">
                            No API tokens created yet. Create one on the right to connect an AI agent or CLI.
                        </div>
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {tokens.map((tok) => (
                                <div
                                    key={tok.id}
                                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                                >
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="font-semibold text-[var(--text-primary)]">
                                                {tok.name}
                                            </span>
                                            <span className="font-mono text-[11px] text-[var(--text-muted)]">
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
                                            variant="ghost"
                                            onClick={() => revokeMut.mutate(tok.id)}
                                            className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                            Revoke
                                        </Button>
                                    )}
                                </div>
                            ))}
                        </div>
                    )}
                </Section>

                <Section title="Create Token" className="lg:col-span-2">
                    <form onSubmit={handleCreate} className="space-y-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Name
                            </label>
                            <input
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Claude Desktop"
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Client
                            </label>
                            <select
                                value={agentType}
                                onChange={(e) => setAgentType(e.target.value)}
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            >
                                <option value="mcp">MCP Agent</option>
                                <option value="cli">CLI</option>
                                <option value="api">API Script</option>
                            </select>
                        </div>
                        <div>
                            <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                                Permissions
                            </div>
                            <div className="flex flex-wrap gap-1.5">
                                {ALL_SCOPES.map((s) => {
                                    const active = scopes.includes(s);
                                    return (
                                        <button
                                            key={s}
                                            type="button"
                                            onClick={() => toggleScope(s)}
                                            className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {s}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                        <Button
                            type="submit"
                            variant="primary"
                            size="sm"
                            disabled={createMut.isPending || !name.trim() || scopes.length === 0}
                            className="w-full"
                        >
                            {createMut.isPending ? "Creating…" : "Create Token"}
                        </Button>
                    </form>
                </Section>
            </div>

            <Section
                title="Connect an Agent"
                actions={
                    <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
                        {(
                            [
                                { id: "mcp", label: "MCP JSON" },
                                { id: "cli", label: "CLI" },
                                { id: "prompt", label: "Prompt" },
                            ] as const
                        ).map((t) => (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setSetupTab(t.id)}
                                className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                                    setupTab === t.id
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {t.label}
                            </button>
                        ))}
                    </div>
                }
            >
                <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="text-xs text-[var(--text-muted)]">{activeSnippet.hint}</p>
                        <Button
                            size="sm"
                            variant="secondary"
                            onClick={() =>
                                void copySnippet(activeSnippet.key, activeSnippet.code, activeSnippet.label)
                            }
                        >
                            {copiedKey === activeSnippet.key ? (
                                <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                            ) : (
                                <Copy className="h-3.5 w-3.5" />
                            )}
                            {copiedKey === activeSnippet.key ? "Copied" : "Copy"}
                        </Button>
                    </div>
                    <pre className="overflow-x-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3.5 font-mono text-[11.5px] leading-relaxed text-[var(--text-primary)]">
                        {activeSnippet.code}
                    </pre>
                </div>
            </Section>

            {/* Collapsible Command Reference */}
            <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                <button
                    type="button"
                    onClick={() => setCatalogOpen((o) => !o)}
                    className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                >
                    <div>
                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                            Command Reference ({commands.length})
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            All commands available across MCP, CLI, Automations, and HTTP API
                        </div>
                    </div>
                    <ChevronDown
                        className={`h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                            catalogOpen ? "rotate-180" : ""
                        }`}
                    />
                </button>
                {catalogOpen && (
                    <div className="space-y-3 border-t border-[var(--border-subtle)] p-4 sm:p-5">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="search"
                                value={cmdSearch}
                                onChange={(e) => setCmdSearch(e.target.value)}
                                placeholder="Search commands…"
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-3 pl-9 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {filteredCommands.map((cmd) => (
                                <div
                                    key={cmd.name}
                                    className="flex flex-wrap items-center justify-between gap-2 py-2.5 text-xs first:pt-0 last:pb-0"
                                >
                                    <div className="min-w-0">
                                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                                            {cmd.name}
                                        </span>
                                        <span className="ml-2 text-[var(--text-secondary)]">
                                            {cmd.description}
                                        </span>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Badge tone="info">{cmd.required_scope}</Badge>
                                        {cmd.requires_confirmation && <Badge tone="warn">Confirm</Badge>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}
            </section>
        </div>
    );
}
