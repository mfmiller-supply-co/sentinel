import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Camera,
    Check,
    CheckCircle2,
    Lightbulb,
    Loader2,
    Plug,
    Plus,
    Search,
    Sparkles,
    Tag,
    Thermometer,
    UserCheck,
    Users,
    X,
} from "lucide-react";
import { api, type HouseholdMemberSummary, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { UserAvatar } from "./UserAvatar";
import { Badge, Button, ModalDialog, Section } from "./ui";

export function readAssignedUserIds(resource: Resource): string[] {
    const raw = resource.metadata?.assigned_user_ids;
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function readCustomAliases(resource: Resource): string[] {
    const raw = resource.metadata?.custom_aliases;
    if (!Array.isArray(raw)) return [];
    return raw.filter((v): v is string => typeof v === "string" && v.trim().length > 0);
}

export function AssignedMembersPills({
    resource,
    members,
}: {
    resource: Resource;
    members: HouseholdMemberSummary[];
}) {
    const ids = readAssignedUserIds(resource);
    if (ids.length === 0 || members.length === 0) return null;
    const byId = new Map(members.map((m) => [m.id, m]));
    const matched = ids.map((id) => byId.get(id)).filter((m): m is HouseholdMemberSummary => Boolean(m));
    if (matched.length === 0) return null;

    return (
        <div className="flex flex-wrap items-center gap-1">
            {matched.map((m) => (
                <span
                    key={m.id}
                    className="inline-flex items-center gap-1 rounded-full border border-[var(--accent)]/30 bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]"
                >
                    {m.avatar_emoji ? (
                        <span className="leading-none">{m.avatar_emoji}</span>
                    ) : (
                        <UserCheck className="h-2.5 w-2.5 shrink-0" />
                    )}
                    <span className="max-w-[90px] truncate">{m.name}</span>
                </span>
            ))}
        </div>
    );
}

function AssignmentBody({ resource, onDone }: { resource: Resource; onDone?: () => void }) {
    const qc = useQueryClient();
    const { data: members = [], isLoading } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 20_000,
    });
    const { data: liveResources = [] } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
        staleTime: 15_000,
    });

    const liveResource = useMemo(
        () => liveResources.find((r) => r.id === resource.id) ?? resource,
        [liveResources, resource],
    );

    const serverIds = useMemo(() => readAssignedUserIds(liveResource), [liveResource]);
    const serverAliases = useMemo(() => readCustomAliases(liveResource), [liveResource]);

    const [optimisticIds, setOptimisticIds] = useState<string[] | null>(null);
    const [optimisticAliases, setOptimisticAliases] = useState<string[] | null>(null);
    const [aliasInput, setAliasInput] = useState("");
    const [savedFeedback, setSavedFeedback] = useState<string | null>(null);

    const assignedIds = optimisticIds ?? serverIds;
    const aliases = optimisticAliases ?? serverAliases;

    const saveMut = useMutation({
        mutationFn: (payload: { assigned_user_ids: string[]; custom_aliases: string[]; feedback: string }) =>
            api.updateResourceAssignment(resource.id, {
                assigned_user_ids: payload.assigned_user_ids,
                custom_aliases: payload.custom_aliases,
            }),
        onSuccess: (updated, vars) => {
            qc.setQueryData<Resource[]>(["resources"], (prev) =>
                prev ? prev.map((r) => (r.id === updated.id ? updated : r)) : prev,
            );
            qc.setQueryData<Resource>(["resource", updated.id], updated);
            setOptimisticIds(readAssignedUserIds(updated));
            setOptimisticAliases(readCustomAliases(updated));
            setSavedFeedback(vars.feedback);
            toast.ok(vars.feedback);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["resource", resource.id] });
            void qc.invalidateQueries({ queryKey: ["household-members"] });
        },
        onError: (err) => {
            setOptimisticIds(null);
            setOptimisticAliases(null);
            setSavedFeedback(null);
            toast.err(err instanceof Error ? err.message : "Could not save assignment");
        },
    });

    const toggleMember = (member: HouseholdMemberSummary) => {
        const exists = assignedIds.includes(member.id);
        const nextIds = exists ? assignedIds.filter((id) => id !== member.id) : [...assignedIds, member.id];
        setOptimisticIds(nextIds);
        setSavedFeedback(null);
        saveMut.mutate({
            assigned_user_ids: nextIds,
            custom_aliases: aliases,
            feedback: exists
                ? `Removed ${member.name} from ${liveResource.name}`
                : `Assigned ${liveResource.name} to ${member.name}`,
        });
    };

    const addAlias = () => {
        const trimmed = aliasInput.trim();
        if (trimmed.length < 2) return;
        if (aliases.some((a) => a.toLowerCase() === trimmed.toLowerCase())) {
            setAliasInput("");
            return;
        }
        const nextAliases = [...aliases, trimmed];
        setAliasInput("");
        setOptimisticAliases(nextAliases);
        setSavedFeedback(null);
        saveMut.mutate({
            assigned_user_ids: assignedIds,
            custom_aliases: nextAliases,
            feedback: `Added alias "${trimmed}"`,
        });
    };

    const removeAlias = (target: string) => {
        const nextAliases = aliases.filter((a) => a !== target);
        setOptimisticAliases(nextAliases);
        setSavedFeedback(null);
        saveMut.mutate({
            assigned_user_ids: assignedIds,
            custom_aliases: nextAliases,
            feedback: `Removed alias "${target}"`,
        });
    };

    return (
        <div className="space-y-4">
            <div className="space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-[var(--text-secondary)]">
                        Household Members{" "}
                        <span className="font-normal text-[var(--text-muted)]">· Multi-select</span>
                    </span>
                    <div className="flex items-center gap-1.5">
                        {saveMut.isPending ? (
                            <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                                <Loader2 className="h-3 w-3 animate-spin" />
                                Saving…
                            </span>
                        ) : savedFeedback ? (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--status-ok)]">
                                <CheckCircle2 className="h-3 w-3" />
                                Saved
                            </span>
                        ) : null}
                        <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-muted)]">
                            {assignedIds.length} assigned
                        </span>
                    </div>
                </div>

                {isLoading ? (
                    <div className="text-xs text-[var(--text-muted)]">Loading household members…</div>
                ) : members.length === 0 ? (
                    <div className="text-xs text-[var(--text-muted)]">No household members found.</div>
                ) : (
                    <div className="flex flex-wrap gap-2">
                        {members.map((m) => {
                            const selected = assignedIds.includes(m.id);
                            return (
                                <button
                                    key={m.id}
                                    type="button"
                                    aria-pressed={selected}
                                    disabled={saveMut.isPending}
                                    onClick={() => toggleMember(m)}
                                    className={`inline-flex h-10 cursor-pointer items-center gap-2 rounded-full border pr-2.5 pl-3 text-xs font-semibold transition active:scale-95 ${
                                        selected
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)] shadow-xs"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {m.has_account ? (
                                        <UserAvatar
                                            username={m.username ?? m.name}
                                            displayName={m.name}
                                            avatarUrl={m.avatar_data_url}
                                            size="xs"
                                        />
                                    ) : (
                                        <span className="text-sm leading-none">{m.avatar_emoji || "🧸"}</span>
                                    )}
                                    <span>{m.name}</span>
                                    {!m.has_account && (
                                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9.5px] font-medium capitalize text-[var(--text-muted)]">
                                            {m.member_kind}
                                        </span>
                                    )}
                                    <span
                                        className={`flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full border transition ${
                                            selected
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-strong)]/70 bg-transparent"
                                        }`}
                                    >
                                        {selected && <Check className="h-3 w-3" strokeWidth={2.8} />}
                                    </span>
                                </button>
                            );
                        })}
                    </div>
                )}

                {savedFeedback && (
                    <div className="flex items-center gap-1.5 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-3 py-2 text-[11.5px] font-medium text-[var(--status-ok)]">
                        <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                        <span>{savedFeedback}</span>
                    </div>
                )}

                <p className="text-[11.5px] leading-snug text-[var(--text-muted)]">
                    Tap as many family members as share this device or room. Sentinel AI resolves prompts like{" "}
                    <span className="font-medium text-[var(--text-secondary)]">
                        “Turn off Kelsie’s light”
                    </span>{" "}
                    or{" "}
                    <span className="font-medium text-[var(--text-secondary)]">
                        “How hot is Freddy’s room?”
                    </span>{" "}
                    directly from these assignments—never guessing.
                </p>
            </div>

            <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                <label className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-secondary)]">
                    <Tag className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>Voice &amp; AI Nicknames (Optional)</span>
                </label>

                {aliases.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                        {aliases.map((a) => (
                            <span
                                key={a}
                                className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                            >
                                <span>{a}</span>
                                <button
                                    type="button"
                                    onClick={() => removeAlias(a)}
                                    aria-label={`Remove alias ${a}`}
                                    className="cursor-pointer rounded-full p-0.5 text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                >
                                    <X className="h-3 w-3" />
                                </button>
                            </span>
                        ))}
                    </div>
                )}

                <div className="flex items-center gap-2">
                    <input
                        type="text"
                        value={aliasInput}
                        onChange={(e) => setAliasInput(e.target.value)}
                        onKeyDown={(e) => {
                            if (e.key === "Enter") {
                                e.preventDefault();
                                addAlias();
                            }
                        }}
                        placeholder="e.g. Kelsie's lamp, Nightstand, Nursery…"
                        className="h-9 min-w-0 flex-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                    />
                    <Button
                        size="sm"
                        variant="secondary"
                        disabled={aliasInput.trim().length < 2 || saveMut.isPending}
                        onClick={addAlias}
                        className="!h-9 shrink-0 !rounded-full"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        <span>Add</span>
                    </Button>
                </div>
            </div>

            {onDone && (
                <div className="flex items-center justify-end border-t border-[var(--border-subtle)]/70 pt-3">
                    <Button size="sm" variant="primary" onClick={onDone} className="!rounded-full px-5">
                        Done
                    </Button>
                </div>
            )}
        </div>
    );
}

export function DeviceAssignmentSection({ resource }: { resource: Resource }) {
    return (
        <Section
            title="Assigned To & AI Aliases"
            subtitle="Link this device to one or more family members (including children without accounts) so Sentinel AI targets it deterministically."
        >
            <AssignmentBody key={resource.id} resource={resource} />
        </Section>
    );
}

export function DeviceAssignmentModal({
    resource,
    onClose,
}: {
    resource: Resource | null;
    onClose: () => void;
}) {
    return (
        <ModalDialog
            open={resource !== null}
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            title={resource ? `Assign ${resource.name}` : "Assign Device"}
            description="Select one or more family members who own or share this device, or add voice aliases."
        >
            {resource && <AssignmentBody key={resource.id} resource={resource} onDone={onClose} />}
        </ModalDialog>
    );
}

function kindCategory(kind: string): { key: string; label: string; icon: typeof Lightbulb } {
    if (kind === "light" || kind === "light_group" || kind === "floodlight") {
        return { key: "lights", label: "Lights & Lamps", icon: Lightbulb };
    }
    if (kind === "sensor" || kind === "thermostat") {
        return { key: "climate", label: "Room Sensors & Climate", icon: Thermometer };
    }
    if (kind === "camera" || kind === "doorbell") {
        return { key: "cameras", label: "Cameras & Doorbells", icon: Camera };
    }
    return { key: "other", label: "Appliances & Devices", icon: Plug };
}

export function MemberDevicesModal({
    member,
    onClose,
}: {
    member: HouseholdMemberSummary | null;
    onClose: () => void;
}) {
    const qc = useQueryClient();
    const [search, setSearch] = useState("");
    const [lastSavedFor, setLastSavedFor] = useState<{ memberId: string; text: string } | null>(null);
    const { data: resources = [] } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
        enabled: member !== null,
    });

    const lastSaved = member && lastSavedFor?.memberId === member.id ? lastSavedFor.text : null;

    const assignedCount = useMemo(
        () => (member ? resources.filter((r) => readAssignedUserIds(r).includes(member.id)).length : 0),
        [member, resources],
    );

    const toggleMut = useMutation({
        mutationFn: async ({ res, assign }: { res: Resource; assign: boolean }) => {
            if (!member) return null;
            const currentIds = readAssignedUserIds(res);
            const aliases = readCustomAliases(res);
            const nextIds = assign
                ? Array.from(new Set([...currentIds, member.id]))
                : currentIds.filter((id) => id !== member.id);
            const updated = await api.updateResourceAssignment(res.id, {
                assigned_user_ids: nextIds,
                custom_aliases: aliases,
            });
            return { updated, assign };
        },
        onMutate: async ({ res, assign }) => {
            if (!member) return;
            const prev = qc.getQueryData<Resource[]>(["resources"]);
            qc.setQueryData<Resource[]>(["resources"], (list) =>
                list
                    ? list.map((item) => {
                          if (item.id !== res.id) return item;
                          const cur = readAssignedUserIds(item);
                          const next = assign
                              ? Array.from(new Set([...cur, member.id]))
                              : cur.filter((id) => id !== member.id);
                          return {
                              ...item,
                              metadata: { ...item.metadata, assigned_user_ids: next },
                          };
                      })
                    : list,
            );
            return { prev };
        },
        onSuccess: (out) => {
            if (out && member) {
                qc.setQueryData<Resource[]>(["resources"], (list) =>
                    list ? list.map((item) => (item.id === out.updated.id ? out.updated : item)) : list,
                );
                const msg = out.assign
                    ? `Assigned ${out.updated.name} to ${member.name}`
                    : `Removed ${out.updated.name} from ${member.name}`;
                setLastSavedFor({ memberId: member.id, text: msg });
                toast.ok(msg);
            }
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["household-members"] });
        },
        onError: (err, _vars, ctx) => {
            if (ctx?.prev) {
                qc.setQueryData(["resources"], ctx.prev);
            }
            toast.err(err instanceof Error ? err.message : "Could not update assignment");
        },
    });

    const grouped = useMemo(() => {
        const q = search.trim().toLowerCase();
        const eligible = resources.filter((r) => {
            const k = r.kind as string;
            if (k === "network_device" || k === "controller") return false;
            if (!q) return true;
            return r.name.toLowerCase().includes(q) || k.toLowerCase().includes(q);
        });
        const buckets = new Map<string, { label: string; icon: typeof Lightbulb; items: Resource[] }>();
        const order = ["lights", "climate", "other", "cameras"];
        for (const r of eligible) {
            const cat = kindCategory(r.kind as string);
            if (!buckets.has(cat.key)) {
                buckets.set(cat.key, { label: cat.label, icon: cat.icon, items: [] });
            }
            buckets.get(cat.key)?.items.push(r);
        }
        return order
            .map((k) => buckets.get(k))
            .filter((b): b is { label: string; icon: typeof Lightbulb; items: Resource[] } =>
                Boolean(b && b.items.length > 0),
            );
    }, [resources, search]);

    return (
        <ModalDialog
            open={member !== null}
            onOpenChange={(open) => {
                if (!open) {
                    setSearch("");
                    onClose();
                }
            }}
            mobileFullscreen
            title={
                member
                    ? `Assign Devices to ${member.avatar_emoji ? `${member.avatar_emoji} ` : ""}${member.name}`
                    : "Assign Devices"
            }
            description="Tap any light, room temperature sensor, thermostat, or plug to link it to this member."
        >
            {member && (
                <div className="space-y-3">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-xs font-semibold text-[var(--text-secondary)]">
                            Tap any devices to assign{" "}
                            <span className="font-normal text-[var(--text-muted)]">· Multi-select</span>
                        </span>
                        <div className="flex items-center gap-1.5">
                            {toggleMut.isPending ? (
                                <span className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)] px-2 py-0.5 text-[11px] font-semibold text-[var(--accent)]">
                                    <Loader2 className="h-3 w-3 animate-spin" />
                                    Saving…
                                </span>
                            ) : lastSaved ? (
                                <span className="inline-flex items-center gap-1 rounded-full border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] px-2 py-0.5 text-[11px] font-semibold text-[var(--status-ok)]">
                                    <CheckCircle2 className="h-3 w-3" />
                                    Saved
                                </span>
                            ) : null}
                            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--text-muted)]">
                                {assignedCount} assigned
                            </span>
                        </div>
                    </div>

                    {lastSaved && (
                        <div className="flex items-center gap-1.5 rounded-xl border border-[var(--status-ok)]/30 bg-[var(--status-ok-bg)] px-3 py-2 text-[11.5px] font-medium text-[var(--status-ok)]">
                            <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-[var(--status-ok)]" />
                            <span>{lastSaved}</span>
                        </div>
                    )}

                    <div className="relative">
                        <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                        <input
                            type="text"
                            value={search}
                            onChange={(e) => setSearch(e.target.value)}
                            placeholder="Filter lights, sensors, rooms…"
                            className="h-10 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-4 pl-9 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                        />
                    </div>

                    <div className="space-y-3">
                        {grouped.map((group) => {
                            const Icon = group.icon;
                            return (
                                <div key={group.label} className="space-y-1.5">
                                    <div className="flex items-center gap-1.5 text-[11px] font-semibold tracking-wide text-[var(--text-muted)] uppercase">
                                        <Icon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                        <span>{group.label}</span>
                                    </div>
                                    <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                                        {group.items.map((res) => {
                                            const isAssigned = readAssignedUserIds(res).includes(member.id);
                                            return (
                                                <button
                                                    key={res.id}
                                                    type="button"
                                                    disabled={toggleMut.isPending}
                                                    onClick={() =>
                                                        toggleMut.mutate({ res, assign: !isAssigned })
                                                    }
                                                    className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition active:scale-[0.98] ${
                                                        isAssigned
                                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]/55 text-[var(--text-primary)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                                                    }`}
                                                >
                                                    <div className="min-w-0">
                                                        <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                            {res.name}
                                                        </div>
                                                        <div className="text-[10.5px] capitalize text-[var(--text-muted)]">
                                                            {(res.kind as string).replaceAll("_", " ")}
                                                        </div>
                                                    </div>
                                                    <span
                                                        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                                                            isAssigned
                                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                                : "border-[var(--border-strong)]"
                                                        }`}
                                                    >
                                                        {isAssigned && <Check className="h-3 w-3" />}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            );
                        })}

                        {grouped.length === 0 && (
                            <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-4 py-6 text-center text-xs text-[var(--text-muted)]">
                                No devices matched “{search}”.
                            </div>
                        )}
                    </div>

                    <div className="flex items-center gap-1.5 rounded-xl bg-[var(--bg-subtle)]/70 px-3 py-2 text-[11px] text-[var(--text-muted)]">
                        <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                        <span>
                            Try asking Sentinel AI:{" "}
                            <strong className="text-[var(--text-secondary)]">
                                “How hot is {member.name}’s room?”
                            </strong>{" "}
                            or{" "}
                            <strong className="text-[var(--text-secondary)]">
                                “Turn off {member.name}’s light”
                            </strong>
                        </span>
                    </div>
                    <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                        <span className="text-xs text-[var(--text-muted)]">
                            {assignedCount} {assignedCount === 1 ? "device" : "devices"} assigned to{" "}
                            <strong className="text-[var(--text-primary)]">{member.name}</strong>
                        </span>
                        <Button
                            size="sm"
                            variant="primary"
                            onClick={() => {
                                setSearch("");
                                onClose();
                            }}
                            className="!rounded-full px-5"
                        >
                            Done
                        </Button>
                    </div>
                </div>
            )}
        </ModalDialog>
    );
}

export function MemberKindBadge({ kind }: { kind: string }) {
    if (kind === "child") return <Badge tone="info">Child · No Login</Badge>;
    if (kind === "pet") return <Badge tone="warn">Pet · No Login</Badge>;
    if (kind === "guest") return <Badge tone="neutral">Guest Profile</Badge>;
    return <Badge tone="neutral">Family · No Login</Badge>;
}

export { Users as HouseholdMembersIcon };
