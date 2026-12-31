import { useCallback, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    BellRing,
    Check,
    CheckCircle2,
    MessageSquare,
    ShieldAlert,
    Sparkles,
    X,
} from "lucide-react";
import { aiKnowledgeApi, type AiTriageBrief } from "../api/aiKnowledgeApi";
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

    const statusMut = useMutation({
        mutationFn: ({ id, status }: { id: string; status: "acknowledged" | "dismissed" }) =>
            aiKnowledgeApi.updateTriageBriefStatus(id, status),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["ai-triage-briefs"] });
        },
        onError: () => toast.err("Could not update triage brief"),
    });

    if (hiddenInHouseholdMode) return null;

    const briefs = data?.briefs ?? [];
    const openBriefs = briefs.filter((b) => b.status === "open");
    if (openBriefs.length === 0 && !open) return null;

    const hasCritical = openBriefs.some((b) => b.severity === "critical");

    const listBody = (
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

    return (
        <>
            <HapticTapButton
                hapticStyle="light"
                onClick={() => setOpen(true)}
                ariaLabel={`${openBriefs.length} autonomous triage brief${openBriefs.length === 1 ? "" : "s"}`}
                className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                    hasCritical
                        ? "border-[var(--status-err)]/50 bg-[var(--status-err-bg)]/60 text-[var(--status-err)]"
                        : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/50 text-[var(--status-warn)]"
                }`}
            >
                <BellRing className="h-3.5 w-3.5 shrink-0" />
                <span className="font-mono tabular-nums">{openBriefs.length}</span>
                <span className="hidden sm:inline">Triage</span>
            </HapticTapButton>

            {open &&
                typeof document !== "undefined" &&
                createPortal(
                    <div
                        className="fixed inset-0 z-[95]"
                        role="dialog"
                        aria-modal="true"
                        aria-label="Autonomous Triage Briefs"
                    >
                        <div
                            ref={sheetSwipe.overlayRef}
                            className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                            onClick={handleClose}
                            aria-hidden="true"
                        />
                        {/* Mobile glass sheet / Desktop centered drawer */}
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
                                <div className="flex items-center justify-between gap-2 px-4 pt-1 pb-3 sm:pt-4">
                                    <div>
                                        <div className="text-[15px] font-bold tracking-tight text-[var(--text-primary)]">
                                            Autonomous Triage Briefs
                                        </div>
                                        <div className="text-[11px] text-[var(--text-muted)]">
                                            Read-only event-driven investigations (Uptime, Prometheus, Loki,
                                            Runbook)
                                        </div>
                                    </div>
                                    <button
                                        type="button"
                                        onClick={handleClose}
                                        aria-label="Close triage briefs"
                                        className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)] transition hover:text-[var(--text-primary)]"
                                    >
                                        <X className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                            <div
                                ref={sheetSwipe.bodyRef}
                                className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4"
                            >
                                {listBody}
                            </div>
                        </div>
                    </div>,
                    document.body,
                )}
        </>
    );
}
