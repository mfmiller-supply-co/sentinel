import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, CheckCircle2, Copy, DownloadCloud, RefreshCw, Terminal } from "lucide-react";
import { api } from "../api/client";
import { applyPwaUpdate } from "../pwa/usePwa";
import { toast } from "../store/toastStore";
import { Badge, Button, Section } from "./ui";

const SETUP_CMD =
    "curl -fsSL https://raw.githubusercontent.com/mfmiller-supply-co/sentinel/main/scripts/setup-auto-update.sh | bash";

function formatShortTime(iso?: string | null): string {
    if (!iso) return "";
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return iso;
    return new Date(ts).toLocaleString([], {
        month: "short",
        day: "numeric",
        hour: "numeric",
        minute: "2-digit",
    });
}

export function ServerUpdateCard() {
    const queryClient = useQueryClient();
    const [copied, setCopied] = useState(false);
    const [reconnecting, setReconnecting] = useState(false);

    const {
        data: status,
        isLoading,
        isFetching,
        refetch,
    } = useQuery({
        queryKey: ["system-update-status"],
        queryFn: api.getSystemUpdateStatus,
        staleTime: 60_000,
        retry: false,
    });

    const applyMutation = useMutation({
        mutationFn: api.applySystemUpdate,
        onSuccess: (res) => {
            toast.ok(res.message);
            setReconnecting(true);
            // Poll /api/v1/health after Sentinel restarts, then reload cleanly
            window.setTimeout(() => {
                let attempts = 0;
                const poll = window.setInterval(async () => {
                    attempts += 1;
                    try {
                        const resp = await fetch("/api/v1/health", { cache: "no-store" });
                        if (resp.ok) {
                            window.clearInterval(poll);
                            await queryClient.invalidateQueries({ queryKey: ["system-update-status"] });
                            applyPwaUpdate();
                        }
                    } catch {
                        // still restarting
                    }
                    if (attempts >= 30) {
                        window.clearInterval(poll);
                        setReconnecting(false);
                    }
                }, 1500);
            }, 3500);
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const handleCopy = async () => {
        try {
            await navigator.clipboard.writeText(SETUP_CMD);
            setCopied(true);
            window.setTimeout(() => setCopied(false), 1800);
        } catch {
            toast.info("Copy the command from the box below.");
        }
    };

    return (
        <Section
            title="Server Updates"
            subtitle="Automated rolling builds from GitHub Actions — verified with SHA256 and automatic rollback."
            actions={
                <div className="flex flex-wrap items-center gap-1.5">
                    <Button
                        size="sm"
                        variant="ghost"
                        disabled={isFetching || reconnecting}
                        onClick={() => void refetch()}
                    >
                        <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} />
                        Check
                    </Button>
                    {status?.updater_configured && (
                        <Button
                            size="sm"
                            variant={status.update_available ? "primary" : "secondary"}
                            disabled={applyMutation.isPending || reconnecting}
                            onClick={() => applyMutation.mutate()}
                        >
                            <DownloadCloud className="h-3.5 w-3.5" />
                            {reconnecting
                                ? "Restarting…"
                                : status.update_available
                                  ? "Install & Restart"
                                  : "Re-sync Now"}
                        </Button>
                    )}
                </div>
            }
        >
            {isLoading ? (
                <p className="text-xs text-[var(--text-muted)]">Checking latest Sentinel build…</p>
            ) : status ? (
                <div className="space-y-3.5">
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Installed Build
                                </span>
                                <Badge tone="neutral">v{status.current_version}</Badge>
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-[var(--text-primary)]">
                                {status.current_short_sha}
                            </div>
                            {status.current_built_at && (
                                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                    Built {formatShortTime(status.current_built_at)}
                                </div>
                            )}
                        </div>

                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3">
                            <div className="flex items-center justify-between gap-2">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Latest ({status.channel})
                                </span>
                                {status.update_available ? (
                                    <Badge tone="accent">Update available</Badge>
                                ) : status.latest_sha ? (
                                    <Badge tone="ok">
                                        <CheckCircle2 className="h-3 w-3" />
                                        Up to date
                                    </Badge>
                                ) : (
                                    <Badge tone="neutral">Pending</Badge>
                                )}
                            </div>
                            <div className="mt-1 font-mono text-sm font-semibold text-[var(--text-primary)]">
                                {status.latest_short_sha ?? "—"}
                            </div>
                            <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                                {status.latest_message ??
                                    status.check_error ??
                                    "Waiting for first rolling build"}
                            </div>
                        </div>
                    </div>

                    {reconnecting && (
                        <div className="flex items-center gap-2 rounded-xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/50 px-3.5 py-2.5 text-xs font-medium text-[var(--accent)]">
                            <RefreshCw className="h-3.5 w-3.5 animate-spin shrink-0" />
                            <span>
                                Downloading verified binary and restarting Sentinel — this page will reload
                                automatically.
                            </span>
                        </div>
                    )}

                    {!status.updater_configured && (
                        <div className="space-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
                            <div className="flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <Terminal className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Enable 1-click &amp; automatic updates (run once on host)
                                </span>
                                <Button size="sm" variant="ghost" onClick={() => void handleCopy()}>
                                    {copied ? (
                                        <>
                                            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                            Copied
                                        </>
                                    ) : (
                                        <>
                                            <Copy className="h-3.5 w-3.5" />
                                            Copy
                                        </>
                                    )}
                                </Button>
                            </div>
                            <code className="block overflow-x-auto rounded-lg bg-[var(--bg-subtle)] px-3 py-2 font-mono text-[11.5px] text-[var(--text-secondary)]">
                                {SETUP_CMD}
                            </code>
                        </div>
                    )}
                </div>
            ) : null}
        </Section>
    );
}
