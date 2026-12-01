import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDown, Search, ShieldCheck, ShieldOff } from "lucide-react";
import { api } from "../api/client";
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

    const [filter, setFilter] = useState<"all" | "quarantined">("all");
    const [search, setSearch] = useState("");
    const [portsOpen, setPortsOpen] = useState(false);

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
        <div className="w-full space-y-5 pb-8">
            <PageHeader
                title="Security & Access"
                description="Review vault encryption, block or restore individual devices, and reference local firewall ports."
            />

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
                title="Device Access"
                subtitle="Temporarily block a misbehaving device from Sentinel commands without removing it."
                actions={
                    <div className="inline-flex rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-0.5 text-xs">
                        <button
                            type="button"
                            onClick={() => setFilter("all")}
                            className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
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
                            className={`cursor-pointer rounded-md px-2.5 py-1 font-medium transition ${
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

            {/* Collapsible Local Ports Reference */}
            <section className="sentinel-surface-card overflow-hidden rounded-2xl">
                <button
                    type="button"
                    onClick={() => setPortsOpen((o) => !o)}
                    className="flex min-h-[52px] w-full cursor-pointer items-center justify-between gap-3 px-4 py-3 text-left sm:px-5"
                >
                    <div>
                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                            Local Network Ports Reference
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            {networkRows.length} ports used by Sentinel integrations for firewall/VLAN rules
                        </div>
                    </div>
                    <ChevronDown
                        className={`h-4.5 w-4.5 shrink-0 text-[var(--text-muted)] transition-transform ${
                            portsOpen ? "rotate-180" : ""
                        }`}
                    />
                </button>
                {portsOpen && (
                    <div className="divide-y divide-[var(--border-subtle)] border-t border-[var(--border-subtle)] px-4 py-2 sm:px-5">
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
                )}
            </section>
        </div>
    );
}
