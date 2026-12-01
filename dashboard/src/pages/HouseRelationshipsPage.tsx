import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowDown, ArrowRight, CheckCircle2, List, Network, Plus, Trash2 } from "lucide-react";
import { api, sentinelQueries, type HouseRelationship } from "../api/client";
import { HouseSubNav, verificationStatusMeta } from "../components/house/HouseShared";
import { HouseTopologyGraph } from "../components/house/HouseTopologyGraph";
import { Badge, Button, EmptyState, ModalDialog, PageHeader } from "../components/ui";

const REL_TYPES = [
    "all",
    "feeds",
    "controls",
    "serves",
    "located_in",
    "backs_up",
    "monitors",
    "part_of",
] as const;

export function HouseRelationshipsPage() {
    const queryClient = useQueryClient();
    const [typeFilter, setTypeFilter] = useState<string>("all");
    const [verifFilter, setVerifFilter] = useState<string>("all");
    const [viewMode, setViewMode] = useState<"graph" | "list">("graph");
    const [modalOpen, setModalOpen] = useState(false);

    const [editingId, setEditingId] = useState<string | null>(null);
    const [sourceId, setSourceId] = useState("");
    const [targetId, setTargetId] = useState("");
    const [relType, setRelType] = useState("feeds");
    const [verifStatus, setVerifStatus] = useState("tentative");
    const [evidenceRef, setEvidenceRef] = useState("");
    const [notes, setNotes] = useState("");

    const { data: relationships = [], isLoading } = useQuery(sentinelQueries.houseRelationships(null));
    const { data: assets = [] } = useQuery(sentinelQueries.houseAssets(null));

    const assetMap = useMemo(() => new Map(assets.map((a) => [a.id, a])), [assets]);

    const filtered = useMemo(() => {
        return relationships.filter((r) => {
            if (typeFilter !== "all" && r.relationship_type !== typeFilter) return false;
            if (verifFilter === "verified" && r.verification_status !== "verified") return false;
            if (verifFilter === "unverified" && r.verification_status === "verified") return false;
            return true;
        });
    }, [relationships, typeFilter, verifFilter]);

    const refresh = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-relationships"] }),
            queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
        ]);
    };

    const upsertMutation = useMutation({
        mutationFn: async () =>
            api.houseUpsertRelationship({
                id: editingId,
                source_kind: "asset",
                source_id: sourceId,
                target_kind: "asset",
                target_id: targetId,
                relationship_type: relType,
                verification_status: verifStatus,
                evidence_ref: evidenceRef.trim() || null,
                notes: notes.trim() || null,
            }),
        onSuccess: async () => {
            setModalOpen(false);
            setEditingId(null);
            await refresh();
        },
    });

    const deleteMutation = useMutation({
        mutationFn: async (id: string) => api.houseDeleteRelationship(id),
        onSuccess: refresh,
    });

    const openNew = () => {
        setEditingId(null);
        setSourceId(assets[0]?.id ?? "");
        setTargetId(assets[1]?.id ?? "");
        setRelType("feeds");
        setVerifStatus("tentative");
        setEvidenceRef("");
        setNotes("");
        setModalOpen(true);
    };

    const openVerify = (r: HouseRelationship) => {
        setEditingId(r.id);
        setSourceId(r.source_id);
        setTargetId(r.target_id);
        setRelType(r.relationship_type);
        setVerifStatus(r.verification_status);
        setEvidenceRef(r.evidence_ref ?? "");
        setNotes(r.notes ?? "");
        setModalOpen(true);
    };

    return (
        <div className="space-y-4 sm:space-y-5">
            <div className="hidden sm:block">
                <PageHeader
                    title="System Relationships & Dependencies"
                    description="Typed links showing what feeds, controls, serves, or backs up each piece of equipment. Likely or tentative links stay explicitly unverified until confirmed."
                    actions={
                        <Button size="sm" variant="primary" onClick={openNew}>
                            <Plus className="h-3.5 w-3.5" />
                            Add Relationship
                        </Button>
                    }
                />
            </div>

            <HouseSubNav />

            {/* Single-row Horizontally Scrollable Type Filter Strip */}
            <div className="no-scrollbar -mx-3.5 flex items-center gap-1.5 overflow-x-auto px-3.5 py-0.5 sm:mx-0 sm:px-0">
                {REL_TYPES.map((t) => {
                    const active = typeFilter === t;
                    return (
                        <button
                            key={t}
                            type="button"
                            onClick={() => setTypeFilter(t)}
                            className={`inline-flex min-h-[40px] shrink-0 cursor-pointer items-center rounded-full border px-3.5 text-[13.5px] font-medium whitespace-nowrap capitalize transition-all active:scale-[0.97] sm:min-h-0 sm:py-1.5 sm:text-xs ${
                                active
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-primary)]"
                            }`}
                        >
                            {t === "all" ? "All Types" : t.replaceAll("_", " ")}
                        </button>
                    );
                })}
            </div>

            <div className="flex flex-wrap items-center justify-between gap-2">
                <select
                    aria-label="Filter by verification status"
                    value={verifFilter}
                    onChange={(e) => setVerifFilter(e.target.value)}
                    className="h-11 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[15px] text-[var(--text-primary)] sm:h-9 sm:flex-none sm:rounded-[var(--radius-sm)] sm:text-xs"
                >
                    <option value="all">All verification states ({relationships.length})</option>
                    <option value="verified">Verified only</option>
                    <option value="unverified">Unverified / Tentative</option>
                </select>

                <div className="flex items-center gap-2">
                    <div className="inline-flex rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                        <button
                            type="button"
                            onClick={() => setViewMode("graph")}
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                                viewMode === "graph"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Network className="h-3.5 w-3.5" /> Topology
                        </button>
                        <button
                            type="button"
                            onClick={() => setViewMode("list")}
                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-lg px-3 text-xs font-semibold transition ${
                                viewMode === "list"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <List className="h-3.5 w-3.5" /> List
                        </button>
                    </div>
                    <Button size="sm" variant="primary" className="sm:hidden" onClick={openNew}>
                        <Plus className="h-4 w-4" />
                        Add
                    </Button>
                </div>
            </div>

            {isLoading ? (
                <p className="py-8 text-center text-[14.5px] text-[var(--text-muted)] sm:text-xs">
                    Loading relationships…
                </p>
            ) : filtered.length === 0 ? (
                <EmptyState
                    title="No matching relationships"
                    description="Add a typed relationship to document which thermostat serves a zone, which breaker feeds a pump, or how HVAC components connect."
                    action={
                        <Button variant="primary" onClick={openNew}>
                            <Plus className="h-4 w-4" />
                            Add Relationship
                        </Button>
                    }
                />
            ) : viewMode === "graph" ? (
                <HouseTopologyGraph
                    relationships={filtered}
                    assetMap={assetMap}
                    onEditRelationship={openVerify}
                />
            ) : (
                <div className="space-y-3">
                    {filtered.map((r) => {
                        const src = assetMap.get(r.source_id);
                        const dst = assetMap.get(r.target_id);
                        const vMeta = verificationStatusMeta(r.verification_status);
                        return (
                            <div
                                key={r.id}
                                className="sentinel-surface-card flex flex-col justify-between gap-3 rounded-xl p-4 md:flex-row md:items-center md:rounded-[var(--radius-md)]"
                            >
                                <div className="min-w-0 space-y-2">
                                    {/* Stacked vertical chain on mobile, horizontal chain on desktop */}
                                    <div className="flex flex-col items-start gap-1.5 sm:flex-row sm:flex-wrap sm:items-center sm:gap-2">
                                        <Link
                                            to="/house/assets/$assetId"
                                            params={{ assetId: r.source_id }}
                                            className="text-[15.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline sm:text-xs"
                                        >
                                            {src?.name ?? r.source_id}
                                        </Link>
                                        <div className="flex items-center gap-1.5">
                                            <ArrowDown className="h-3.5 w-3.5 text-[var(--text-muted)] sm:hidden" />
                                            <ArrowRight className="hidden h-3.5 w-3.5 text-[var(--text-muted)] sm:block" />
                                            <Badge tone="accent">
                                                {r.relationship_type.replaceAll("_", " ")}
                                            </Badge>
                                            <ArrowRight className="hidden h-3.5 w-3.5 text-[var(--text-muted)] sm:block" />
                                        </div>
                                        <Link
                                            to="/house/assets/$assetId"
                                            params={{ assetId: r.target_id }}
                                            className="text-[15.5px] font-semibold text-[var(--text-primary)] hover:text-[var(--accent)] hover:underline sm:text-xs"
                                        >
                                            {dst?.name ?? r.target_id}
                                        </Link>
                                    </div>

                                    {r.notes && (
                                        <p className="text-[13.5px] leading-relaxed text-[var(--text-secondary)] sm:text-xs">
                                            {r.notes}
                                        </p>
                                    )}

                                    <div className="flex flex-wrap items-center gap-2 text-[12.5px] text-[var(--text-muted)] sm:text-[11px]">
                                        <Badge tone={vMeta.tone}>{vMeta.label}</Badge>
                                        <span>Source: {r.provenance}</span>
                                        {r.evidence_ref && (
                                            <span className="font-mono">{r.evidence_ref}</span>
                                        )}
                                    </div>
                                </div>

                                <div className="flex items-center gap-2 border-t border-[var(--border-subtle)] pt-2.5 md:shrink-0 md:border-t-0 md:pt-0">
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        className="flex-1 md:flex-none"
                                        onClick={() => openVerify(r)}
                                    >
                                        <CheckCircle2 className="h-4 w-4 sm:h-3.5 sm:w-3.5" />
                                        Edit / Verify
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        aria-label="Delete relationship"
                                        onClick={() => deleteMutation.mutate(r.id)}
                                    >
                                        <Trash2 className="h-4 w-4 text-[var(--status-err)] sm:h-3.5 sm:w-3.5" />
                                    </Button>
                                </div>
                            </div>
                        );
                    })}
                </div>
            )}

            <ModalDialog
                open={modalOpen}
                onOpenChange={setModalOpen}
                title={editingId ? "Edit / Verify Relationship" : "Add System Relationship"}
                description="Do not mark a relationship Verified unless physically traced or confirmed by evidence."
                footer={
                    <>
                        <Button variant="ghost" onClick={() => setModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={
                                !sourceId || !targetId || sourceId === targetId || upsertMutation.isPending
                            }
                            onClick={() => upsertMutation.mutate()}
                        >
                            Save Relationship
                        </Button>
                    </>
                }
            >
                <div className="space-y-3 text-[14px] sm:text-xs">
                    <label className="block space-y-1">
                        <span className="font-medium">Source Component</span>
                        <select
                            value={sourceId}
                            onChange={(e) => setSourceId(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        >
                            {assets.map((a) => (
                                <option key={a.id} value={a.id}>
                                    {a.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1">
                            <span className="font-medium">Relationship Type</span>
                            <select
                                value={relType}
                                onChange={(e) => setRelType(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="feeds">Feeds</option>
                                <option value="controls">Controls</option>
                                <option value="serves">Serves</option>
                                <option value="located_in">Located In</option>
                                <option value="backs_up">Backs Up</option>
                                <option value="monitors">Monitors</option>
                                <option value="part_of">Part Of</option>
                            </select>
                        </label>
                        <label className="block space-y-1">
                            <span className="font-medium">Verification Status</span>
                            <select
                                value={verifStatus}
                                onChange={(e) => setVerifStatus(e.target.value)}
                                className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                            >
                                <option value="tentative">Tentative</option>
                                <option value="likely_unverified">Likely (Unverified)</option>
                                <option value="label_reported_untraced">Label Reported (Untraced)</option>
                                <option value="verified">Physically Verified</option>
                            </select>
                        </label>
                    </div>
                    <label className="block space-y-1">
                        <span className="font-medium">Target Component</span>
                        <select
                            value={targetId}
                            onChange={(e) => setTargetId(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        >
                            {assets.map((a) => (
                                <option key={a.id} value={a.id}>
                                    {a.name}
                                </option>
                            ))}
                        </select>
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Evidence Reference</span>
                        <input
                            type="text"
                            value={evidenceRef}
                            onChange={(e) => setEvidenceRef(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[16px] sm:py-2 sm:text-xs"
                        />
                    </label>
                    <label className="block space-y-1">
                        <span className="font-medium">Notes</span>
                        <textarea
                            rows={2}
                            value={notes}
                            onChange={(e) => setNotes(e.target.value)}
                            className="w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-3 text-[16px] sm:p-2.5 sm:text-xs"
                        />
                    </label>
                </div>
            </ModalDialog>
        </div>
    );
}
