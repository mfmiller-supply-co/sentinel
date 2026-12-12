import { useState } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Box, CheckCircle2, Cpu, ExternalLink, Pencil, Plug, Plus, Trash2, X, Zap } from "lucide-react";
import { api, type HouseAsset, type HouseCircuit, type HouseRelationship } from "../../api/client";
import { toast } from "../../store/toastStore";
import { Badge, Button, IosSwitch, ModalDialog, SegmentedControl } from "../ui";
import {
    ampHandlePalette,
    getCircuitApplianceSummary,
    parseAppliancesList,
    serializeAppliancesList,
} from "./BreakerPanelBoard";

const AMP_PRESETS = [15, 20, 30, 40, 50, 60, 100] as const;

export function BreakerInspectorModal({
    open,
    onOpenChange,
    panelId,
    panelName,
    circuit,
    initialSlot,
    allAssets,
    relationships,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    panelId: string;
    panelName: string;
    /** Null means adding a brand-new breaker at `initialSlot` */
    circuit: HouseCircuit | null;
    initialSlot: number;
    allAssets: HouseAsset[];
    relationships: HouseRelationship[];
}) {
    const queryClient = useQueryClient();
    const isNew = circuit === null;

    // Form state keyed off circuit/initialSlot — parent mounts with a stable key or resets on open
    const sortedInitialPos = circuit ? [...circuit.positions].sort((a, b) => a - b) : [initialSlot];
    const [editingDetails, setEditingDetails] = useState(isNew);
    const [slotStart, setSlotStart] = useState<number>(sortedInitialPos[0] ?? initialSlot);
    const [poleCount, setPoleCount] = useState<1 | 2>(circuit && circuit.pole_count >= 2 ? 2 : 1);
    const [label, setLabel] = useState(circuit?.label_verbatim ?? "");
    const [amperes, setAmperes] = useState<string>(circuit?.amperes ? String(circuit.amperes) : "20");
    const [verified, setVerified] = useState<boolean>(
        circuit ? circuit.verification_status === "verified" : true,
    );
    const [note, setNote] = useState(circuit?.note ?? "");
    const [customAppliances, setCustomAppliances] = useState<string[]>(() =>
        parseAppliancesList(circuit?.load_notes),
    );
    const [newApplianceText, setNewApplianceText] = useState("");
    const [selectedAssetId, setSelectedAssetId] = useState("");

    const computedPositions = poleCount === 2 ? [slotStart, slotStart + 2] : [slotStart];
    const assetById = new Map(allAssets.map((a) => [a.id, a]));
    const { linkedAssets } = circuit
        ? getCircuitApplianceSummary(circuit, relationships, assetById)
        : { linkedAssets: [] };
    const linkedAssetIds = new Set(linkedAssets.map((l) => l.asset.id));
    const linkableAssets = allAssets
        .filter((a) => !linkedAssetIds.has(a.id) && a.id !== panelId)
        .sort((a, b) => a.name.localeCompare(b.name));

    const invalidateAll = async () => {
        await Promise.all([
            queryClient.invalidateQueries({ queryKey: ["house-circuits"] }),
            queryClient.invalidateQueries({ queryKey: ["house-relationships"] }),
            queryClient.invalidateQueries({ queryKey: ["house-asset"] }),
            queryClient.invalidateQueries({ queryKey: ["house-overview"] }),
        ]);
    };

    const saveDetailsMutation = useMutation({
        mutationFn: async () => {
            const parsedAmps = amperes.trim() ? Number.parseInt(amperes.trim(), 10) : null;
            const cleanAmps = parsedAmps && !Number.isNaN(parsedAmps) ? parsedAmps : null;
            const status = verified ? "verified" : "label_reported_untraced";
            const serializedLoads = serializeAppliancesList(customAppliances);
            if (circuit) {
                return api.houseUpdateCircuit(circuit.id, {
                    positions: computedPositions,
                    pole_count: poleCount,
                    label_verbatim: label.trim(),
                    amperes: cleanAmps,
                    verification_status: status,
                    note: note.trim() || null,
                    load_notes: serializedLoads,
                });
            }
            return api.houseCreateCircuit({
                panel_asset_id: panelId,
                positions: computedPositions,
                pole_count: poleCount,
                label_verbatim: label.trim(),
                amperes: cleanAmps,
                verification_status: status,
                note: note.trim() || null,
                load_notes: serializedLoads,
            });
        },
        onSuccess: async () => {
            toast.ok(circuit ? `Saved "${label.trim()}"` : `Added breaker "${label.trim()}"`);
            await invalidateAll();
            onOpenChange(false);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save breaker");
        },
    });

    const updateAppliancesMutation = useMutation({
        mutationFn: async (nextList: string[]) => {
            if (!circuit) return null;
            return api.houseUpdateCircuit(circuit.id, {
                load_notes: serializeAppliancesList(nextList),
            });
        },
        onSuccess: async (_res, nextList) => {
            setCustomAppliances(nextList);
            await invalidateAll();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not update appliances");
        },
    });

    const linkAssetMutation = useMutation({
        mutationFn: async (assetId: string) => {
            if (!circuit) return;
            return api.houseUpsertRelationship({
                source_kind: "circuit",
                source_id: circuit.id,
                target_kind: "asset",
                target_id: assetId,
                relationship_type: "powers",
                verification_status: "verified",
                notes: `Powered by slot ${circuit.positions.join("/")}`,
            });
        },
        onSuccess: async () => {
            setSelectedAssetId("");
            toast.ok("Linked device to breaker");
            await invalidateAll();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not link device");
        },
    });

    const unlinkAssetMutation = useMutation({
        mutationFn: (relId: string) => api.houseDeleteRelationship(relId),
        onSuccess: async () => {
            toast.info("Removed device from breaker");
            await invalidateAll();
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not remove device");
        },
    });

    const deleteBreakerMutation = useMutation({
        mutationFn: (id: string) => api.houseDeleteCircuit(id),
        onSuccess: async () => {
            toast.info("Breaker removed from panel");
            await invalidateAll();
            onOpenChange(false);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not delete breaker");
        },
    });

    const handleAddCustomAppliance = () => {
        const clean = newApplianceText.trim();
        if (!clean) return;
        if (customAppliances.some((a) => a.toLowerCase() === clean.toLowerCase())) {
            setNewApplianceText("");
            return;
        }
        const next = [...customAppliances, clean];
        setNewApplianceText("");
        if (circuit) {
            updateAppliancesMutation.mutate(next);
        } else {
            setCustomAppliances(next);
        }
    };

    const handleRemoveCustomAppliance = (name: string) => {
        const next = customAppliances.filter((a) => a !== name);
        if (circuit) {
            updateAppliancesMutation.mutate(next);
        } else {
            setCustomAppliances(next);
        }
    };

    const displayAmps = Number.parseInt(amperes, 10) || circuit?.amperes || null;
    const voltage = poleCount >= 2 ? 240 : 120;
    const maxWatts = displayAmps ? displayAmps * voltage : null;
    const continuousWatts = maxWatts ? Math.round(maxWatts * 0.8) : null;
    const palette = ampHandlePalette(displayAmps);

    return (
        <ModalDialog
            open={open}
            size="md"
            onOpenChange={onOpenChange}
            title={
                circuit ? `${circuit.label_verbatim}` : `Add Breaker · Slot ${computedPositions.join("/")}`
            }
            description={`${panelName} · Slot ${computedPositions.join("/")} · ${poleCount}-Pole (${voltage}V)`}
            footer={
                <div className="flex w-full items-center justify-between gap-2">
                    {circuit ? (
                        <Button
                            size="sm"
                            variant="ghost"
                            disabled={deleteBreakerMutation.isPending}
                            onClick={() => deleteBreakerMutation.mutate(circuit.id)}
                            className="text-[var(--status-err)] hover:bg-[var(--status-err-bg)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                            Remove
                        </Button>
                    ) : (
                        <span />
                    )}
                    <div className="flex items-center gap-2">
                        {circuit && (
                            <Link
                                to="/house/twin"
                                search={{ xray: "circuits", circuit: circuit.id } as Record<string, string>}
                                onClick={() => onOpenChange(false)}
                                className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] px-2.5 text-xs font-semibold text-[var(--status-warn)] transition hover:brightness-110"
                            >
                                <Box className="h-3.5 w-3.5" />
                                3D X-Ray
                            </Link>
                        )}
                        <Button size="sm" variant="ghost" onClick={() => onOpenChange(false)}>
                            Close
                        </Button>
                        {(editingDetails || isNew) && (
                            <Button
                                size="sm"
                                variant="primary"
                                disabled={!label.trim() || saveDetailsMutation.isPending}
                                onClick={() => saveDetailsMutation.mutate()}
                            >
                                {saveDetailsMutation.isPending
                                    ? "Saving…"
                                    : circuit
                                      ? "Save Changes"
                                      : "Add Breaker"}
                            </Button>
                        )}
                    </div>
                </div>
            }
        >
            <div className="space-y-4 text-xs">
                {/* Realistic Breaker Info Snapshot Strip (when inspecting an existing breaker) */}
                {circuit && (
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3">
                        <div className="flex items-center gap-3">
                            <div className="flex h-11 w-11 shrink-0 flex-col items-center justify-center rounded-lg border border-zinc-600/80 bg-zinc-900 text-white shadow-inner">
                                <span
                                    className={`font-mono text-sm font-extrabold leading-none ${palette.text}`}
                                >
                                    {displayAmps ?? "—"}
                                </span>
                                <span className="mt-0.5 font-mono text-[8px] font-semibold uppercase text-zinc-400">
                                    AMP
                                </span>
                            </div>
                            <div className="space-y-1">
                                <div className="flex flex-wrap items-center gap-1.5">
                                    <Badge tone="neutral">Slot {computedPositions.join("/")}</Badge>
                                    <Badge tone={poleCount >= 2 ? "warn" : "neutral"}>
                                        {poleCount}P · {voltage}V
                                    </Badge>
                                    <Badge tone={verified ? "ok" : "neutral"}>
                                        {verified ? "Verified" : "Untraced"}
                                    </Badge>
                                </div>
                                {maxWatts && continuousWatts && (
                                    <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                        Max {maxWatts.toLocaleString()}W · 80% continuous{" "}
                                        {continuousWatts.toLocaleString()}W
                                    </div>
                                )}
                            </div>
                        </div>

                        <Button
                            size="sm"
                            variant={editingDetails ? "secondary" : "ghost"}
                            onClick={() => setEditingDetails((v) => !v)}
                        >
                            <Pencil className="h-3.5 w-3.5" />
                            {editingDetails ? "Editing" : "Edit Specs"}
                        </Button>
                    </div>
                )}

                {/* Connected Appliances & Devices (front and center!) */}
                <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-3.5">
                    <div className="flex items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                            <Plug className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>
                                Appliances &amp; Loads ({linkedAssets.length + customAppliances.length})
                            </span>
                        </div>
                        <span className="text-[11px] text-[var(--text-muted)]">
                            Add or remove what this breaker powers
                        </span>
                    </div>

                    {linkedAssets.length === 0 && customAppliances.length === 0 ? (
                        <p className="rounded-lg bg-[var(--bg-subtle)]/40 px-3 py-2 text-[11.5px] text-[var(--text-muted)]">
                            No appliances listed yet — add outlets, lights, or link a home device below.
                        </p>
                    ) : (
                        <div className="flex flex-wrap gap-1.5">
                            {/* Registered Home Devices */}
                            {linkedAssets.map(({ rel, asset }) => (
                                <div
                                    key={rel.id}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--accent)]/35 bg-[var(--accent-soft)]/45 px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                                >
                                    <Cpu className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                    <Link
                                        to="/house/assets/$assetId"
                                        params={{ assetId: asset.id }}
                                        onClick={() => onOpenChange(false)}
                                        className="inline-flex items-center gap-1 hover:text-[var(--accent)] hover:underline"
                                    >
                                        <span>{asset.name}</span>
                                        <ExternalLink className="h-2.5 w-2.5 opacity-70" />
                                    </Link>
                                    <button
                                        type="button"
                                        disabled={unlinkAssetMutation.isPending}
                                        onClick={() => unlinkAssetMutation.mutate(rel.id)}
                                        aria-label={`Remove ${asset.name}`}
                                        title={`Remove ${asset.name}`}
                                        className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                    >
                                        <X className="h-3 w-3" />
                                    </button>
                                </div>
                            ))}

                            {/* Quick Appliances / Outlets / Rooms */}
                            {customAppliances.map((item) => (
                                <div
                                    key={item}
                                    className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-xs font-medium text-[var(--text-primary)]"
                                >
                                    <Zap className="h-3 w-3 shrink-0 text-amber-500" />
                                    <span>{item}</span>
                                    <button
                                        type="button"
                                        disabled={updateAppliancesMutation.isPending}
                                        onClick={() => handleRemoveCustomAppliance(item)}
                                        aria-label={`Remove ${item}`}
                                        title={`Remove ${item}`}
                                        className="ml-0.5 inline-flex h-4 w-4 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                    >
                                        <X className="h-3 w-3" />
                                    </button>
                                </div>
                            ))}
                        </div>
                    )}

                    {/* Quick Add Custom Appliance */}
                    <div className="flex gap-2 pt-1">
                        <input
                            type="text"
                            value={newApplianceText}
                            onChange={(e) => setNewApplianceText(e.target.value)}
                            onKeyDown={(e) => {
                                if (e.key === "Enter") {
                                    e.preventDefault();
                                    handleAddCustomAppliance();
                                }
                            }}
                            placeholder="Add appliance or room (e.g. Dishwasher, Garage Freezer)…"
                            className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[14px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                        />
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={!newApplianceText.trim() || updateAppliancesMutation.isPending}
                            onClick={handleAddCustomAppliance}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            Add
                        </Button>
                    </div>

                    {/* Link an Existing Home Device (only when circuit already exists) */}
                    {circuit && linkableAssets.length > 0 && (
                        <div className="flex gap-2">
                            <select
                                value={selectedAssetId}
                                onChange={(e) => setSelectedAssetId(e.target.value)}
                                aria-label="Link a registered home device"
                                className="h-9 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            >
                                <option value="">Link a home device from registry…</option>
                                {linkableAssets.map((a) => (
                                    <option key={a.id} value={a.id}>
                                        {a.name}
                                        {a.location_text ? ` (${a.location_text})` : ""}
                                    </option>
                                ))}
                            </select>
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={!selectedAssetId || linkAssetMutation.isPending}
                                onClick={() => {
                                    if (selectedAssetId) linkAssetMutation.mutate(selectedAssetId);
                                }}
                            >
                                <Cpu className="h-3.5 w-3.5" />
                                Link
                            </Button>
                        </div>
                    )}
                </div>

                {/* Read-only note preview when not editing specs */}
                {circuit && !editingDetails && circuit.note && (
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                        <span className="font-semibold text-[var(--text-primary)]">Notes: </span>
                        {circuit.note}
                    </div>
                )}

                {/* Breaker Hardware Specs Editor (open immediately for new breakers, toggleable for existing) */}
                {(editingDetails || isNew) && (
                    <div className="space-y-3.5 border-t border-[var(--border-subtle)] pt-3.5">
                        <div>
                            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                Circuit Label
                            </label>
                            <input
                                type="text"
                                value={label}
                                onChange={(e) => setLabel(e.target.value)}
                                placeholder="e.g. Kitchen Outlets, Well Pump, Master Bedroom"
                                autoFocus={isNew}
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[15px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </div>

                        <div className="grid grid-cols-2 gap-3">
                            <div>
                                <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                    Starting Slot
                                </label>
                                <input
                                    type="number"
                                    min={1}
                                    max={84}
                                    value={slotStart}
                                    onChange={(e) => setSlotStart(Math.max(1, Number(e.target.value) || 1))}
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                    Breaker Type
                                </label>
                                <SegmentedControl<"1" | "2">
                                    ariaLabel="Breaker pole type"
                                    value={String(poleCount) as "1" | "2"}
                                    onChange={(v) => setPoleCount(v === "2" ? 2 : 1)}
                                    size="sm"
                                    tone="accent"
                                    className="w-full"
                                    options={[
                                        { value: "1", label: "1P · 120V" },
                                        { value: "2", label: "2P · 240V" },
                                    ]}
                                />
                            </div>
                        </div>

                        <div>
                            <label className="mb-1.5 block font-medium text-[var(--text-secondary)]">
                                Amperage Rating
                            </label>
                            <div className="flex flex-wrap items-center gap-1.5">
                                {AMP_PRESETS.map((preset) => (
                                    <button
                                        key={preset}
                                        type="button"
                                        onClick={() => setAmperes(String(preset))}
                                        className={`cursor-pointer rounded-lg border px-2.5 py-1 font-mono text-xs font-semibold transition ${
                                            amperes === String(preset)
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--accent)]"
                                        }`}
                                    >
                                        {preset}A
                                    </button>
                                ))}
                                <input
                                    type="number"
                                    min={5}
                                    max={400}
                                    value={amperes}
                                    onChange={(e) => setAmperes(e.target.value)}
                                    placeholder="Custom"
                                    aria-label="Custom amperage"
                                    className="h-7 w-20 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs text-[var(--text-primary)]"
                                />
                            </div>
                        </div>

                        <div className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2.5">
                            <div className="flex items-center gap-2">
                                <CheckCircle2 className="h-4 w-4 text-[var(--status-ok)]" />
                                <div>
                                    <div className="font-medium text-[var(--text-primary)]">
                                        Circuit verified
                                    </div>
                                    <div className="text-[11px] text-[var(--text-muted)]">
                                        Confirmed by flipping breaker or tracing outlets
                                    </div>
                                </div>
                            </div>
                            <IosSwitch
                                checked={verified}
                                onChange={setVerified}
                                ariaLabel="Circuit verified"
                            />
                        </div>

                        <div>
                            <label className="mb-1 block font-medium text-[var(--text-secondary)]">
                                Notes (optional)
                            </label>
                            <textarea
                                rows={2}
                                value={note}
                                onChange={(e) => setNote(e.target.value)}
                                placeholder="e.g. AFCI/GFCI combo breaker, fed from subpanel…"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[14px] text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none sm:text-xs"
                            />
                        </div>
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
