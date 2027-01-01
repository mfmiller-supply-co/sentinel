import { useEffect, useMemo, useState } from "react";
import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Check, Plus, Search, Users } from "lucide-react";
import { api, type Space, type SpaceKind } from "../api/client";
import { AssignedMembersPills } from "../components/DeviceAssignmentEditor";
import { Badge, Button, ModalDialog, PageHeader, Section } from "../components/ui";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";

export function SpacesPage() {
    const qc = useQueryClient();
    const { data: spaces = [] } = useQuery({ queryKey: ["spaces"], queryFn: api.listSpaces });
    const { data: resources = [] } = useQuery({ queryKey: ["resources"], queryFn: api.listResources });
    const { data: rels = [] } = useQuery({ queryKey: ["relationships"], queryFn: api.listRelationships });
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
    });

    const [assignSpace, setAssignSpace] = useState<Space | null>(null);
    const [deviceSearch, setDeviceSearch] = useState("");
    const [selectedIds, setSelectedIds] = useState<string[]>([]);

    useEffect(() => {
        if (assignSpace) {
            useAppContextStore.getState().setEntity({
                kind: "space",
                id: assignSpace.id,
                label: assignSpace.name,
                subtitle: assignSpace.kind,
            });
        } else {
            useAppContextStore.getState().setEntity(null);
        }
    }, [assignSpace]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    const createSpace = useMutation({
        mutationFn: api.createSpace,
        onSuccess: () => {
            toast.ok("Room / space created");
            void qc.invalidateQueries({ queryKey: ["spaces"] });
        },
    });

    const assignDevicesMut = useMutation({
        mutationFn: async ({ spaceId, resourceIds }: { spaceId: string; resourceIds: string[] }) => {
            await Promise.allSettled(
                resourceIds.map((rid) =>
                    api.createRelationship({
                        source_id: rid,
                        target_id: spaceId,
                        kind: "located_in",
                    }),
                ),
            );
            return resourceIds.length;
        },
        onSuccess: (count) => {
            toast.ok(
                `Assigned ${count} ${count === 1 ? "device" : "devices"} to ${assignSpace?.name ?? "room"}`,
            );
            setAssignSpace(null);
            setSelectedIds([]);
            setDeviceSearch("");
            void qc.invalidateQueries({ queryKey: ["relationships"] });
        },
        onError: () => toast.err("Could not assign devices to room"),
    });

    const form = useForm({
        defaultValues: {
            name: "",
            kind: "room" as SpaceKind,
            description: "",
        },
        onSubmit: async ({ value }) => {
            if (!value.name.trim()) return;
            await createSpace.mutateAsync({
                name: value.name.trim(),
                kind: value.kind,
                description: value.description.trim() || null,
            });
            form.reset();
        },
    });

    const resourceById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);

    const existingInAssignSpace = useMemo(() => {
        if (!assignSpace) return new Set<string>();
        return new Set(rels.filter((r) => r.target_id === assignSpace.id).map((r) => r.source_id));
    }, [assignSpace, rels]);

    const filteredResources = useMemo(() => {
        const q = deviceSearch.trim().toLowerCase();
        return resources.filter((r) => {
            if (!q) return true;
            return r.name.toLowerCase().includes(q) || (r.kind as string).toLowerCase().includes(q);
        });
    }, [deviceSearch, resources]);

    return (
        <div className="w-full space-y-5">
            <PageHeader
                title="Rooms & Spaces"
                description="Group multiple lights, room sensors, sound machines, cameras, and plugs into rooms."
            />

            <div className="grid gap-5 lg:grid-cols-3">
                <div className="space-y-4 lg:col-span-2">
                    {spaces.map((space) => {
                        const members = rels
                            .filter((rel) => rel.target_id === space.id)
                            .map((rel) => resourceById.get(rel.source_id))
                            .filter((r): r is NonNullable<typeof r> => Boolean(r));
                        return (
                            <Section
                                key={space.id}
                                title={space.name}
                                subtitle={space.description ?? undefined}
                                actions={
                                    <div className="flex items-center gap-1.5">
                                        <Badge>{space.kind}</Badge>
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => {
                                                setAssignSpace(space);
                                                setSelectedIds([]);
                                                setDeviceSearch("");
                                            }}
                                        >
                                            <Plus className="h-3.5 w-3.5" />
                                            <span>Assign Devices</span>
                                        </Button>
                                    </div>
                                }
                            >
                                {members.length === 0 ? (
                                    <div className="text-xs text-[var(--text-muted)]">
                                        No devices assigned yet — tap <strong>Assign Devices</strong> to link
                                        multiple lights, sensors, or appliances to this room.
                                    </div>
                                ) : (
                                    <div className="grid gap-2 sm:grid-cols-2">
                                        {members.map((m) => (
                                            <Link
                                                key={m.id}
                                                to="/resources/$resourceId"
                                                params={{ resourceId: m.id }}
                                                className="flex flex-col gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/65 px-3 py-2 text-xs transition hover:border-[var(--accent)]"
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <span className="truncate font-semibold text-[var(--text-primary)]">
                                                        {m.name}
                                                    </span>
                                                    <span className="shrink-0 text-[10.5px] capitalize text-[var(--text-muted)]">
                                                        {(m.kind as string).replaceAll("_", " ")}
                                                    </span>
                                                </div>
                                                <AssignedMembersPills
                                                    resource={m}
                                                    members={householdMembers}
                                                />
                                            </Link>
                                        ))}
                                    </div>
                                )}
                            </Section>
                        );
                    })}
                </div>

                <Section title="Create Room or Space" subtitle="Rooms, floors, networks, or logical groups">
                    <form
                        onSubmit={(e) => {
                            e.preventDefault();
                            void form.handleSubmit();
                        }}
                        className="space-y-3"
                    >
                        <form.Field name="name">
                            {(field) => (
                                <div>
                                    <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                        Name
                                    </label>
                                    <input
                                        value={field.state.value}
                                        onChange={(e) => field.handleChange(e.target.value)}
                                        placeholder="e.g. Freddy's Room, Nursery, Garage"
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[16px] sm:py-1.5 sm:text-xs"
                                    />
                                </div>
                            )}
                        </form.Field>
                        <form.Field name="kind">
                            {(field) => (
                                <div>
                                    <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                        Kind
                                    </label>
                                    <select
                                        value={field.state.value}
                                        onChange={(e) => field.handleChange(e.target.value as SpaceKind)}
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-xs sm:py-1.5"
                                    >
                                        <option value="room">Room</option>
                                        <option value="floor">Floor</option>
                                        <option value="building">Building</option>
                                        <option value="network">Network / VLAN</option>
                                        <option value="logical_group">Logical Group</option>
                                    </select>
                                </div>
                            )}
                        </form.Field>
                        <form.Field name="description">
                            {(field) => (
                                <div>
                                    <label className="mb-1 block text-xs text-[var(--text-secondary)]">
                                        Description
                                    </label>
                                    <input
                                        value={field.state.value}
                                        onChange={(e) => field.handleChange(e.target.value)}
                                        placeholder="Optional notes"
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-2 text-[16px] sm:py-1.5 sm:text-xs"
                                    />
                                </div>
                            )}
                        </form.Field>
                        <Button type="submit" variant="primary" size="sm" disabled={createSpace.isPending}>
                            Add Room / Space
                        </Button>
                    </form>
                </Section>
            </div>

            <ModalDialog
                open={assignSpace !== null}
                onOpenChange={(open) => {
                    if (!open) setAssignSpace(null);
                }}
                mobileFullscreen
                title={assignSpace ? `Assign Multiple Devices to ${assignSpace.name}` : "Assign Devices"}
                description="Select multiple lights, room sensors, sound machines, cameras, or plugs to place in this room."
            >
                {assignSpace && (
                    <div className="space-y-3">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="text"
                                value={deviceSearch}
                                onChange={(e) => setDeviceSearch(e.target.value)}
                                placeholder="Search lights, sensors, appliances…"
                                className="h-10 w-full rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] pr-4 pl-9 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:text-xs"
                            />
                        </div>

                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {filteredResources.map((res) => {
                                const alreadyInRoom = existingInAssignSpace.has(res.id);
                                const checked = alreadyInRoom || selectedIds.includes(res.id);
                                return (
                                    <button
                                        key={res.id}
                                        type="button"
                                        disabled={alreadyInRoom}
                                        onClick={() =>
                                            setSelectedIds((prev) =>
                                                prev.includes(res.id)
                                                    ? prev.filter((id) => id !== res.id)
                                                    : [...prev, res.id],
                                            )
                                        }
                                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 text-left transition ${
                                            alreadyInRoom
                                                ? "cursor-default border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]/35 opacity-80"
                                                : checked
                                                  ? "border-[var(--accent)] bg-[var(--accent-soft)]/55"
                                                  : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <div className="min-w-0">
                                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                {res.name}
                                            </div>
                                            <div className="text-[10.5px] capitalize text-[var(--text-muted)]">
                                                {(res.kind as string).replaceAll("_", " ")}
                                                {alreadyInRoom ? " · Already in room" : ""}
                                            </div>
                                        </div>
                                        <span
                                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                                                checked
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-strong)]"
                                            }`}
                                        >
                                            {checked && <Check className="h-3 w-3" />}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                            <span className="inline-flex items-center gap-1.5 text-xs text-[var(--text-muted)]">
                                <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                                {selectedIds.length} selected
                            </span>
                            <div className="flex items-center gap-2">
                                <Button variant="ghost" size="sm" onClick={() => setAssignSpace(null)}>
                                    Cancel
                                </Button>
                                <Button
                                    variant="primary"
                                    size="sm"
                                    disabled={selectedIds.length === 0 || assignDevicesMut.isPending}
                                    onClick={() =>
                                        assignDevicesMut.mutate({
                                            spaceId: assignSpace.id,
                                            resourceIds: selectedIds,
                                        })
                                    }
                                >
                                    {assignDevicesMut.isPending
                                        ? "Assigning…"
                                        : `Assign ${selectedIds.length > 0 ? selectedIds.length : ""} Devices`}
                                </Button>
                            </div>
                        </div>
                    </div>
                )}
            </ModalDialog>
        </div>
    );
}
