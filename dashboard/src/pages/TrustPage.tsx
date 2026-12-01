import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    createColumnHelper,
    flexRender,
    getCoreRowModel,
    getSortedRowModel,
    useReactTable,
    type SortingState,
} from "@tanstack/react-table";
import { ArrowUpDown } from "lucide-react";
import { api, type TrustState } from "../api/client";
import { Badge, Button, MetricStrip, PageHeader, Section, healthTone } from "../components/ui";

interface NetworkReqRow {
    id: string;
    provider: string;
    direction: string;
    endpoint: string;
    target: string;
    purpose: string;
}

const reqColHelper = createColumnHelper<NetworkReqRow>();

const NETWORK_REQ_COLUMNS = [
    reqColHelper.accessor("provider", {
        header: "Provider",
        cell: (info) => <span className="font-medium text-[var(--text-primary)]">{info.getValue()}</span>,
    }),
    reqColHelper.accessor("direction", {
        header: "Direction",
        cell: (info) => <Badge>{info.getValue()}</Badge>,
    }),
    reqColHelper.accessor("endpoint", {
        header: "Protocol / Port",
        cell: (info) => <span className="font-mono text-[12px]">{info.getValue()}</span>,
    }),
    reqColHelper.accessor("target", {
        header: "Target",
        cell: (info) => info.getValue(),
    }),
    reqColHelper.accessor("purpose", {
        header: "Purpose",
        cell: (info) => <span className="text-[var(--text-secondary)]">{info.getValue()}</span>,
    }),
];

export function TrustPage() {
    const qc = useQueryClient();
    const [sorting, setSorting] = useState<SortingState>([{ id: "provider", desc: false }]);
    const { data: posture } = useQuery({
        queryKey: ["security-posture"],
        queryFn: api.securityPosture,
    });
    const { data: resources = [] } = useQuery({ queryKey: ["resources"], queryFn: api.listResources });
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
    });

    const trustMut = useMutation({
        mutationFn: (v: { id: string; trust_state: TrustState }) =>
            api.updateResourceTrust(v.id, v.trust_state),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["security-posture"] });
        },
    });

    const networkRows = useMemo<NetworkReqRow[]>(
        () =>
            descriptors.flatMap((d) =>
                (d.network_requirements ?? []).map((req, idx) => ({
                    id: `${d.provider_key}-${idx}`,
                    provider: d.display_name,
                    direction: req.direction,
                    endpoint: `${req.protocol} :${req.port}`,
                    target: req.target,
                    purpose: req.purpose,
                })),
            ),
        [descriptors],
    );

    const table = useReactTable({
        data: networkRows,
        columns: NETWORK_REQ_COLUMNS,
        state: { sorting },
        onSortingChange: setSorting,
        getCoreRowModel: getCoreRowModel(),
        getSortedRowModel: getSortedRowModel(),
    });

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="Trust, Isolation & Policy"
                description="Default-deny resource trust lifecycle, encrypted credential vault posture, policy violation monitoring, and VLAN connectivity declarations."
            />

            <MetricStrip
                items={[
                    {
                        label: "Policy Engine",
                        value: posture?.default_deny_enforced ? "Default-Deny" : "Permissive",
                        hint: "all transports",
                    },
                    {
                        label: "Credential Vault",
                        value: posture?.vault_encrypted_at_rest ? "ChaCha20-Poly1305" : "Unencrypted",
                        hint: "key separated",
                    },
                    {
                        label: "Policy Violations",
                        value: posture?.policy_violations_recent ?? 0,
                        hint: `${posture?.quarantined_resources ?? 0} quarantined`,
                    },
                    {
                        label: "Scoped Tokens",
                        value: `${posture?.active_tokens ?? 0} active`,
                        hint: `${posture?.revoked_tokens ?? 0} revoked`,
                    },
                ]}
            />

            <Section
                title="Resource Trust Governance"
                subtitle="Quarantine or revoke misbehaving devices immediately without restarting Sentinel"
            >
                <div className="divide-y divide-[var(--border-subtle)]">
                    {resources.map((r) => (
                        <div
                            key={r.id}
                            className="flex flex-wrap items-center justify-between gap-2 py-3 text-[13.5px] first:pt-0 last:pb-0 sm:py-2.5 sm:text-xs"
                        >
                            <div>
                                <span className="font-medium text-[var(--text-primary)]">{r.name}</span>
                                <span className="ml-2 text-[var(--text-muted)]">{r.kind}</span>
                            </div>
                            <div className="flex items-center gap-2">
                                <Badge tone={healthTone(r.trust_state)}>{r.trust_state}</Badge>
                                {r.trust_state !== "quarantined" ? (
                                    <Button
                                        size="sm"
                                        variant="danger"
                                        onClick={() =>
                                            trustMut.mutate({ id: r.id, trust_state: "quarantined" })
                                        }
                                    >
                                        Quarantine
                                    </Button>
                                ) : (
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        onClick={() =>
                                            trustMut.mutate({ id: r.id, trust_state: "authorized" })
                                        }
                                    >
                                        Restore Trust
                                    </Button>
                                )}
                            </div>
                        </div>
                    ))}
                </div>
            </Section>

            <Section
                title="Declared Integration Network Requirements"
                subtitle="Router/firewall remains authoritative; Sentinel documents exact ports & VLAN paths without silently mutating firewall rules"
            >
                {/* Mobile stacked cards */}
                <div className="space-y-2.5 md:hidden">
                    {networkRows.map((row) => (
                        <div
                            key={row.id}
                            className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5 text-[13.5px]"
                        >
                            <div className="flex items-center justify-between gap-2">
                                <span className="font-semibold text-[var(--text-primary)]">
                                    {row.provider}
                                </span>
                                <Badge>{row.direction}</Badge>
                            </div>
                            <div className="mt-1.5 font-mono text-[12px] text-[var(--accent)]">
                                {row.endpoint} → {row.target}
                            </div>
                            <p className="mt-1 text-[13px] text-[var(--text-secondary)]">{row.purpose}</p>
                        </div>
                    ))}
                </div>

                {/* Desktop sortable TanStack Table */}
                <div className="hidden overflow-x-auto md:block">
                    <table className="w-full text-left text-xs">
                        <thead>
                            {table.getHeaderGroups().map((hg) => (
                                <tr
                                    key={hg.id}
                                    className="border-b border-[var(--border-subtle)] text-[11px] uppercase tracking-wider text-[var(--text-muted)]"
                                >
                                    {hg.headers.map((header) => (
                                        <th key={header.id} className="py-2 pr-3 font-medium">
                                            <button
                                                type="button"
                                                onClick={header.column.getToggleSortingHandler()}
                                                className="inline-flex cursor-pointer items-center gap-1 hover:text-[var(--text-primary)]"
                                            >
                                                {flexRender(
                                                    header.column.columnDef.header,
                                                    header.getContext(),
                                                )}
                                                <ArrowUpDown className="h-3 w-3 opacity-60" />
                                            </button>
                                        </th>
                                    ))}
                                </tr>
                            ))}
                        </thead>
                        <tbody className="divide-y divide-[var(--border-subtle)]">
                            {table.getRowModel().rows.map((row) => (
                                <tr key={row.id} className="hover:bg-[var(--bg-hover)]/50">
                                    {row.getVisibleCells().map((cell) => (
                                        <td key={cell.id} className="py-2.5 pr-3">
                                            {flexRender(cell.column.columnDef.cell, cell.getContext())}
                                        </td>
                                    ))}
                                </tr>
                            ))}
                        </tbody>
                    </table>
                </div>
            </Section>
        </div>
    );
}
