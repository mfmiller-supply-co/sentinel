import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Eye, Home, ShieldAlert, Undo2 } from "lucide-react";
import { api } from "../api/client";
import { useSession } from "../auth/useSession";
import { Badge, Button } from "./ui";

/**
 * Always-accessible non-breaking Admin Role Inspection Bar.
 * Rendered in AppShell above route guards so an Admin inspecting a restricted role
 * (e.g. Viewer or Guest) can ALWAYS switch roles or exit back to Admin in 1 click.
 */
export function RoleInspectionBanner({ hasDesktopRightRail = false }: { hasDesktopRightRail?: boolean }) {
    const { session, isImpersonating, canImpersonate, impersonateRole, isSwitchingRole } = useSession();

    const { data: roles = [] } = useQuery({
        queryKey: ["roles"],
        queryFn: api.listRoles,
        enabled: isImpersonating && canImpersonate,
        staleTime: 30_000,
    });

    if (!isImpersonating || !canImpersonate) return null;

    return (
        <div
            role="status"
            aria-live="polite"
            style={{
                backgroundColor: "color-mix(in srgb, var(--status-warn) 14%, var(--bg-surface-solid))",
            }}
            className={`shrink-0 border-b border-[var(--status-warn)]/45 px-3.5 py-2 sm:px-6 ${
                hasDesktopRightRail ? "md:pr-[4.75rem] lg:pl-7 lg:pr-[5rem]" : "lg:px-8"
            }`}
        >
            <div className="mx-auto flex w-full max-w-[1600px] flex-wrap items-center justify-between gap-2">
                <div className="flex min-w-0 items-center gap-2">
                    <span className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full bg-[var(--status-warn)]/20 text-[var(--status-warn)]">
                        <Eye className="h-4 w-4" />
                    </span>
                    <div className="min-w-0 leading-tight">
                        <div className="flex flex-wrap items-center gap-1.5 text-[12.5px] font-semibold text-[var(--text-primary)]">
                            <span>Inspecting as</span>
                            <Badge tone="warn">{session.impersonating_role_name ?? session.role_name}</Badge>
                            <span className="hidden text-[11.5px] font-normal text-[var(--text-muted)] sm:inline">
                                · Real account: {session.display_name || session.username} (
                                {session.real_role_name})
                            </span>
                        </div>
                        <div className="hidden text-[11px] text-[var(--text-muted)] md:block">
                            Live permissions enforced ({session.scopes.join(" · ")}) — your Admin access stays
                            safe.
                        </div>
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-2">
                    {roles.length > 0 && (
                        <select
                            aria-label="Switch inspected role"
                            disabled={isSwitchingRole}
                            value={session.impersonating_role_id ?? session.real_role_id}
                            onChange={(e) => {
                                const val = e.target.value;
                                void impersonateRole(val === session.real_role_id ? null : val);
                            }}
                            className="h-8 rounded-full border border-[var(--border-strong)]/80 bg-[var(--bg-surface-solid)] px-3 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            {roles.map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.id === session.real_role_id ? `${r.name} (Exit)` : `View as ${r.name}`}
                                </option>
                            ))}
                        </select>
                    )}

                    <Button
                        size="sm"
                        variant="primary"
                        disabled={isSwitchingRole}
                        onClick={() => void impersonateRole(null)}
                    >
                        <Undo2 className="h-3.5 w-3.5" />
                        <span>{isSwitchingRole ? "Restoring…" : "Exit Inspection"}</span>
                    </Button>
                </div>
            </div>
        </div>
    );
}

export function RestrictedAccessScreen({
    areaLabel,
    requiredScope,
}: {
    areaLabel: string;
    requiredScope?: string;
}) {
    const { session, isImpersonating, canImpersonate, impersonateRole, isSwitchingRole } = useSession();

    return (
        <div className="mx-auto flex min-h-[60vh] max-w-lg flex-col items-center justify-center px-4 py-12 text-center">
            <div className="sentinel-surface-card w-full space-y-4 rounded-[24px] p-6 sm:p-8">
                <div className="mx-auto flex h-12 w-12 items-center justify-center rounded-2xl bg-[var(--status-warn-bg)] text-[var(--status-warn)]">
                    <ShieldAlert className="h-6 w-6" />
                </div>
                <div className="space-y-1.5">
                    <h2 className="text-[19px] font-semibold tracking-tight text-[var(--text-primary)]">
                        {areaLabel} is restricted
                    </h2>
                    <p className="text-[13.5px] leading-relaxed text-[var(--text-muted)]">
                        {isImpersonating ? (
                            <>
                                The{" "}
                                <strong className="text-[var(--text-primary)]">{session.role_name}</strong>{" "}
                                role does not have access to {areaLabel}
                                {requiredScope ? ` (requires ${requiredScope})` : ""}. This confirms users in
                                this role are blocked here.
                            </>
                        ) : (
                            <>
                                Your{" "}
                                <strong className="text-[var(--text-primary)]">{session.role_name}</strong>{" "}
                                role does not include access to {areaLabel}. Ask a household Admin if you need
                                permission.
                            </>
                        )}
                    </p>
                </div>
                <div className="flex flex-wrap items-center justify-center gap-2 pt-1">
                    <Link
                        to="/"
                        className="inline-flex min-h-[38px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-4 text-[13px] font-semibold text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)]"
                    >
                        <Home className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Go Home
                    </Link>
                    {isImpersonating && canImpersonate && (
                        <Button
                            size="sm"
                            variant="primary"
                            disabled={isSwitchingRole}
                            onClick={() => void impersonateRole(null)}
                        >
                            <Undo2 className="h-3.5 w-3.5" />
                            Exit Inspection
                        </Button>
                    )}
                </div>
            </div>
        </div>
    );
}
