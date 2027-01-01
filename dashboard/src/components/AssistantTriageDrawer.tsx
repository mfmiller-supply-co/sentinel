import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    BellRing,
    Check,
    CheckCheck,
    CheckCircle2,
    FileDiff,
    MessageSquare,
    RotateCcw,
    ShieldAlert,
    ShieldCheck,
    Sparkles,
    X,
} from "lucide-react";
import { aiKnowledgeApi, type AiRunbookPatchRevision, type AiTriageBrief } from "../api/aiKnowledgeApi";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { HapticTapButton } from "./ui";

interface AssistantTriageDrawerProps {
    onInvestigateInChat: (prompt: string) => void;
    hiddenInHouseholdMode?: boolean;
}

export function AssistantTriageDrawer({
    onInvestigateInChat,
    hiddenInHouseholdMode = false,
}: AssistantTriageDrawerProps) {
    const qc = useQueryClient();
    const [open, setOpen] = useState(false);
    const [tab, setTab] = useState<"briefs" | "revisions">("briefs");
    const [expandedDiffId, setExpandedDiffId] = useState<string | null>(null);

    const handleClose = useCallback(() => setOpen(false), []);

    const sheetSwipe = useSwipeToDismiss({
        onDismiss: handleClose,
        enabled: open,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.22,
        mobileOnly: true,
    });

    const { data } = useQuery({
        queryKey: ["ai-triage-briefs"],
        queryFn: () => aiKnowledgeApi.listTriageBriefs(),
        staleTime: 25_000,
        refetchInterval: 45_000,
        retry: false,
        enabled: !hiddenInHouseholdMode,
    });

    const { data: revData } = useQuery({
        queryKey: ["ai-runbook-revisions"],
        queryFn: () => aiKnowledgeApi.listRunbookRevisions(),
        staleTime: 25_000,
        refetchInterval: open ? 20_000 : 60_000,
        retry: false,
        enabled: !hiddenInHouseholdMode,
    });

    const statusMut = useMutation({
        mutationFn: ({ id, status }: { id: string; status: "acknowledged" | "dismissed" }) =>
            aiKnowledgeApi.updateTriageBriefStatus(id, status),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-triage-briefs"] });
        },
        onError: () => toast.err("Could not update triage brief"),
    });

    const ackAllMut = useMutation({
        mutationFn: async (ids: string[]) => {
            await Promise.all(ids.map((id) => aiKnowledgeApi.updateTriageBriefStatus(id, "acknowledged")));
            return ids.length;
        },
        onSuccess: (count) => {
            hapticTap("success");
            toast.ok(`Acknowledged ${count} triage brief${count === 1 ? "" : "s"}`);
            void qc.invalidateQueries({ queryKey: ["ai-triage-briefs"] });
        },
        onError: () => toast.err("Could not acknowledge all triage briefs"),
    });

    const promoteMut = useMutation({
        mutationFn: (id: string) => aiKnowledgeApi.promoteRunbookRevision(id),
        onSuccess: (res) => {
            hapticTap("success");
            toast.ok(
                typeof res.summary === "string"
                    ? res.summary
                    : "Promoted Runbook revision to authoritative manual",
            );
            void qc.invalidateQueries({ queryKey: ["ai-runbook-revisions"] });
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not promote revision"),
    });

    const rollbackMut = useMutation({
        mutationFn: (id: string) => aiKnowledgeApi.rollbackRunbookRevision(id),
        onSuccess: (res) => {
            hapticTap("success");
            toast.ok(typeof res.summary === "string" ? res.summary : "Rolled back Runbook file and vectors");
            void qc.invalidateQueries({ queryKey: ["ai-runbook-revisions"] });
            void qc.invalidateQueries({ queryKey: ["runbook-pages"] });
            void qc.invalidateQueries({ queryKey: ["ai-knowledge-stats"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not roll back revision"),
    });

    if (hiddenInHouseholdMode) return null;

    const briefs = data?.briefs ?? [];
    const openBriefs = briefs.filter((b) => b.status === "open");
    const revisions = revData?.revisions ?? [];
    const pendingRevisions = revisions.filter(
        (r) => r.status === "applied_unpromoted" || r.status === "quarantined",
    );
    const totalBadgeCount = openBriefs.length + pendingRevisions.length;

    if (totalBadgeCount === 0 && !open) return null;

    const hasCritical = openBriefs.some((b) => b.severity === "critical");

    const briefsContent = (
        <div className="space-y-3 pb-2">
            {briefs.length === 0 ? (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-6 text-center text-[12.5px] text-[var(--text-muted)]">
                    No autonomous triage briefs recorded yet.
                </div>
            ) : (
                briefs.map((brief: AiTriageBrief) => {
                    const isOpen = brief.status === "open";
                    const isCrit = brief.severity === "critical";
                    const isWarn = brief.severity === "warning";
                    const firstPrompt = brief.recommended_actions[0]?.prompt;

                    return (
                        <div
                            key={brief.id}
                            className={`space-y-2.5 rounded-2xl border p-3.5 ${
                                !isOpen
                                    ? "border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45 opacity-75"
                                    : isCrit
                                      ? "border-[var(--status-err)]/45 bg-[var(--status-err-bg)]/25"
                                      : isWarn
                                        ? "border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/25"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                            }`}
                        >
                            <div className="flex items-start justify-between gap-2">
                                <div className="flex min-w-0 items-start gap-2">
                                    <span className="mt-0.5 shrink-0">
                                        {isCrit ? (
                                            <ShieldAlert className="h-4 w-4 text-[var(--status-err)]" />
                                        ) : isWarn ? (
                                            <AlertTriangle className="h-4 w-4 text-[var(--status-warn)]" />
                                        ) : (
                                            <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                                        )}
                                    </span>
                                    <div className="min-w-0">
                                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                            {brief.title}
                                        </div>
                                        <div className="font-mono text-[10.5px] tabular-nums text-[var(--text-muted)]">
                                            {brief.trigger_kind.replace(/_/g, " ")} ·{" "}
                                            {new Date(brief.created_at).toLocaleString([], {
                                                month: "short",
                                                day: "numeric",
                                                hour: "numeric",
                                                minute: "2-digit",
                                            })}
                                        </div>
                                    </div>
                                </div>
                                {!isOpen && (
                                    <span className="inline-flex shrink-0 items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-medium capitalize text-[var(--text-muted)]">
                                        <CheckCircle2 className="h-3 w-3 text-[var(--status-ok)]" />
                                        {brief.status}
                                    </span>
                                )}
                            </div>

                            <p className="text-[12px] leading-relaxed text-[var(--text-secondary)]">
                                {brief.summary}
                            </p>

                            {brief.findings.length > 0 && (
                                <div className="space-y-1 rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/70 p-2.5 text-[11.5px]">
                                    {brief.findings.slice(0, 5).map((f, idx) => (
                                        <div
                                            key={idx}
                                            className="flex flex-wrap items-baseline justify-between gap-1"
                                        >
                                            <span className="font-semibold text-[var(--text-primary)]">
                                                {f.label ?? f.source ?? "Signal"}
                                            </span>
                                            <span className="text-[var(--text-secondary)]">{f.detail}</span>
                                        </div>
                                    ))}
                                </div>
                            )}

                            <div className="flex flex-wrap items-center justify-between gap-2 pt-0.5">
                                {firstPrompt && (
                                    <HapticTapButton
                                        hapticStyle="light"
                                        onClick={() => {
                                            setOpen(false);
                                            onInvestigateInChat(firstPrompt);
                                        }}
                                        className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110"
                                    >
                                        <MessageSquare className="h-3.5 w-3.5" />
                                        <span>Continue in Chat</span>
                                    </HapticTapButton>
                                )}
                                {isOpen && (
                                    <div className="flex items-center gap-1.5">
                                        <HapticTapButton
                                            hapticStyle="light"
                                            disabled={statusMut.isPending}
                                            onClick={() => {
                                                hapticTap("light");
                                                statusMut.mutate({
                                                    id: brief.id,
                                                    status: "acknowledged",
                                                });
                                            }}
                                            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                        >
                                            <Check className="h-3 w-3 text-[var(--status-ok)]" />
                                            <span>Ack</span>
                                        </HapticTapButton>
                                        <HapticTapButton
                                            hapticStyle="light"
                                            disabled={statusMut.isPending}
                                            onClick={() => {
                                                hapticTap("light");
                                                statusMut.mutate({
                                                    id: brief.id,
                                                    status: "dismissed",
                                                });
                                            }}
                                            ariaLabel="Dismiss triage brief"
                                            className="inline-flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                        >
                                            <X className="h-3.5 w-3.5" />
                                        </HapticTapButton>
                                    </div>
                                )}
                            </div>
                        </div>
                    );
                })
            )}
        </div>
    );

    const revisionsContent = (
        <div className="space-y-3 pb-2">
            {revisions.length === 0 ? (
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-6 text-center text-[12.5px] text-[var(--text-muted)]">
                    No staged or quarantined Runbook patch revisions yet.
                </div>
            ) : (
                revisions.map((rev: AiRunbookPatchRevision) => {
                    const isReviewable = rev.status === "applied_unpromoted" || rev.status === "quarantined";
                    const canRollback = rev.status === "applied_unpromoted" || rev.status === "promoted";
                    const showDiff = expandedDiffId === rev.id;

                    return (
                        <div
                            key={rev.id}
                            className={`space-y-2 rounded-2xl border p-3.5 ${
                                isReviewable
                                    ? "border-[var(--accent)]/45 bg-[var(--bg-surface)]"
                                    : "border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/45 opacity-80"
                            }`}
                        >
                            <div className="flex flex-wrap items-start justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <FileDiff className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                        <span className="font-mono text-[12px] font-semibold text-[var(--text-primary)]">
                                            {rev.filename}
                                        </span>
                                        <span
                                            className={`rounded-full px-2 py-0.5 font-mono text-[9.5px] font-semibold ${
                                                rev.status === "promoted"
                                                    ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : rev.status === "quarantined"
                                                      ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                      : rev.status === "rolled_back" ||
                                                          rev.status === "expired"
                                                        ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                        : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                            }`}
                                        >
                                            {rev.status === "quarantined"
                                                ? "Quarantined (72h TTL)"
                                                : rev.status === "applied_unpromoted"
                                                  ? "Unpromoted Draft"
                                                  : rev.status}
                                        </span>
                                    </div>
                                    <p className="mt-1 text-[12px] leading-snug text-[var(--text-secondary)]">
                                        {rev.rationale}
                                    </p>
                                    <div className="mt-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                                        Trust: {rev.trust_tier} · {rev.id}
                                    </div>
                                </div>
                            </div>

                            {rev.unified_diff && (
                                <div>
                                    <button
                                        type="button"
                                        onClick={() =>
                                            setExpandedDiffId((prev) => (prev === rev.id ? null : rev.id))
                                        }
                                        className="cursor-pointer text-[11px] font-medium text-[var(--accent)] hover:underline"
                                    >
                                        {showDiff ? "Hide unified diff" : "Inspect unified diff"}
                                    </button>
                                    {showDiff && (
                                        <div className="mt-1.5 max-h-48 overflow-auto rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90 p-2 font-mono text-[10.5px] leading-relaxed">
                                            {rev.unified_diff.split("\n").map((line, i) => {
                                                const isAdd = line.startsWith("+") && !line.startsWith("+++");
                                                const isDel = line.startsWith("-") && !line.startsWith("---");
                                                const cls = isAdd
                                                    ? "bg-[var(--status-ok-bg)]/50 text-[var(--status-ok)]"
                                                    : isDel
                                                      ? "bg-[var(--status-err-bg)]/50 text-[var(--status-err)]"
                                                      : "text-[var(--text-secondary)]";
                                                return (
                                                    <div key={i} className={`whitespace-pre px-1 ${cls}`}>
                                                        {line || " "}
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            )}

                            {(isReviewable || canRollback) && (
                                <div className="flex flex-wrap items-center gap-2 pt-0.5">
                                    {isReviewable && (
                                        <HapticTapButton
                                            hapticStyle="medium"
                                            disabled={promoteMut.isPending || rollbackMut.isPending}
                                            onClick={() => promoteMut.mutate(rev.id)}
                                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-[11.5px] font-semibold text-[var(--accent-fg)] transition hover:brightness-110 disabled:opacity-50"
                                        >
                                            <ShieldCheck className="h-3.5 w-3.5" />
                                            <span>Promote to Authoritative</span>
                                        </HapticTapButton>
                                    )}
                                    {canRollback && (
                                        <HapticTapButton
                                            hapticStyle="light"
                                            disabled={promoteMut.isPending || rollbackMut.isPending}
                                            onClick={() => rollbackMut.mutate(rev.id)}
                                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/35 px-2.5 text-[11.5px] font-semibold text-[var(--status-err)] transition hover:bg-[var(--status-err-bg)]/60 disabled:opacity-50"
                                        >
                                            <RotateCcw className="h-3.5 w-3.5" />
                                            <span>Rollback File + Vectors</span>
                                        </HapticTapButton>
                                    )}
                                </div>
                            )}
                        </div>
                    );
                })
            )}
        </div>
    );

    return (
        <>
            <HapticTapButton
                hapticStyle="light"
                onClick={() => {
                    if (openBriefs.length === 0 && pendingRevisions.length > 0) {
                        setTab("revisions");
                    }
                    setOpen(true);
                }}
                ariaLabel={`${totalBadgeCount} operator review item${totalBadgeCount === 1 ? "" : "s"}`}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                    hasCritical
                        ? "border-[var(--status-err)]/50 bg-[var(--status-err-bg)]/60 text-[var(--status-err)]"
                        : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/50 text-[var(--status-warn)]"
                }`}
            >
                <BellRing className="h-3.5 w-3.5 shrink-0" />
                <span className="font-mono tabular-nums">{totalBadgeCount}</span>
                <span className="hidden sm:inline">Review</span>
            </HapticTapButton>

            {open &&
                typeof document !== "undefined" &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[95]"
                        role="dialog"
                        aria-modal="true"
                        aria-label="Operator Triage & Runbook Review"
                    >
                        <div
                            ref={sheetSwipe.overlayRef}
                            className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                            onClick={handleClose}
                            aria-hidden="true"
                        />
                        <div
                            ref={sheetSwipe.sheetRef}
                            className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 flex max-h-[85dvh] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))] sm:inset-auto sm:top-1/2 sm:left-1/2 sm:w-full sm:max-w-lg sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-2xl sm:border sm:border-[var(--border-subtle)] sm:pb-4"
                        >
                            <div
                                ref={sheetSwipe.handleRef}
                                style={{ touchAction: "none" }}
                                className="shrink-0 cursor-grab select-none sm:cursor-default"
                            >
                                <div className="flex justify-center pt-3 pb-2 sm:hidden" aria-hidden="true">
                                    <span className="h-1.5 w-11 rounded-full bg-[var(--border-strong)]" />
                                </div>
                                <div className="flex items-center justify-between gap-2 px-4 pt-1 pb-2.5 sm:pt-4">
                                    <div>
                                        <div className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                            Operator Triage &amp; Review
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Read-only triage briefs &amp; Runbook patch promotion / rollback
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleClose}
                                        aria-label="Close operator review drawer"
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                                <div className="flex items-center justify-between gap-2 px-4 pb-2.5">
                                    <div className="flex gap-1.5">
                                        <HapticTapButton
                                            hapticStyle="light"
                                            onClick={() => setTab("briefs")}
                                            className={`cursor-pointer rounded-xl px-3 py-1.5 text-[11.5px] font-semibold transition ${
                                                tab === "briefs"
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            Triage Briefs ({openBriefs.length})
                                        </HapticTapButton>
                                        <HapticTapButton
                                            hapticStyle="light"
                                            onClick={() => setTab("revisions")}
                                            className={`cursor-pointer rounded-xl px-3 py-1.5 text-[11.5px] font-semibold transition ${
                                                tab === "revisions"
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            Runbook Patches ({pendingRevisions.length})
                                        </HapticTapButton>
                                    </div>
                                    {tab === "briefs" && openBriefs.length > 1 && (
                                        <HapticTapButton
                                            hapticStyle="light"
                                            disabled={ackAllMut.isPending}
                                            onClick={() => ackAllMut.mutate(openBriefs.map((b) => b.id))}
                                            className="inline-flex h-7.5 shrink-0 cursor-pointer items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:text-[var(--text-primary)] disabled:opacity-50"
                                        >
                                            <CheckCheck className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                            <span>{ackAllMut.isPending ? "Clearing…" : "Ack All"}</span>
                                        </HapticTapButton>
                                    )}
                                </div>
                            </div>
                            <div
                                ref={sheetSwipe.bodyRef}
                                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
                            >
                                {tab === "briefs" ? briefsContent : revisionsContent}
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}
        </>
    );
}
