import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Copy, KeyRound, Plus, ShieldAlert, Trash2, XCircle } from "lucide-react";
import { api, type GuestPassRecord } from "../api/client";
import { Badge, Button, Section } from "./ui";
import { toast } from "../store/toastStore";

type ExpiryPreset = "midnight" | "24h" | "72h" | "7d" | "never";

function computeExpiryIso(preset: ExpiryPreset): string | undefined {
    const now = new Date();
    if (preset === "midnight") {
        const end = new Date(now);
        end.setHours(23, 59, 59, 0);
        if (end.getTime() <= now.getTime() + 60_000) {
            end.setDate(end.getDate() + 1);
        }
        return end.toISOString();
    }
    if (preset === "24h") return new Date(now.getTime() + 24 * 3_600_000).toISOString();
    if (preset === "72h") return new Date(now.getTime() + 72 * 3_600_000).toISOString();
    if (preset === "7d") return new Date(now.getTime() + 7 * 24 * 3_600_000).toISOString();
    return undefined;
}

export function GuestPassesManager({ baseGuestUrl }: { baseGuestUrl: string }) {
    const qc = useQueryClient();
    const { data: passes = [] } = useQuery({
        queryKey: ["guest-passes"],
        queryFn: api.listGuestPasses,
    });

    const [label, setLabel] = useState("");
    const [passType, setPassType] = useState<"guest" | "sitter" | "contractor">("guest");
    const [expiryPreset, setExpiryPreset] = useState<ExpiryPreset>("24h");
    const [includeWifi, setIncludeWifi] = useState(true);
    const [includeBinder, setIncludeBinder] = useState(false);

    const createMut = useMutation({
        mutationFn: api.createGuestPass,
        onSuccess: (created) => {
            toast.ok(`Created pass "${created.label}"`);
            setLabel("");
            void qc.invalidateQueries({ queryKey: ["guest-passes"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not create pass"),
    });

    const revokeMut = useMutation({
        mutationFn: api.revokeGuestPass,
        onSuccess: () => {
            toast.info("Guest pass revoked");
            void qc.invalidateQueries({ queryKey: ["guest-passes"] });
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteGuestPass,
        onSuccess: () => {
            toast.info("Guest pass deleted");
            void qc.invalidateQueries({ queryKey: ["guest-passes"] });
        },
    });

    const handleCreate = (e: FormEvent) => {
        e.preventDefault();
        if (!label.trim()) return;
        createMut.mutate({
            label: label.trim(),
            pass_type: passType,
            expires_at: computeExpiryIso(expiryPreset),
            include_wifi: includeWifi,
            include_binder: includeBinder,
        });
    };

    const buildPassUrl = (token: string) => {
        const sep = baseGuestUrl.includes("?") ? "&" : "?";
        return `${baseGuestUrl}${sep}pass=${encodeURIComponent(token)}`;
    };

    const copyPassLink = async (pass: GuestPassRecord) => {
        try {
            await navigator.clipboard.writeText(buildPassUrl(pass.token));
            toast.ok(`Copied visitor pass link for "${pass.label}"`);
        } catch {
            toast.err("Clipboard access denied");
        }
    };

    const [nowMs] = useState(() => Date.now());

    return (
        <Section
            title="Time-Limited Guest, Sitter & Contractor Passes"
            subtitle="Create auto-expiring visitor links that emit arrival events and optionally include the safe House Binder cheat sheet."
        >
            <div className="space-y-4">
                <form
                    onSubmit={handleCreate}
                    className="space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5"
                >
                    <div className="grid gap-2 sm:grid-cols-3">
                        <input
                            value={label}
                            onChange={(e) => setLabel(e.target.value)}
                            placeholder="Label (e.g. Weekend Guests, Pet Sitter)"
                            required
                            className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs sm:col-span-1"
                        />
                        <select
                            value={passType}
                            onChange={(e) => {
                                const next = e.target.value as "guest" | "sitter" | "contractor";
                                setPassType(next);
                                if (next === "sitter" || next === "contractor") {
                                    setIncludeBinder(true);
                                }
                            }}
                            className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                        >
                            <option value="guest">Guest Pass</option>
                            <option value="sitter">Pet / House Sitter</option>
                            <option value="contractor">Contractor / Technician</option>
                        </select>
                        <select
                            value={expiryPreset}
                            onChange={(e) => setExpiryPreset(e.target.value as ExpiryPreset)}
                            className="h-9 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs"
                        >
                            <option value="midnight">Auto-expire Tonight (Midnight)</option>
                            <option value="24h">Auto-expire in 24 Hours</option>
                            <option value="72h">Auto-expire in 72 Hours</option>
                            <option value="7d">Auto-expire in 7 Days</option>
                            <option value="never">No Expiry</option>
                        </select>
                    </div>

                    <div className="flex flex-wrap items-center justify-between gap-3">
                        <div className="flex flex-wrap items-center gap-4 text-xs text-[var(--text-secondary)]">
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={includeWifi}
                                    onChange={(e) => setIncludeWifi(e.target.checked)}
                                />
                                Include Guest Wi-Fi QR
                            </label>
                            <label className="flex cursor-pointer items-center gap-1.5">
                                <input
                                    type="checkbox"
                                    checked={includeBinder}
                                    onChange={(e) => setIncludeBinder(e.target.checked)}
                                />
                                <ShieldAlert className="h-3.5 w-3.5 text-[var(--accent)]" />
                                Include Safe House Binder (Shutoffs &amp; Breakers)
                            </label>
                        </div>

                        <Button type="submit" size="sm" variant="primary" disabled={createMut.isPending}>
                            <Plus className="h-3.5 w-3.5" />
                            {createMut.isPending ? "Creating…" : "Create Pass"}
                        </Button>
                    </div>
                </form>

                {passes.length === 0 ? (
                    <p className="text-xs text-[var(--text-muted)]">
                        No named passes yet — create one above for visitors, pet sitters, or contractors.
                    </p>
                ) : (
                    <div className="divide-y divide-[var(--border-subtle)] rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55">
                        {passes.map((p) => {
                            const isExpired =
                                Boolean(p.expires_at) && Date.parse(p.expires_at ?? "") <= nowMs;
                            const isActive = !p.revoked && !isExpired;
                            return (
                                <div
                                    key={p.id}
                                    className="flex flex-wrap items-center justify-between gap-2.5 px-3.5 py-2.5 text-xs"
                                >
                                    <div className="min-w-0 space-y-0.5">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <KeyRound className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                            <span className="font-semibold text-[var(--text-primary)]">
                                                {p.label}
                                            </span>
                                            <Badge tone="neutral">{p.pass_type}</Badge>
                                            {p.revoked ? (
                                                <Badge tone="err">Revoked</Badge>
                                            ) : isExpired ? (
                                                <Badge tone="warn">Expired</Badge>
                                            ) : (
                                                <Badge tone="ok">Active</Badge>
                                            )}
                                            {p.include_binder && <Badge tone="info">House Binder</Badge>}
                                        </div>
                                        <div className="flex flex-wrap items-center gap-2 text-[11px] text-[var(--text-muted)]">
                                            <span className="inline-flex items-center gap-1">
                                                <Clock className="h-3 w-3" />
                                                {p.expires_at
                                                    ? `Expires ${new Date(p.expires_at).toLocaleString()}`
                                                    : "No expiry"}
                                            </span>
                                            {p.last_used_at && (
                                                <span>
                                                    · Used {new Date(p.last_used_at).toLocaleString()}
                                                </span>
                                            )}
                                        </div>
                                    </div>

                                    <div className="flex items-center gap-1.5">
                                        {isActive && (
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => void copyPassLink(p)}
                                            >
                                                <Copy className="h-3 w-3" /> Copy Link
                                            </Button>
                                        )}
                                        {isActive && (
                                            <Button
                                                size="sm"
                                                variant="ghost"
                                                onClick={() => revokeMut.mutate(p.id)}
                                                title="Revoke pass"
                                            >
                                                <XCircle className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => deleteMut.mutate(p.id)}
                                            aria-label={`Delete pass ${p.label}`}
                                            className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </div>
        </Section>
    );
}
