import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Lock, Search, Shield, ShieldCheck, ShieldOff } from "lucide-react";
import { api } from "../api/client";
import { AccessFirewallPanel } from "../components/AccessFirewallPanel";
import { Badge, Button, MetricStrip, PageHeader, Section, healthTone } from "../components/ui";
import { toast } from "../store/toastStore";

export function TrustPage() {
    const qc = useQueryClient();
    const { data: posture } = useQuery({
        queryKey: ["security-posture"],
        queryFn: api.securityPosture,
    });
    const { data: resources = [] } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
    });

    const [sectionTab, setSectionTab] = useState<"firewall" | "quarantine" | "vault">("firewall");
    const [filter, setFilter] = useState<"all" | "quarantined">("all");
    const [search, setSearch] = useState("");

    const trustMut = useMutation({
        mutationFn: ({ id, trust_state }: { id: string; trust_state: "authorized" | "quarantined" }) =>
            api.updateResourceTrust(id, trust_state),
        onSuccess: (_res, vars) => {
            toast.ok(
                vars.trust_state === "quarantined"
                    ? "Device quarantined — commands blocked"
                    : "Device access restored",
            );
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["security-posture"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not update device trust");
        },
    });

    const quarantinedCount = useMemo(
        () => resources.filter((r) => r.trust_state === "quarantined").length,
        [resources],
    );

    const visibleResources = useMemo(() => {
        const q = search.trim().toLowerCase();
        return resources
            .filter((r) => (filter === "quarantined" ? r.trust_state === "quarantined" : true))
            .filter(
                (r) =>
                    !q ||
                    r.name.toLowerCase().includes(q) ||
                    r.kind.toLowerCase().includes(q) ||
                    (r.model ?? "").toLowerCase().includes(q),
            );
    }, [resources, filter, search]);

    const networkRows = useMemo(
        () =>
            descriptors.flatMap((d) =>
                (d.network_requirements ?? []).map((req, idx) => ({
                    id: `${d.provider_key}-${idx}`,
                    provider: d.display_name,
                    direction: req.direction,
                    endpoint: `${req.protocol.toUpperCase()}${req.port ? `:${req.port}` : ""}`,
                    target: req.target,
                    purpose: req.purpose,
                })),
            ),
        [descriptors],
    );

    return (
        <div className="w-full min-w-0 space-y-5 pb-8">
            <div className="flex min-w-0 flex-col gap-3 lg:flex-row lg:items-end lg:justify-between">
                <PageHeader
                    title="Security & Access"
                    description="UniFi-style Zone Firewall, AI & MCP guardrails, device quarantine, vault encryption, and local port reference."
                />

                <div className="no-scrollbar flex max-w-full min-w-0 shrink-0 gap-1 overflow-x-auto rounded-2xl bg-[var(--bg-subtle)] p-1">
                    {(
                        [
                            { id: "firewall", label: "Firewall & Policies", icon: Shield },
                            {
                                id: "quarantine",
                                label:
                                    quarantinedCount > 0
                                        ? `Quarantine (${quarantinedCount})`
                                        : "Device Quarantine",
                                icon: ShieldOff,
                            },
                            { id: "vault", label: "Vault & Ports", icon: Lock },
                        ] as const
                    ).map((t) => {
                        const Icon = t.icon;
                        const active = sectionTab === t.id;
                        return (
                            <button
                                key={t.id}
                                type="button"
                                onClick={() => setSectionTab(t.id)}
                                className={`inline-flex min-h-[44px] sm:min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl px-3.5 text-[12.5px] font-semibold whitespace-nowrap transition ${
                                    active
                                        ? "bg-[var(--bg-surface-solid)] text-[var(--text-primary)] shadow-xs"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon
                                    className={`h-3.5 w-3.5 shrink-0 ${
                                        active ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                    }`}
                                />
                                <span>{t.label}</span>
                            </button>
                        );
                    })}
                </div>
            </div>

            {sectionTab === "firewall" && <AccessFirewallPanel />}

            {sectionTab === "quarantine" && (
                <Section
                    title="Device Command Quarantine"
                    subtitle="Temporarily isolate any misbehaving smart-home device from Sentinel commands without removing it."
                    actions={
                        <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
                            <button
                                type="button"
                                onClick={() => setFilter("all")}
                                className={`min-h-[44px] sm:min-h-0 cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                                    filter === "all"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                All ({resources.length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setFilter("quarantined")}
                                className={`min-h-[44px] sm:min-h-0 cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
                                    filter === "quarantined"
                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                Quarantined ({quarantinedCount})
                            </button>
                        </div>
                    }
                >
                    <div className="space-y-3">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="search"
                                value={search}
                                onChange={(e) => setSearch(e.target.value)}
                                placeholder="Filter devices by name or type…"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-3 pl-9 text-[13.5px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                            />
                        </div>

                        {visibleResources.length === 0 ? (
                            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] py-6 text-center text-xs text-[var(--text-muted)]">
                                {filter === "quarantined"
                                    ? "No devices are quarantined."
                                    : "No matching devices."}
                            </div>
                        ) : (
                            <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4">
                                {visibleResources.map((r) => {
                                    const isQuarantined = r.trust_state === "quarantined";
                                    return (
                                        <div
                                            key={r.id}
                                            className={`flex flex-col justify-between gap-3 rounded-xl border p-3.5 text-xs transition ${
                                                isQuarantined
                                                    ? "border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/30"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35"
                                            }`}
                                        >
                                            <div className="min-w-0">
                                                <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                    {r.name}
                                                </div>
                                                <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {r.kind.replace(/_/g, " ")}
                                                    {r.model ? ` · ${r.model}` : ""}
                                                </div>
                                            </div>
                                            <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                                <Badge tone={healthTone(r.trust_state)}>
                                                    {isQuarantined ? "Quarantined" : "Trusted"}
                                                </Badge>
                                                {isQuarantined ? (
                                                    <Button
                                                        size="sm"
                                                        variant="primary"
                                                        disabled={trustMut.isPending}
                                                        onClick={() =>
                                                            trustMut.mutate({
                                                                id: r.id,
                                                                trust_state: "authorized",
                                                            })
                                                        }
                                                    >
                                                        <ShieldCheck className="h-3.5 w-3.5" />
                                                        Restore
                                                    </Button>
                                                ) : (
                                                    <Button
                                                        size="sm"
                                                        variant="ghost"
                                                        disabled={trustMut.isPending}
                                                        onClick={() =>
                                                            trustMut.mutate({
                                                                id: r.id,
                                                                trust_state: "quarantined",
                                                            })
                                                        }
                                                        className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                                    >
                                                        <ShieldOff className="h-3.5 w-3.5" />
                                                        Block
                                                    </Button>
                                                )}
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                </Section>
            )}

            {sectionTab === "vault" && (
                <div className="space-y-4">
                    <MetricStrip
                        items={[
                            {
                                label: "Access Control",
                                value: posture?.default_deny_enforced ? "Strict" : "Open",
                                hint: "default-deny enforced",
                            },
                            {
                                label: "Secrets Vault",
                                value: posture?.vault_encrypted_at_rest ? "Encrypted" : "Plaintext",
                                hint: "ChaCha20-Poly1305",
                            },
                            {
                                label: "Quarantined",
                                value: quarantinedCount,
                                hint: `${posture?.policy_violations_recent ?? 0} recent blocks`,
                            },
                            {
                                label: "API Tokens",
                                value: `${posture?.active_tokens ?? 0} active`,
                                hint: `${posture?.revoked_tokens ?? 0} revoked`,
                            },
                        ]}
                    />

                    <Section
                        title="Local Network Ports Reference"
                        subtitle={`${networkRows.length} ports used by Sentinel integrations for UniFi VLAN & router firewall rules.`}
                    >
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {networkRows.map((row) => (
                                <div
                                    key={row.id}
                                    className="flex flex-col gap-1 py-2.5 text-xs sm:flex-row sm:items-center sm:justify-between sm:gap-4"
                                >
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-2">
                                            <span className="font-semibold text-[var(--text-primary)]">
                                                {row.provider}
                                            </span>
                                            <span className="font-mono text-[11px] text-[var(--accent)]">
                                                {row.endpoint}
                                            </span>
                                            <Badge>{row.direction}</Badge>
                                        </div>
                                        <p className="mt-0.5 text-[var(--text-muted)]">{row.purpose}</p>
                                    </div>
                                    <span className="shrink-0 font-mono text-[11px] text-[var(--text-secondary)]">
                                        {row.target}
                                    </span>
                                </div>
                            ))}
                        </div>
                    </Section>
                </div>
            )}
        </div>
    );
}
