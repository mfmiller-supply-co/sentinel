import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ExternalLink,
    Link2,
    Plus,
    Unlink,
    Workflow,
    Zap,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type AutomationDefinition,
    type HouseAsset,
    type Resource,
} from "../../api/client";
import { toast } from "../../store/toastStore";
import { Badge, Button, EmptyState, IosSwitch, StatusDot, healthTone } from "../ui";
import { matchAutomationsForAsset, summarizeAutomationTrigger } from "./houseHelpers";

export function HouseAssetAutomationsTab({
    asset,
    onRefreshAsset,
}: {
    asset: HouseAsset;
    onRefreshAsset: () => Promise<void>;
}) {
    const queryClient = useQueryClient();
    const { data: automations = [], isLoading: autoLoading } = useQuery(sentinelQueries.automations());
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const [linkingOpen, setLinkingOpen] = useState(false);
    const [resourceQuery, setResourceQuery] = useState("");

    const linkedResource = useMemo<Resource | null>(
        () => resources.find((r) => r.id === asset.linked_resource_id) ?? null,
        [resources, asset.linked_resource_id],
    );

    const matchedAutomations = useMemo(
        () => matchAutomationsForAsset(asset, automations, linkedResource),
        [asset, automations, linkedResource],
    );

    const filteredResources = useMemo(() => {
        const q = resourceQuery.trim().toLowerCase();
        const pool = q
            ? resources.filter(
                  (r) =>
                      r.name.toLowerCase().includes(q) ||
                      r.kind.toLowerCase().includes(q) ||
                      (r.manufacturer ?? "").toLowerCase().includes(q) ||
                      (r.model ?? "").toLowerCase().includes(q),
              )
            : resources;
        return pool.slice(0, 24);
    }, [resources, resourceQuery]);

    const linkResourceMutation = useMutation({
        mutationFn: (resourceId: string | null) =>
            api.houseUpdateAsset(asset.id, {
                linked_resource_id: resourceId,
                connectivity_status: resourceId ? "connected" : "not_connected",
            }),
        onSuccess: async (_data, resourceId) => {
            setLinkingOpen(false);
            setResourceQuery("");
            toast.ok(resourceId ? "Linked live Sentinel device" : "Unlinked live device");
            await onRefreshAsset();
        },
        onError: (err: Error) => toast.err(err.message),
    });

    const toggleAutomationMutation = useMutation({
        mutationFn: (rule: AutomationDefinition) =>
            api.saveAutomation({ ...rule, enabled: !rule.enabled }),
        onSuccess: async (saved) => {
            toast.ok(`${saved.name} ${saved.enabled ? "enabled" : "paused"}`);
            await queryClient.invalidateQueries({ queryKey: ["automations"] });
        },
        onError: (err: Error) => toast.err(err.message),
    });

    return (
        <div className="space-y-4">
            {/* Live Smart-Home Device Link Card */}
            <div className="sentinel-surface-card rounded-2xl p-4 sm:p-5">
                <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
                    <div className="flex min-w-0 items-center gap-3">
                        <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Link2 className="h-5 w-5" />
                        </span>
                        <div className="min-w-0">
                            <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                {linkedResource ? linkedResource.name : "Link to a Live Device"}
                            </div>
                            <div className="truncate text-xs text-[var(--text-muted)]">
                                {linkedResource
                                    ? `${linkedResource.manufacturer ?? linkedResource.kind.replaceAll("_", " ")} · Synced with Sentinel controls & automations`
                                    : "Connect this equipment record to a live Sentinel device to surface its rules & controls here."}
                            </div>
                        </div>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {linkedResource && (
                            <>
                                <Badge tone={healthTone(linkedResource.health)}>
                                    <StatusDot
                                        tone={
                                            linkedResource.health === "healthy"
                                                ? "ok"
                                                : linkedResource.health === "degraded"
                                                  ? "warn"
                                                  : "err"
                                        }
                                    />
                                    {linkedResource.health}
                                </Badge>
                                <Link to="/resources/$resourceId" params={{ resourceId: linkedResource.id }}>
                                    <Button size="sm" variant="secondary">
                                        <ExternalLink className="h-3.5 w-3.5" />
                                        Controls
                                    </Button>
                                </Link>
                                <Button
                                    size="sm"
                                    variant="ghost"
                                    disabled={linkResourceMutation.isPending}
                                    onClick={() => linkResourceMutation.mutate(null)}
                                >
                                    <Unlink className="h-3.5 w-3.5" />
                                    Unlink
                                </Button>
                            </>
                        )}
                        <Button
                            size="sm"
                            variant={linkedResource ? "ghost" : "primary"}
                            onClick={() => setLinkingOpen((v) => !v)}
                        >
                            {linkingOpen ? "Close" : linkedResource ? "Change" : "Link Device"}
                        </Button>
                    </div>
                </div>

                {linkingOpen && (
                    <div className="mt-4 space-y-2.5 border-t border-[var(--border-subtle)] pt-3.5">
                        <input
                            type="search"
                            value={resourceQuery}
                            onChange={(e) => setResourceQuery(e.target.value)}
                            placeholder="Filter discovered devices (thermostat, plug, camera, switch…)"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        {filteredResources.length === 0 ? (
                            <p className="py-2 text-xs text-[var(--text-muted)]">
                                No matching discovered devices.
                            </p>
                        ) : (
                            <div className="grid max-h-60 gap-2 overflow-y-auto sm:grid-cols-2 lg:grid-cols-3">
                                {filteredResources.map((r) => {
                                    const isSelected = r.id === asset.linked_resource_id;
                                    return (
                                        <button
                                            key={r.id}
                                            type="button"
                                            disabled={linkResourceMutation.isPending}
                                            onClick={() => linkResourceMutation.mutate(r.id)}
                                            className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition active:scale-[0.99] ${
                                                isSelected
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/60"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--accent)]"
                                            }`}
                                        >
                                            <div className="min-w-0">
                                                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                    {r.name}
                                                </div>
                                                <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                    {r.kind.replaceAll("_", " ")}
                                                    {r.manufacturer ? ` · ${r.manufacturer}` : ""}
                                                </div>
                                            </div>
                                            {isSelected && <Badge tone="accent">Linked</Badge>}
                                        </button>
                                    );
                                })}
                            </div>
                        )}
                    </div>
                )}
            </div>

            {/* Linked Automations List */}
            <div className="sentinel-surface-card rounded-2xl p-4 sm:p-5">
                <div className="mb-3.5 flex flex-wrap items-center justify-between gap-2">
                    <div>
                        <h3 className="text-[15px] font-semibold text-[var(--text-primary)]">
                            Automations ({matchedAutomations.length})
                        </h3>
                        <p className="text-xs text-[var(--text-muted)]">
                            Rules referencing this device or its linked Sentinel resource.
                        </p>
                    </div>
                    <Link to="/automations">
                        <Button size="sm" variant="primary">
                            <Plus className="h-3.5 w-3.5" />
                            New Automation
                        </Button>
                    </Link>
                </div>

                {autoLoading ? (
                    <p className="py-6 text-center text-xs text-[var(--text-muted)]">
                        Loading automations…
                    </p>
                ) : matchedAutomations.length === 0 ? (
                    <EmptyState
                        title="No automations linked yet"
                        description={
                            linkedResource
                                ? `No rules target ${linkedResource.name} yet. Create one in Automations to schedule or react to this device.`
                                : "Link this home equipment to a live Sentinel device above or create a rule in Automations."
                        }
                        action={
                            <Link to="/automations">
                                <Button size="sm" variant="secondary">
                                    <Workflow className="h-3.5 w-3.5" />
                                    Open Automations
                                </Button>
                            </Link>
                        }
                    />
                ) : (
                    <div className="grid gap-2.5 md:grid-cols-2">
                        {matchedAutomations.map((rule) => (
                            <div
                                key={rule.id}
                                className="flex items-start justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3.5 transition hover:border-[var(--border-strong)]"
                            >
                                <div className="min-w-0 space-y-1.5">
                                    <div className="flex flex-wrap items-center gap-1.5">
                                        <Zap
                                            className={`h-3.5 w-3.5 shrink-0 ${
                                                rule.enabled
                                                    ? "text-[var(--accent)]"
                                                    : "text-[var(--text-muted)]"
                                            }`}
                                        />
                                        <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                            {rule.name}
                                        </span>
                                    </div>
                                    {rule.description && (
                                        <p className="line-clamp-2 text-xs text-[var(--text-secondary)]">
                                            {rule.description}
                                        </p>
                                    )}
                                    <div className="flex flex-wrap items-center gap-1.5 pt-0.5">
                                        <Badge tone={rule.enabled ? "ok" : "neutral"}>
                                            {rule.enabled ? "Active" : "Paused"}
                                        </Badge>
                                        <span className="rounded-md bg-[var(--bg-surface)] px-2 py-0.5 text-[11px] text-[var(--text-muted)]">
                                            {summarizeAutomationTrigger(rule)}
                                        </span>
                                        <span className="text-[11px] text-[var(--text-muted)]">
                                            {rule.actions.length} action{rule.actions.length === 1 ? "" : "s"}
                                        </span>
                                    </div>
                                </div>
                                <div className="flex shrink-0 flex-col items-end gap-2">
                                    <IosSwitch
                                        size="sm"
                                        checked={rule.enabled}
                                        disabled={toggleAutomationMutation.isPending}
                                        ariaLabel={`Toggle ${rule.name}`}
                                        onChange={() => toggleAutomationMutation.mutate(rule)}
                                    />
                                    <Link
                                        to="/automations"
                                        className="text-[11px] font-medium text-[var(--accent)] hover:underline"
                                    >
                                        Edit →
                                    </Link>
                                </div>
                            </div>
                        ))}
                    </div>
                )}
            </div>
        </div>
    );
}
