import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Activity,
    BellRing,
    CheckCircle2,
    Clock,
    ShieldAlert,
    ShieldBan,
    ShieldCheck,
    X,
} from "lucide-react";
import { api, type ActionApprovalRecord, type FirewallFlowEntry } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, HapticTapButton } from "./ui";

function relTime(iso: string): string {
    const diffSec = Math.max(0, Math.round((Date.now() - new Date(iso).getTime()) / 1000));
    if (diffSec < 60) return `${diffSec}s ago`;
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
}

/**
 * Lock-Screen Push Approval Drawer/Modal + Live UniFi-style Firewall Flows Table.
 * Automatically intercepts `/trust?approval=<id>&decision=approve|deny` deep links from iPhone push alerts.
 */
export function FirewallApprovalsAndFlows({
    onCreateRuleFromFlow,
}: {
    onCreateRuleFromFlow?: (flow: FirewallFlowEntry, effect: "deny" | "require_approval") => void;
}) {
    const qc = useQueryClient();
    const [deepLinkApprovalId, setDeepLinkApprovalId] = useState<string | null>(() => {
        if (typeof window === "undefined") return null;
        return new URLSearchParams(window.location.search).get("approval");
    });
    const [deepLinkHint, setDeepLinkHint] = useState<"approve" | "deny" | null>(() => {
        if (typeof window === "undefined") return null;
        const d = new URLSearchParams(window.location.search).get("decision");
        return d === "approve" || d === "deny" ? d : null;
    });

    const { data: approvals = [] } = useQuery({
        queryKey: ["firewall-approvals"],
        queryFn: api.listActionApprovals,
        refetchInterval: 8_000,
    });

    const { data: flows = [] } = useQuery({
        queryKey: ["firewall-flows"],
        queryFn: api.listFirewallFlows,
        refetchInterval: 8_000,
    });

    const pendingApprovals = useMemo(() => approvals.filter((a) => a.status === "pending"), [approvals]);

    const activeDeepLinkApproval = useMemo(
        () => (deepLinkApprovalId ? (approvals.find((a) => a.id === deepLinkApprovalId) ?? null) : null),
        [approvals, deepLinkApprovalId],
    );

    useEffect(() => {
        if (!deepLinkApprovalId || typeof window === "undefined") return;
        const params = new URLSearchParams(window.location.search);
        if (params.has("approval") || params.has("decision")) {
            params.delete("approval");
            params.delete("decision");
            const next = `${window.location.pathname}${params.toString() ? `?${params.toString()}` : ""}`;
            window.history.replaceState({}, "", next);
        }
    }, [deepLinkApprovalId]);

    const testPushMut = useMutation({
        mutationFn: api.sendTestPushApproval,
        onSuccess: (rec) => {
            hapticTap("success");
            void qc.invalidateQueries({ queryKey: ["firewall-approvals"] });
            void qc.invalidateQueries({ queryKey: ["firewall-flows"] });
            setDeepLinkApprovalId(rec.id);
            toast.ok(
                rec.push_delivered > 0
                    ? `Sent real Lock-Screen Push Approval to ${rec.push_delivered} device${rec.push_delivered === 1 ? "" : "s"}!`
                    : "Created pending approval (enable Web Push in Settings → Alerts & App to receive on iPhone Lock Screen).",
            );
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not send test push approval");
        },
    });

    const resolveMut = useMutation({
        mutationFn: ({
            id,
            approve,
            create_block_rule,
        }: {
            id: string;
            approve: boolean;
            create_block_rule?: boolean;
        }) => api.resolveActionApproval(id, { approve, create_block_rule }),
        onSuccess: (res, vars) => {
            hapticTap("success");
            toast.ok(
                vars.approve
                    ? `Approved & executed: ${res.summary}`
                    : vars.create_block_rule
                      ? `Denied & blocked '${res.tool_name}' permanently`
                      : `Denied: ${res.summary}`,
            );
            setDeepLinkApprovalId(null);
            setDeepLinkHint(null);
            void qc.invalidateQueries({ queryKey: ["firewall-approvals"] });
            void qc.invalidateQueries({ queryKey: ["firewall-flows"] });
            void qc.invalidateQueries({ queryKey: ["policies"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to resolve approval");
        },
    });

    const renderApprovalCard = (item: ActionApprovalRecord, highlighted = false) => {
        const isPending = item.status === "pending";
        return (
            <div
                key={item.id}
                className={`space-y-3 rounded-2xl border p-4 ${
                    highlighted
                        ? "border-[var(--status-warn)]/70 bg-[var(--status-warn-bg)] shadow-lg"
                        : isPending
                          ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/60"
                          : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70"
                }`}
            >
                <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 space-y-0.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                            <Badge
                                tone={
                                    isPending
                                        ? "warn"
                                        : item.status === "approved"
                                          ? "ok"
                                          : item.status === "denied"
                                            ? "err"
                                            : "neutral"
                                }
                            >
                                {item.status.toUpperCase()}
                            </Badge>
                            <span className="font-mono text-[11px] font-semibold text-[var(--accent)]">
                                {item.ai_provider}
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                                · {relTime(item.created_at)}
                            </span>
                        </div>
                        <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                            {item.summary}
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                            Tool:{" "}
                            <code className="font-mono text-[var(--text-secondary)]">{item.tool_name}</code>
                            {item.policy_name ? ` · Matched: ${item.policy_name}` : ""}
                            {item.push_delivered > 0 ? ` · Push sent (${item.push_delivered})` : ""}
                        </div>
                    </div>
                </div>

                {item.arguments && Object.keys(item.arguments).length > 0 && (
                    <pre className="max-h-28 overflow-auto rounded-xl bg-[var(--bg-terminal)] px-3 py-2 font-mono text-[11px] text-[var(--text-secondary)]">
                        {JSON.stringify(item.arguments, null, 2)}
                    </pre>
                )}

                {isPending ? (
                    <div className="flex flex-wrap items-center gap-2 pt-0.5">
                        <HapticTapButton
                            disabled={resolveMut.isPending}
                            hapticStyle="success"
                            onClick={() => resolveMut.mutate({ id: item.id, approve: true })}
                            className={`inline-flex min-h-[44px] sm:min-h-[40px] flex-1 cursor-pointer items-center justify-center gap-1.5 rounded-xl px-3.5 text-[12.5px] font-bold transition active:scale-95 ${
                                deepLinkHint === "approve"
                                    ? "bg-[var(--status-ok)] text-[var(--accent-fg)] ring-2 ring-[var(--status-ok)]"
                                    : "bg-[var(--status-ok)] text-[var(--accent-fg)] hover:brightness-105"
                            }`}
                        >
                            <CheckCircle2 className="h-4 w-4" />
                            <span>Approve &amp; Run</span>
                        </HapticTapButton>
                        <HapticTapButton
                            disabled={resolveMut.isPending}
                            hapticStyle="medium"
                            onClick={() => resolveMut.mutate({ id: item.id, approve: false })}
                            className={`inline-flex min-h-[44px] sm:min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-3.5 text-[12.5px] font-semibold transition active:scale-95 ${
                                deepLinkHint === "deny"
                                    ? "border-[var(--status-err)] bg-[var(--status-err-bg)] text-[var(--status-err)] ring-2 ring-[var(--status-err)]"
                                    : "border-[var(--status-err)]/40 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                            }`}
                        >
                            <X className="h-4 w-4" />
                            <span>Deny</span>
                        </HapticTapButton>
                        <HapticTapButton
                            disabled={resolveMut.isPending}
                            hapticStyle="heavy"
                            onClick={() =>
                                resolveMut.mutate({
                                    id: item.id,
                                    approve: false,
                                    create_block_rule: true,
                                })
                            }
                            className="inline-flex min-h-[44px] sm:min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-semibold text-[var(--text-secondary)] active:scale-95"
                        >
                            <ShieldBan className="h-3.5 w-3.5 text-[var(--status-err)]" />
                            <span>Always Block</span>
                        </HapticTapButton>
                    </div>
                ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 text-[11.5px] text-[var(--text-muted)]">
                        <span>
                            {item.resolved_by ? `Resolved by ${item.resolved_by}` : "Auto-expired"}
                            {item.resolved_at ? ` · ${relTime(item.resolved_at)}` : ""}
                        </span>
                    </div>
                )}
            </div>
        );
    };

    return (
        <div className="space-y-5">
            {/* Deep-link Lock-Screen Push Approval Focus Sheet */}
            {activeDeepLinkApproval && (
                <div
                    className="fixed inset-0 z-[85] flex items-end justify-center p-3 sm:items-center"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Firewall Push Approval"
                >
                    <div
                        className="sentinel-backdrop-in fixed inset-0 bg-black/65 backdrop-blur-xs"
                        onClick={() => setDeepLinkApprovalId(null)}
                        aria-hidden="true"
                    />
                    <div className="sentinel-sheet-in sentinel-glass-sheet relative z-10 w-full max-w-lg space-y-3 rounded-[26px] border border-[var(--status-warn)]/45 p-5 shadow-2xl">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-2">
                                <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--status-warn-bg)] text-[var(--status-warn)]">
                                    <BellRing className="h-4.5 w-4.5" />
                                </span>
                                <div>
                                    <div className="text-[15px] font-bold text-[var(--text-primary)]">
                                        Firewall Approval Request
                                    </div>
                                    <div className="text-[11.5px] text-[var(--text-muted)]">
                                        Triggered by a Require Approval policy rule
                                    </div>
                                </div>
                            </div>
                            <button
                                type="button"
                                onClick={() => setDeepLinkApprovalId(null)}
                                aria-label="Close approval sheet"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                            >
                                <X className="h-4.5 w-4.5" />
                            </button>
                        </div>
                        {renderApprovalCard(activeDeepLinkApproval, true)}
                    </div>
                </div>
            )}

            {/* Header + Send Test Push Approval */}
            <div className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
                            <BellRing className="h-4 w-4 text-[var(--accent)]" />
                            <span>Lock-Screen Push Approvals</span>
                            {pendingApprovals.length > 0 && (
                                <Badge tone="warn">{pendingApprovals.length} pending</Badge>
                            )}
                        </div>
                        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                            Any AI agent, MCP client, or automation matching a{" "}
                            <strong>Require Approval</strong> policy immediately buzzes your iPhone Lock
                            Screen for 1-tap Approve or Deny.
                        </p>
                    </div>
                    <Button
                        size="sm"
                        variant="primary"
                        disabled={testPushMut.isPending}
                        onClick={() => testPushMut.mutate()}
                    >
                        <BellRing className="h-3.5 w-3.5" />
                        Send Test Lock-Screen Push
                    </Button>
                </div>

                {approvals.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-4 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                        No firewall approval requests yet. Add a <strong>Require Approval</strong> AI rule (or
                        tap <strong>Send Test Lock-Screen Push</strong> above) to verify instant iPhone
                        delivery.
                    </div>
                ) : (
                    <div className="space-y-2.5">
                        {approvals.slice(0, 12).map((a) => renderApprovalCard(a))}
                    </div>
                )}
            </div>

            {/* Live UniFi-Style Firewall Traffic Flows */}
            <div className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <div className="flex items-center gap-2 text-[15px] font-semibold text-[var(--text-primary)]">
                            <Activity className="h-4 w-4 text-[var(--status-ok)]" />
                            <span>Live Firewall Flows</span>
                            <Badge tone="neutral">{flows.length}</Badge>
                        </div>
                        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                            Real-time policy evaluation feed across AI agents, MCP tools, and approvals. Tap
                            any flow to create an instant Block or Require Approval rule.
                        </p>
                    </div>
                </div>

                {flows.length === 0 ? (
                    <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 px-4 py-6 text-center text-[12.5px] text-[var(--text-muted)]">
                        No firewall flows recorded since last restart. Run a Sentinel AI command or Packet
                        Tracer test to watch live policy hits stream in here.
                    </div>
                ) : (
                    <div className="space-y-2">
                        {flows.slice(0, 40).map((flow) => (
                            <div
                                key={flow.id}
                                className="flex flex-col gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-3.5 py-2.5 sm:flex-row sm:items-center sm:justify-between"
                            >
                                <div className="min-w-0 space-y-0.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        {flow.requires_approval ? (
                                            <Badge tone="warn">
                                                <ShieldAlert className="h-3 w-3" />
                                                Approve
                                            </Badge>
                                        ) : flow.allowed ? (
                                            <Badge tone="ok">
                                                <ShieldCheck className="h-3 w-3" />
                                                {flow.dry_run ? "Dry-Run" : "Allow"}
                                            </Badge>
                                        ) : (
                                            <Badge tone="err">
                                                <ShieldBan className="h-3 w-3" />
                                                Block
                                            </Badge>
                                        )}
                                        <span className="font-mono text-[11.5px] font-semibold text-[var(--text-primary)]">
                                            {flow.target_id}
                                        </span>
                                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                            {flow.source_zone} → {flow.dest_zone}
                                        </span>
                                    </div>
                                    <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                        <span className="font-semibold text-[var(--text-secondary)]">
                                            {flow.subject}
                                        </span>
                                        {" · "}
                                        {flow.policy_name || flow.reason}
                                    </div>
                                </div>

                                <div className="flex shrink-0 items-center gap-1.5">
                                    <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--text-muted)]">
                                        <Clock className="h-3 w-3" />
                                        {relTime(flow.timestamp)}
                                    </span>
                                    {onCreateRuleFromFlow && flow.target_type === "ai_tool" && (
                                        <>
                                            <button
                                                type="button"
                                                onClick={() => onCreateRuleFromFlow(flow, "require_approval")}
                                                className="cursor-pointer rounded-lg border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-2 py-1 text-[10.5px] font-semibold text-[var(--status-warn)] hover:opacity-90"
                                            >
                                                + Approve
                                            </button>
                                            <button
                                                type="button"
                                                onClick={() => onCreateRuleFromFlow(flow, "deny")}
                                                className="cursor-pointer rounded-lg border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-2 py-1 text-[10.5px] font-semibold text-[var(--status-err)] hover:opacity-90"
                                            >
                                                + Block
                                            </button>
                                        </>
                                    )}
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
