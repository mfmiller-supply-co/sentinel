import { useState } from "react";
import { Palette, Plus, Save, Sparkles, Sun, Trash2, X } from "lucide-react";
import type { Resource } from "../api/client";
import {
    capturePresetFromLights,
    hexToHsv,
    presetOrbBackground,
    stopPreviewHex,
    type CustomLightPreset,
    type LightPresetStop,
} from "../lib/lightPresets";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Button, ModalDialog } from "./ui";

const QUICK_PALETTE_SWATCHES: Array<{ label: string; stop: LightPresetStop }> = [
    { label: "Holiday Red", stop: { mode: "color", hex: "#dc2626", hue: 0, saturation: 83 } },
    { label: "Pine Green", stop: { mode: "color", hex: "#16a34a", hue: 142, saturation: 87 } },
    { label: "Warm Gold", stop: { mode: "color", hex: "#f59e0b", hue: 38, saturation: 95 } },
    { label: "Ice Blue", stop: { mode: "color", hex: "#38bdf8", hue: 199, saturation: 77 } },
    { label: "Deep Blue", stop: { mode: "color", hex: "#2563eb", hue: 221, saturation: 84 } },
    { label: "Violet", stop: { mode: "color", hex: "#9333ea", hue: 271, saturation: 78 } },
    { label: "Coral", stop: { mode: "color", hex: "#fb7185", hue: 351, saturation: 55 } },
    { label: "Warm 2700K", stop: { mode: "ct", kelvin: 2700 } },
    { label: "Neutral 4000K", stop: { mode: "ct", kelvin: 4000 } },
];

const QUICK_STARTER_THEMES: Array<{ name: string; brightness: number; stops: LightPresetStop[] }> = [
    {
        name: "Christmas Lights",
        brightness: 90,
        stops: [
            { mode: "color", hex: "#dc2626", hue: 0, saturation: 83 },
            { mode: "color", hex: "#16a34a", hue: 142, saturation: 87 },
            { mode: "ct", kelvin: 2400 },
        ],
    },
    {
        name: "Cozy Ember",
        brightness: 45,
        stops: [
            { mode: "color", hex: "#f97316", hue: 25, saturation: 91 },
            { mode: "ct", kelvin: 2200 },
        ],
    },
    {
        name: "Movie Night",
        brightness: 20,
        stops: [
            { mode: "color", hex: "#4f46e5", hue: 243, saturation: 70 },
            { mode: "color", hex: "#7c3aed", hue: 262, saturation: 75 },
        ],
    },
    {
        name: "Sunset Glow",
        brightness: 75,
        stops: [
            { mode: "color", hex: "#fb7185", hue: 351, saturation: 55 },
            { mode: "color", hex: "#f59e0b", hue: 38, saturation: 95 },
            { mode: "color", hex: "#a855f7", hue: 271, saturation: 66 },
        ],
    },
];

export function RoomPresetModal({
    open,
    roomName,
    roomLights,
    editingPreset = null,
    existingPresets = [],
    onSave,
    onDelete,
    onApplyAfterSave,
    onClose,
}: {
    open: boolean;
    roomName?: string;
    roomLights?: Resource[];
    editingPreset?: CustomLightPreset | null;
    existingPresets?: CustomLightPreset[];
    onSave: (
        preset: Omit<CustomLightPreset, "id" | "created_at"> & { id?: string },
    ) => Promise<CustomLightPreset>;
    onDelete?: (id: string) => Promise<void>;
    onApplyAfterSave?: (preset: CustomLightPreset) => void;
    onClose: () => void;
}) {
    const captured = capturePresetFromLights(roomLights ?? []);
    const [editingId, setEditingId] = useState<string | undefined>(editingPreset?.id);
    const [name, setName] = useState(editingPreset?.name ?? "");
    const [brightness, setBrightness] = useState(editingPreset?.brightness ?? captured.brightness);
    const [stops, setStops] = useState<LightPresetStop[]>(editingPreset?.stops ?? captured.stops);
    const [saving, setSaving] = useState(false);

    if (!open) return null;

    const addStop = (stop: LightPresetStop) => {
        hapticTap("light");
        setStops((prev) => (prev.length >= 8 ? prev : [...prev, stop]));
    };

    const removeStop = (idx: number) => {
        hapticTap("light");
        setStops((prev) => (prev.length <= 1 ? prev : prev.filter((_, i) => i !== idx)));
    };

    const updateStopColor = (idx: number, hex: string) => {
        const hsv = hexToHsv(hex);
        setStops((prev) =>
            prev.map((s, i) =>
                i === idx ? { mode: "color", hex, hue: hsv.hue, saturation: hsv.saturation } : s,
            ),
        );
    };

    const updateStopKelvin = (idx: number, kelvin: number) => {
        setStops((prev) => prev.map((s, i) => (i === idx ? { mode: "ct", kelvin } : s)));
    };

    const handleSave = async (applyNow: boolean) => {
        const cleanName = name.trim();
        if (!cleanName) {
            toast.err("Give your preset a name (e.g. Christmas Lights)");
            return;
        }
        if (stops.length === 0) {
            toast.err("Add at least one color or white tone");
            return;
        }
        setSaving(true);
        hapticTap("medium");
        try {
            const saved = await onSave({
                id: editingId,
                name: cleanName,
                brightness,
                stops,
            });
            hapticTap("success");
            toast.ok(
                applyNow && roomName
                    ? `Saved "${saved.name}" and applied to ${roomName}`
                    : `Saved light preset "${saved.name}"`,
            );
            if (applyNow && onApplyAfterSave) {
                onApplyAfterSave(saved);
            }
            onClose();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not save preset");
        } finally {
            setSaving(false);
        }
    };

    const handleDelete = async (id: string, presetName: string) => {
        if (!onDelete) return;
        hapticTap("medium");
        try {
            await onDelete(id);
            toast.ok(`Deleted preset "${presetName}"`);
            if (editingId === id) {
                setEditingId(undefined);
                setName("");
            }
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not delete preset");
        }
    };

    return (
        <ModalDialog
            open={open}
            size="md"
            onOpenChange={(isOpen) => {
                if (!isOpen) onClose();
            }}
            title={editingId ? "Edit Light Preset" : "Save Custom Light Preset"}
            description={
                roomName
                    ? `Captured from ${roomName}'s current lights. Apply this preset to any room with one tap.`
                    : "Save a reusable color or multi-bulb palette you can apply to any room."
            }
        >
            <div className="space-y-4">
                {/* Live Multi-Color Orb Preview + Preset Name */}
                <div className="flex items-center gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                    <span
                        className="h-12 w-12 shrink-0 rounded-2xl border border-white/25 shadow-md"
                        style={{ background: presetOrbBackground(stops) }}
                    />
                    <div className="min-w-0 flex-1">
                        <label
                            htmlFor="preset-name-input"
                            className="mb-1 block text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]"
                        >
                            Preset Name
                        </label>
                        <input
                            id="preset-name-input"
                            value={name}
                            onChange={(e) => setName(e.target.value)}
                            placeholder="e.g. Christmas Lights, Cozy Night, Game Day"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>
                </div>

                {/* Quick Starter Templates (only when creating a new preset) */}
                {!editingId && (
                    <div className="space-y-1.5">
                        <div className="flex items-center justify-between text-[11px] font-semibold text-[var(--text-muted)]">
                            <span>Quick Starters</span>
                            {roomName && (roomLights?.length ?? 0) > 0 && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        const fresh = capturePresetFromLights(roomLights ?? []);
                                        setBrightness(fresh.brightness);
                                        setStops(fresh.stops);
                                        toast.ok(`Captured live lights from ${roomName}`);
                                    }}
                                    className="cursor-pointer font-semibold text-[var(--accent)] hover:underline"
                                >
                                    Recapture {roomName}
                                </button>
                            )}
                        </div>
                        <div className="no-scrollbar flex flex-nowrap gap-1.5 overflow-x-auto py-0.5">
                            {QUICK_STARTER_THEMES.map((tpl) => (
                                <button
                                    key={tpl.name}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setName(tpl.name);
                                        setBrightness(tpl.brightness);
                                        setStops(tpl.stops);
                                    }}
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <span
                                        className="h-3.5 w-3.5 rounded-full border border-white/25"
                                        style={{ background: presetOrbBackground(tpl.stops) }}
                                    />
                                    <span>{tpl.name}</span>
                                </button>
                            ))}
                        </div>
                    </div>
                )}

                {/* Palette Stops (distributed across bulbs in any room) */}
                <div className="space-y-2">
                    <div className="flex items-center justify-between">
                        <span className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                            <Palette className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Bulb Palette ({stops.length}{" "}
                            {stops.length === 1 ? "color" : "colors — cycles across room bulbs"})
                        </span>
                    </div>

                    <div className="flex flex-wrap items-center gap-2">
                        {stops.map((stop, idx) => {
                            const previewHex = stopPreviewHex(stop);
                            return (
                                <div
                                    key={`${stop.mode}-${idx}-${previewHex}`}
                                    className="inline-flex items-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 py-1.5 pr-2 pl-2.5"
                                >
                                    {stop.mode === "color" ? (
                                        <label className="relative flex cursor-pointer items-center gap-2">
                                            <span
                                                className="h-6 w-6 rounded-full border border-white/30 shadow-xs"
                                                style={{ backgroundColor: previewHex }}
                                            />
                                            <input
                                                type="color"
                                                value={previewHex}
                                                onChange={(e) => updateStopColor(idx, e.target.value)}
                                                aria-label={`Color stop ${idx + 1}`}
                                                className="sr-only"
                                            />
                                            <span className="font-mono text-[11px] font-semibold uppercase text-[var(--text-secondary)]">
                                                {previewHex}
                                            </span>
                                        </label>
                                    ) : (
                                        <div className="flex items-center gap-1.5">
                                            <span
                                                className="h-6 w-6 rounded-full border border-black/15 shadow-xs"
                                                style={{ backgroundColor: previewHex }}
                                            />
                                            <select
                                                value={stop.kelvin ?? 2700}
                                                onChange={(e) =>
                                                    updateStopKelvin(idx, Number(e.target.value))
                                                }
                                                aria-label={`White tone ${idx + 1}`}
                                                className="bg-transparent font-mono text-[11px] font-semibold text-[var(--text-secondary)] focus:outline-none"
                                            >
                                                <option value={2200}>2200K</option>
                                                <option value={2700}>2700K</option>
                                                <option value={3500}>3500K</option>
                                                <option value={4000}>4000K</option>
                                                <option value={5000}>5000K</option>
                                                <option value={6500}>6500K</option>
                                            </select>
                                        </div>
                                    )}
                                    {stops.length > 1 && (
                                        <button
                                            type="button"
                                            onClick={() => removeStop(idx)}
                                            aria-label={`Remove stop ${idx + 1}`}
                                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                        >
                                            <X className="h-3 w-3" />
                                        </button>
                                    )}
                                </div>
                            );
                        })}
                        {stops.length < 8 && (
                            <button
                                type="button"
                                onClick={() =>
                                    addStop({
                                        mode: "color",
                                        hex: "#16a34a",
                                        hue: 142,
                                        saturation: 87,
                                    })
                                }
                                className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-2xl border border-dashed border-[var(--border-strong)] px-3 text-xs font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                                <Plus className="h-3.5 w-3.5" />
                                Add Color
                            </button>
                        )}
                    </div>

                    {/* Quick Tap Swatches to append */}
                    <div className="flex flex-wrap gap-1.5 pt-1">
                        {QUICK_PALETTE_SWATCHES.map((sw) => (
                            <button
                                key={sw.label}
                                type="button"
                                disabled={stops.length >= 8}
                                onClick={() => addStop(sw.stop)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-2.5 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-40"
                            >
                                <span
                                    className="h-3 w-3 rounded-full border border-white/25"
                                    style={{ backgroundColor: stopPreviewHex(sw.stop) }}
                                />
                                <span>+ {sw.label}</span>
                            </button>
                        ))}
                    </div>
                </div>

                {/* Brightness Slider */}
                <div className="space-y-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 px-3.5 py-2.5">
                    <div className="flex items-center justify-between text-xs">
                        <span className="flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                            <Sun className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Brightness
                        </span>
                        <span className="font-mono text-xs font-bold tabular-nums text-[var(--accent)]">
                            {brightness}%
                        </span>
                    </div>
                    <input
                        type="range"
                        min={5}
                        max={100}
                        value={brightness}
                        onChange={(e) => setBrightness(Number(e.target.value))}
                        aria-label="Preset brightness"
                        className="w-full accent-[var(--accent)]"
                    />
                </div>

                {/* Existing Saved Presets Quick Manager */}
                {existingPresets.length > 0 && (
                    <div className="space-y-1.5 border-t border-[var(--border-subtle)]/70 pt-3">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                            Saved Presets ({existingPresets.length})
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {existingPresets.map((p) => (
                                <div
                                    key={p.id}
                                    className={`inline-flex items-center gap-1.5 rounded-full border py-1 pr-1.5 pl-2.5 text-xs ${
                                        editingId === p.id
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)]/30 text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <button
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setEditingId(p.id);
                                            setName(p.name);
                                            setBrightness(p.brightness);
                                            setStops(p.stops);
                                        }}
                                        className="inline-flex cursor-pointer items-center gap-1.5 font-medium hover:text-[var(--text-primary)]"
                                    >
                                        <span
                                            className="h-3 w-3 rounded-full border border-white/25"
                                            style={{ background: presetOrbBackground(p.stops) }}
                                        />
                                        <span>{p.name}</span>
                                    </button>
                                    {onDelete && (
                                        <button
                                            type="button"
                                            onClick={() => void handleDelete(p.id, p.name)}
                                            aria-label={`Delete ${p.name}`}
                                            className="flex h-5 w-5 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3 w-3" />
                                        </button>
                                    )}
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {/* Action Footer */}
                <div className="flex flex-wrap gap-2 pt-1">
                    <Button variant="ghost" onClick={onClose} className="min-h-[42px]">
                        Cancel
                    </Button>
                    <Button
                        variant={onApplyAfterSave && roomName ? "secondary" : "primary"}
                        disabled={saving || !name.trim()}
                        onClick={() => void handleSave(false)}
                        className="min-h-[42px] flex-1"
                    >
                        <Save className="h-4 w-4" />
                        {saving ? "Saving…" : editingId ? "Update Preset" : "Save Preset"}
                    </Button>
                    {onApplyAfterSave && roomName && (
                        <Button
                            variant="primary"
                            disabled={saving || !name.trim()}
                            onClick={() => void handleSave(true)}
                            className="min-h-[42px] flex-1"
                        >
                            <Sparkles className="h-4 w-4" />
                            Save & Apply
                        </Button>
                    )}
                </div>
            </div>
        </ModalDialog>
    );
}
