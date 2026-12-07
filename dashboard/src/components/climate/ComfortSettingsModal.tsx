import { useState } from "react";
import { Minus, Plus } from "lucide-react";
import type { Resource } from "../../api/client";
import {
    CLIMATE_MAX_TEMP_F,
    CLIMATE_MIN_TEMP_F,
    COMFORT_ICONS,
    type ComfortIconKey,
    type ComfortModeOption,
    type ComfortSetting,
    type ThermostatComfortOverride,
} from "../../climate/comfortSettings";
import { toast } from "../../store/toastStore";
import { Button, ModalDialog } from "../ui";

export function ComfortSettingsModal({
    editingComfort,
    thermostats,
    isSaving,
    onClose,
    onSave,
}: {
    editingComfort: ComfortSetting | null;
    thermostats: Resource[];
    isSaving: boolean;
    onClose: () => void;
    onSave: (updated: ComfortSetting) => void;
}) {
    if (!editingComfort) {
        return (
            <ModalDialog
                open={false}
                onOpenChange={(open) => {
                    if (!open) onClose();
                }}
                title="New Comfort Setting"
                description="Set default Heat/Cool targets and optional per-thermostat overrides."
                size="md"
            >
                {null}
            </ModalDialog>
        );
    }

    return (
        <ComfortSettingsModalInner
            key={editingComfort.id}
            editingComfort={editingComfort}
            thermostats={thermostats}
            isSaving={isSaving}
            onClose={onClose}
            onSave={onSave}
        />
    );
}

function ComfortSettingsModalInner({
    editingComfort,
    thermostats,
    isSaving,
    onClose,
    onSave,
}: {
    editingComfort: ComfortSetting;
    thermostats: Resource[];
    isSaving: boolean;
    onClose: () => void;
    onSave: (updated: ComfortSetting) => void;
}) {
    const [draftName, setDraftName] = useState(editingComfort.name);
    const [draftIcon, setDraftIcon] = useState<ComfortIconKey>(editingComfort.icon);
    const [draftHeatF, setDraftHeatF] = useState(editingComfort.heatF);
    const [draftCoolF, setDraftCoolF] = useState(editingComfort.coolF);
    const [draftMode, setDraftMode] = useState<ComfortModeOption>(editingComfort.mode);
    const [draftOverrides, setDraftOverrides] = useState<Record<string, ThermostatComfortOverride>>(() =>
        editingComfort.overrides ? { ...editingComfort.overrides } : {},
    );

    const toggleThermostatOverride = (thermostatId: string) => {
        setDraftOverrides((prev) => {
            if (prev[thermostatId]) {
                const next = { ...prev };
                delete next[thermostatId];
                return next;
            }
            return {
                ...prev,
                [thermostatId]: {
                    heatF: draftHeatF,
                    coolF: draftCoolF,
                    mode: draftMode,
                },
            };
        });
    };

    const updateThermostatOverride = (thermostatId: string, patch: Partial<ThermostatComfortOverride>) => {
        setDraftOverrides((prev) => {
            const cur = prev[thermostatId] ?? {
                heatF: draftHeatF,
                coolF: draftCoolF,
                mode: draftMode,
            };
            let nextHeat = patch.heatF ?? cur.heatF;
            let nextCool = patch.coolF ?? cur.coolF;
            nextHeat = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F - 2, nextHeat));
            nextCool = Math.max(CLIMATE_MIN_TEMP_F + 2, Math.min(CLIMATE_MAX_TEMP_F, nextCool));
            if (patch.heatF !== undefined && nextCool < nextHeat + 2) nextCool = nextHeat + 2;
            if (patch.coolF !== undefined && nextHeat > nextCool - 2) nextHeat = nextCool - 2;
            return {
                ...prev,
                [thermostatId]: {
                    heatF: nextHeat,
                    coolF: nextCool,
                    mode: patch.mode ?? cur.mode,
                },
            };
        });
    };

    const handleSaveComfortDraft = () => {
        const cleanName = draftName.trim();
        if (!cleanName) {
            toast.err("Enter a name for this comfort setting");
            return;
        }
        const safeHeat = Math.max(CLIMATE_MIN_TEMP_F, Math.min(CLIMATE_MAX_TEMP_F - 2, draftHeatF));
        const safeCool = Math.max(safeHeat + 2, Math.min(CLIMATE_MAX_TEMP_F, draftCoolF));
        const cleanOverrides = Object.keys(draftOverrides).length > 0 ? draftOverrides : undefined;
        const updated: ComfortSetting = {
            ...editingComfort,
            name: cleanName,
            icon: draftIcon,
            heatF: safeHeat,
            coolF: safeCool,
            mode: draftMode,
            overrides: cleanOverrides,
        };
        onSave(updated);
    };

    return (
        <ModalDialog
            open
            onOpenChange={(open) => {
                if (!open) onClose();
            }}
            title={editingComfort.name ? `Edit "${editingComfort.name}"` : "New Comfort Setting"}
            description="Set default Heat/Cool targets and optional per-thermostat overrides."
            size="md"
            footer={
                <>
                    <Button variant="ghost" onClick={onClose}>
                        Cancel
                    </Button>
                    <Button variant="primary" disabled={isSaving} onClick={handleSaveComfortDraft}>
                        {isSaving ? "Saving…" : "Save Comfort Setting"}
                    </Button>
                </>
            }
        >
            <div className="space-y-4">
                <div>
                    <label
                        htmlFor="comfort-name"
                        className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                    >
                        Preset Name
                    </label>
                    <input
                        id="comfort-name"
                        type="text"
                        maxLength={32}
                        value={draftName}
                        onChange={(e) => setDraftName(e.target.value)}
                        placeholder="e.g. Home, Sleep, Cozy Evening"
                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                    />
                </div>

                <div>
                    <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">Icon</div>
                    <div className="grid grid-cols-3 gap-1.5">
                        {COMFORT_ICONS.map(({ id, label, Icon }) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setDraftIcon(id)}
                                className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border text-xs font-semibold transition ${
                                    draftIcon === id
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Icon className="h-3.5 w-3.5" />
                                {label}
                            </button>
                        ))}
                    </div>
                </div>

                <div className="grid grid-cols-2 gap-3">
                    <div className="rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3 text-center">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                            Default Heat
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-1">
                            <button
                                type="button"
                                onClick={() => setDraftHeatF((v) => Math.max(CLIMATE_MIN_TEMP_F, v - 1))}
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                            >
                                <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="font-mono text-lg font-bold text-[var(--text-primary)]">
                                {draftHeatF}°F
                            </span>
                            <button
                                type="button"
                                onClick={() =>
                                    setDraftHeatF((v) => {
                                        const next = Math.min(CLIMATE_MAX_TEMP_F - 2, v + 1);
                                        if (draftCoolF < next + 2) setDraftCoolF(next + 2);
                                        return next;
                                    })
                                }
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                            >
                                <Plus className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>

                    <div className="rounded-2xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/45 p-3 text-center">
                        <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                            Default Cool
                        </div>
                        <div className="mt-2 flex items-center justify-between gap-1">
                            <button
                                type="button"
                                onClick={() =>
                                    setDraftCoolF((v) => {
                                        const next = Math.max(CLIMATE_MIN_TEMP_F + 2, v - 1);
                                        if (draftHeatF > next - 2) setDraftHeatF(next - 2);
                                        return next;
                                    })
                                }
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                            >
                                <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="font-mono text-lg font-bold text-[var(--text-primary)]">
                                {draftCoolF}°F
                            </span>
                            <button
                                type="button"
                                onClick={() => setDraftCoolF((v) => Math.min(CLIMATE_MAX_TEMP_F, v + 1))}
                                className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] active:scale-90"
                            >
                                <Plus className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>
                </div>

                <div>
                    <div className="mb-1.5 text-xs font-medium text-[var(--text-secondary)]">
                        HVAC Mode When Applied
                    </div>
                    <div className="grid grid-cols-5 gap-1">
                        {(
                            [
                                ["keep", "Keep"],
                                ["heat", "Heat"],
                                ["cool", "Cool"],
                                ["auto", "Auto"],
                                ["off", "Off"],
                            ] as const
                        ).map(([id, label]) => (
                            <button
                                key={id}
                                type="button"
                                onClick={() => setDraftMode(id)}
                                className={`min-h-[36px] cursor-pointer rounded-xl border text-xs font-semibold transition ${
                                    draftMode === id
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {label}
                            </button>
                        ))}
                    </div>
                </div>

                {/* Per-Thermostat Target Overrides */}
                {thermostats.length > 0 && (
                    <div className="space-y-2 border-t border-[var(--border-subtle)]/70 pt-3">
                        <div>
                            <div className="text-xs font-semibold text-[var(--text-primary)]">
                                Per-Thermostat Targets
                            </div>
                            <p className="text-[11px] text-[var(--text-muted)]">
                                Optional: set different temperatures for individual zones (e.g. cooler
                                downstairs for Sleep).
                            </p>
                        </div>
                        <div className="space-y-2">
                            {thermostats.map((t) => {
                                const ov = draftOverrides[t.id];
                                const isCustom = Boolean(ov);
                                return (
                                    <div
                                        key={t.id}
                                        className="rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3"
                                    >
                                        <div className="flex items-center justify-between gap-2">
                                            <span className="text-xs font-semibold text-[var(--text-primary)]">
                                                {t.name}
                                            </span>
                                            <button
                                                type="button"
                                                onClick={() => toggleThermostatOverride(t.id)}
                                                className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-semibold transition ${
                                                    isCustom
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {isCustom ? "Custom" : "Use Default"}
                                            </button>
                                        </div>
                                        {ov && (
                                            <div className="mt-2.5 grid grid-cols-2 gap-2">
                                                <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)]/75 px-2.5 py-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateThermostatOverride(t.id, {
                                                                heatF: ov.heatF - 1,
                                                            })
                                                        }
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                    >
                                                        <Minus className="h-3 w-3" />
                                                    </button>
                                                    <div className="text-center">
                                                        <div className="text-[9.5px] font-semibold uppercase text-[var(--accent)]">
                                                            Heat
                                                        </div>
                                                        <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                                            {ov.heatF}°F
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateThermostatOverride(t.id, {
                                                                heatF: ov.heatF + 1,
                                                            })
                                                        }
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                    >
                                                        <Plus className="h-3 w-3" />
                                                    </button>
                                                </div>
                                                <div className="flex items-center justify-between rounded-xl bg-[var(--bg-canvas)]/75 px-2.5 py-1.5">
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateThermostatOverride(t.id, {
                                                                coolF: ov.coolF - 1,
                                                            })
                                                        }
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                    >
                                                        <Minus className="h-3 w-3" />
                                                    </button>
                                                    <div className="text-center">
                                                        <div className="text-[9.5px] font-semibold uppercase text-[var(--status-info)]">
                                                            Cool
                                                        </div>
                                                        <div className="font-mono text-xs font-bold text-[var(--text-primary)]">
                                                            {ov.coolF}°F
                                                        </div>
                                                    </div>
                                                    <button
                                                        type="button"
                                                        onClick={() =>
                                                            updateThermostatOverride(t.id, {
                                                                coolF: ov.coolF + 1,
                                                            })
                                                        }
                                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)]"
                                                    >
                                                        <Plus className="h-3 w-3" />
                                                    </button>
                                                </div>
                                            </div>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
