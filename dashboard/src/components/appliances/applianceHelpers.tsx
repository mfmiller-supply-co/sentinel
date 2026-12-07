import { useState } from "react";
import { AlertTriangle, RotateCw, Trash2 } from "lucide-react";
import type { IntegrationInstance, Resource } from "../../api/client";
import { Badge, Button, StatusDot } from "../ui";

export function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

export function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

export function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

export function formatDuration(secs: number): string {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    return `${Math.max(1, m)}m`;
}

export function providerStatusTone(inst: IntegrationInstance): "ok" | "warn" | "err" | "muted" {
    if (!inst.enabled) return "muted";
    const status = String(inst.status ?? "").toLowerCase();
    if (status === "connected" || status === "healthy" || status === "active") return "ok";
    if (status === "degraded" || status === "connecting" || status === "syncing") return "warn";
    if (inst.last_error) return "err";
    return "ok";
}

export function isRunningState(opState: string): boolean {
    const lower = opState.toLowerCase();
    return (
        lower.includes("run") ||
        lower.includes("wash") ||
        lower.includes("dry") ||
        lower.includes("spin") ||
        lower.includes("rinse") ||
        lower.includes("heat")
    );
}

export interface SetupCardProps {
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

export interface ConnectedCardHeaderProps {
    instance: IntegrationInstance;
    resourceCount: number;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

export function ConnectedIntegrationBanner({
    instance,
    resourceCount,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: ConnectedCardHeaderProps) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    const tone = providerStatusTone(instance);

    return (
        <div className="space-y-3">
            <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2.5">
                <div className="flex min-w-0 items-center gap-2">
                    <StatusDot tone={tone} />
                    <div className="min-w-0">
                        <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                            {instance.name}
                        </div>
                        <div className="text-[11px] text-[var(--text-muted)]">
                            {resourceCount} {resourceCount === 1 ? "device" : "devices"} synced
                        </div>
                    </div>
                </div>
                <Badge tone={tone === "ok" ? "ok" : tone === "err" ? "err" : "warn"}>
                    {instance.enabled ? String(instance.status || "active") : "paused"}
                </Badge>
            </div>

            {instance.last_error && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3 py-2 text-[11.5px] text-[var(--status-err)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span className="break-words">{instance.last_error}</span>
                </div>
            )}

            <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={restarting}
                    onClick={() => onRestart(instance.id)}
                >
                    <RotateCw className={`h-3.5 w-3.5 ${restarting ? "animate-spin" : ""}`} />
                    Sync Now
                </Button>

                {confirmDelete ? (
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="danger"
                            disabled={deleting}
                            onClick={() => onDelete(instance.id)}
                        >
                            Confirm Remove
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                            Cancel
                        </Button>
                    </div>
                ) : (
                    <Button
                        size="sm"
                        variant="ghost"
                        onClick={() => setConfirmDelete(true)}
                        className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                    >
                        <Trash2 className="h-3.5 w-3.5" />
                        Disconnect
                    </Button>
                )}
            </div>
        </div>
    );
}
