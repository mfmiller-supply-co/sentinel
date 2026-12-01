import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Copy, ExternalLink, Trash2 } from "lucide-react";
import { api, type CreatedToken, type PermissionScope } from "../api/client";
import { Badge, Button, PageHeader, Section } from "../components/ui";

const ALL_SCOPES: PermissionScope[] = ["observe", "control", "security", "admin"];

export function AiApiPage() {
    const qc = useQueryClient();
    const { data: tokens = [] } = useQuery({ queryKey: ["tokens"], queryFn: api.listTokens });
    const { data: commands = [] } = useQuery({ queryKey: ["commands"], queryFn: api.listCommands });

    const [name, setName] = useState("");
    const [agentType, setAgentType] = useState("mcp");
    const [scopes, setScopes] = useState<PermissionScope[]>(["observe"]);
    const [justCreated, setJustCreated] = useState<CreatedToken | null>(null);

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
                    <a
                        href="/api/v1/openapi.json"
                        target="_blank"
                        rel="noreferrer"
                        className="inline-flex items-center gap-1.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-1.5 text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                    >
                        OpenAPI 3.1 JSON <ExternalLink className="h-3.5 w-3.5" />
                    </a>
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
                title="MCP Transport Setup"
                subtitle="Official Rust rmcp v3 over stdio or authenticated Streamable HTTP"
            >
                <div className="grid gap-4 md:grid-cols-2">
                    <div>
                        <div className="mb-1 text-xs font-medium">Local Stdio (Claude Desktop / IDE)</div>
                        <pre className="overflow-x-auto rounded bg-[var(--bg-subtle)] p-3 font-mono text-[11px]">
                            {`SENTINEL_AGENT_TOKEN=snt_tok_... \\
sentinel mcp stdio`}
                        </pre>
                    </div>
                    <div>
                        <div className="mb-1 text-xs font-medium">Authenticated Streamable HTTP</div>
                        <pre className="overflow-x-auto rounded bg-[var(--bg-subtle)] p-3 font-mono text-[11px]">
                            {`POST ${window.location.origin}/mcp
Authorization: Bearer snt_tok_...`}
                        </pre>
                    </div>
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
