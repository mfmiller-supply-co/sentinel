import { useForm } from "@tanstack/react-form";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { api, type SpaceKind } from "../api/client";
import { Badge, Button, PageHeader, Section } from "../components/ui";

export function SpacesPage() {
    const qc = useQueryClient();
    const { data: spaces = [] } = useQuery({ queryKey: ["spaces"], queryFn: api.listSpaces });
    const { data: resources = [] } = useQuery({ queryKey: ["resources"], queryFn: api.listResources });
    const { data: rels = [] } = useQuery({ queryKey: ["relationships"], queryFn: api.listRelationships });

    const createSpace = useMutation({
        mutationFn: api.createSpace,
        onSuccess: () => void qc.invalidateQueries({ queryKey: ["spaces"] }),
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

    const resourceById = new Map(resources.map((r) => [r.id, r]));

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="Spaces & Topology"
                description="Buildings, floors, rooms, VLAN networks, and logical groups with explicit resource relationships."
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
                                actions={<Badge>{space.kind}</Badge>}
                            >
                                {members.length === 0 ? (
                                    <div className="text-xs text-[var(--text-muted)]">
                                        No resources assigned.
                                    </div>
                                ) : (
                                    <div className="flex flex-wrap gap-2">
                                        {members.map((m) => (
                                            <Link
                                                key={m.id}
                                                to="/resources/$resourceId"
                                                params={{ resourceId: m.id }}
                                                className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-xs font-medium text-[var(--text-primary)] hover:border-[var(--accent)]"
                                            >
                                                {m.name}
                                            </Link>
                                        ))}
                                    </div>
                                )}
                            </Section>
                        );
                    })}
                </div>

                <Section title="Create Space" subtitle="Rooms, floors, networks, or groups">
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
                                        placeholder="e.g. Garage, IoT VLAN 30"
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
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
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                                    >
                                        <option value="building">Building</option>
                                        <option value="floor">Floor</option>
                                        <option value="room">Room</option>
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
                                        className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs"
                                    />
                                </div>
                            )}
                        </form.Field>
                        <Button type="submit" variant="primary" size="sm" disabled={createSpace.isPending}>
                            Add Space
                        </Button>
                    </form>
                </Section>
            </div>
        </div>
    );
}
