import { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Crosshair, Plus, Sparkles, Trash2, X } from "lucide-react";
import { Badge } from "../ui";
import type { TwinAtmosphereState } from "./twinAtmosphere";
import {
    AMBIENT_COLOR_PRESETS,
    AMBIENT_GROUP_TEMPLATES,
    DEFAULT_AMBIENT_CONFIG,
    describeAmbientSchedule,
    evaluateAmbientLightOn,
    type TwinAmbientColorPreset,
    type TwinAmbientGroup,
    type TwinAmbientLightConfig,
    type TwinAmbientLightingState,
    type TwinAmbientScheduleKind,
} from "./twinAmbient";
import type { TwinEquipmentItem } from "./twinTypes";

export function TwinAmbientConfigControls({
    config,
    onChange,
}: {
    config: TwinAmbientLightConfig;
    onChange: (next: TwinAmbientLightConfig) => void;
}) {
    const override = config.overrideMode ?? "auto";
    return (
        <div className="space-y-2.5">
            {/* Schedule Selector */}
            <div className="space-y-1">
                <label className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Timer Schedule
                </label>
                <select
                    aria-label="Ambient light timer schedule"
                    value={config.schedule}
                    onChange={(e) =>
                        onChange({
                            ...config,
                            schedule: e.target.value as TwinAmbientScheduleKind,
                        })
                    }
                    className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs font-medium text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                >
                    <option value="dusk_to_time">Dusk → Turn-off Time (Outdoor Timer)</option>
                    <option value="dusk_to_dawn">Dusk → Dawn (All Night)</option>
                    <option value="fixed_window">Fixed Hours Window</option>
                    <option value="always_on">Always Lit</option>
                    <option value="off">Off</option>
                </select>
            </div>

            {/* Time Inputs */}
            {(config.schedule === "dusk_to_time" || config.schedule === "fixed_window") && (
                <div
                    className={`grid gap-2 ${config.schedule === "fixed_window" ? "grid-cols-2" : "grid-cols-1"}`}
                >
                    {config.schedule === "fixed_window" && (
                        <label className="block space-y-1">
                            <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Turns On
                            </span>
                            <input
                                type="time"
                                aria-label="Ambient light turn on time"
                                value={config.startTime}
                                onChange={(e) =>
                                    onChange({ ...config, startTime: e.target.value || "17:30" })
                                }
                                className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs text-[var(--text-primary)]"
                            />
                        </label>
                    )}
                    <label className="block space-y-1">
                        <span className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Turns Off
                        </span>
                        <input
                            type="time"
                            aria-label="Ambient light turn off time"
                            value={config.endTime}
                            onChange={(e) => onChange({ ...config, endTime: e.target.value || "22:00" })}
                            className="h-8 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 font-mono text-xs text-[var(--text-primary)]"
                        />
                    </label>
                </div>
            )}

            {/* Color Presets + Custom Picker */}
            <div className="space-y-1">
                <span className="block text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                    Glow Color
                </span>
                <div className="flex flex-wrap items-center gap-1.5">
                    {(["warm_edison", "soft_white", "festive_multi", "amber_fall", "ice_blue"] as const).map(
                        (presetKey) => {
                            const preset = AMBIENT_COLOR_PRESETS[presetKey];
                            const active = config.colorPreset === presetKey;
                            return (
                                <button
                                    key={presetKey}
                                    type="button"
                                    title={preset.label}
                                    onClick={() =>
                                        onChange({
                                            ...config,
                                            colorPreset: presetKey,
                                            colorHex: preset.hex,
                                        })
                                    }
                                    className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border px-2 text-[10.5px] font-medium transition ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    <span
                                        className="h-3 w-3 shrink-0 rounded-full border border-white/25"
                                        style={{ background: preset.swatch }}
                                    />
                                    <span>
                                        {presetKey === "warm_edison"
                                            ? "Edison"
                                            : presetKey === "soft_white"
                                              ? "Warm"
                                              : presetKey === "festive_multi"
                                                ? "Festive"
                                                : presetKey === "amber_fall"
                                                  ? "Fall"
                                                  : "Ice"}
                                    </span>
                                </button>
                            );
                        },
                    )}
                    <label
                        title="Pick custom glow color"
                        className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border px-2 text-[10.5px] font-medium ${
                            config.colorPreset === "custom"
                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]"
                        }`}
                    >
                        <input
                            type="color"
                            aria-label="Custom ambient light color"
                            value={config.colorHex}
                            onChange={(e) =>
                                onChange({
                                    ...config,
                                    colorPreset: "custom" as TwinAmbientColorPreset,
                                    colorHex: e.target.value,
                                })
                            }
                            className="h-3.5 w-3.5 cursor-pointer border-0 bg-transparent p-0"
                        />
                        <span>Custom</span>
                    </label>
                </div>
            </div>

            {/* Brightness Slider */}
            <label className="block space-y-1">
                <div className="flex items-center justify-between text-[10.5px] text-[var(--text-secondary)]">
                    <span className="font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Brightness
                    </span>
                    <span className="font-mono font-semibold">{config.brightnessPct}%</span>
                </div>
                <input
                    type="range"
                    min={15}
                    max={100}
                    step={5}
                    value={config.brightnessPct}
                    onChange={(e) => onChange({ ...config, brightnessPct: Number(e.target.value) })}
                    className="w-full accent-[var(--accent)]"
                />
            </label>

            {/* Auto / Preview On / Off Override */}
            <div className="grid grid-cols-3 gap-1 rounded-lg bg-[var(--bg-canvas)]/75 p-0.5">
                {(
                    [
                        ["auto", "Auto Timer"],
                        ["force_on", "Preview On"],
                        ["force_off", "Force Off"],
                    ] as const
                ).map(([mode, label]) => (
                    <button
                        key={mode}
                        type="button"
                        onClick={() => onChange({ ...config, overrideMode: mode })}
                        className={`h-7 cursor-pointer rounded-md text-[10.5px] font-semibold transition ${
                            override === mode
                                ? mode === "force_on"
                                    ? "bg-amber-400 text-zinc-950"
                                    : "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {label}
                    </button>
                ))}
            </div>
        </div>
    );
}

export function TwinAmbientGroupsTab({
    ambientState,
    equipment,
    atmosphere,
    onUpdateAmbientState,
    onSelectEquipment,
}: {
    ambientState: TwinAmbientLightingState;
    equipment: ReadonlyArray<TwinEquipmentItem>;
    atmosphere: TwinAtmosphereState | null;
    onUpdateAmbientState: (next: TwinAmbientLightingState) => void;
    onSelectEquipment: (assetId: string) => void;
}) {
    const [newGroupName, setNewGroupName] = useState("");
    const [expandedGroupId, setExpandedGroupId] = useState<string | null>(
        () => ambientState.groups[0]?.id ?? null,
    );

    const equipmentById = useMemo(() => new Map(equipment.map((eq) => [eq.asset.id, eq])), [equipment]);
    const sortedEquipment = useMemo(
        () => [...equipment].sort((a, b) => a.asset.name.localeCompare(b.asset.name)),
        [equipment],
    );

    const createGroup = (name: string, config: TwinAmbientLightConfig = DEFAULT_AMBIENT_CONFIG) => {
        const clean = name.trim();
        if (!clean) return;
        const id = `amb_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 6)}`;
        const nextGroup: TwinAmbientGroup = { id, name: clean, config: { ...config } };
        onUpdateAmbientState({
            ...ambientState,
            groups: [...ambientState.groups, nextGroup],
        });
        setExpandedGroupId(id);
        setNewGroupName("");
    };

    const updateGroupConfig = (groupId: string, config: TwinAmbientLightConfig) => {
        onUpdateAmbientState({
            ...ambientState,
            groups: ambientState.groups.map((g) => (g.id === groupId ? { ...g, config } : g)),
        });
    };

    const deleteGroup = (groupId: string) => {
        const nextAssetGroup = { ...ambientState.assetGroupById };
        for (const [assetId, gid] of Object.entries(nextAssetGroup)) {
            if (gid === groupId) delete nextAssetGroup[assetId];
        }
        onUpdateAmbientState({
            ...ambientState,
            groups: ambientState.groups.filter((g) => g.id !== groupId),
            assetGroupById: nextAssetGroup,
        });
    };

    const assignAssetToGroup = (assetId: string, groupId: string) => {
        const nextStandalone = { ...ambientState.assetConfigById };
        delete nextStandalone[assetId];
        onUpdateAmbientState({
            ...ambientState,
            assetGroupById: { ...ambientState.assetGroupById, [assetId]: groupId },
            assetConfigById: nextStandalone,
        });
    };

    const removeAssetFromGroup = (assetId: string) => {
        const nextAssetGroup = { ...ambientState.assetGroupById };
        delete nextAssetGroup[assetId];
        onUpdateAmbientState({
            ...ambientState,
            assetGroupById: nextAssetGroup,
        });
    };

    const standaloneAssetIds = Object.keys(ambientState.assetConfigById).filter(
        (id) => !ambientState.assetGroupById[id] && equipmentById.has(id),
    );

    return (
        <div className="space-y-3">
            {/* Quick Create Group */}
            <div className="space-y-2 rounded-xl border border-[var(--status-warn)]/25 bg-[var(--status-warn-bg)] p-2.5">
                <div className="flex items-center gap-1.5 text-[11px] font-semibold text-[var(--status-warn)]">
                    <Sparkles className="h-3.5 w-3.5" />
                    <span>Ambient &amp; Timer Light Groups</span>
                </div>
                <p className="text-[10.5px] leading-snug text-[var(--text-muted)]">
                    Light up non-smart timers (string lights, Christmas lights, landscape) on dusk or custom
                    schedules.
                </p>
                <form
                    onSubmit={(e) => {
                        e.preventDefault();
                        createGroup(newGroupName);
                    }}
                    className="flex gap-1.5"
                >
                    <input
                        type="text"
                        value={newGroupName}
                        onChange={(e) => setNewGroupName(e.target.value)}
                        placeholder="New group name…"
                        className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                    />
                    <button
                        type="submit"
                        disabled={!newGroupName.trim()}
                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-lg bg-[var(--accent)] px-2.5 text-xs font-semibold text-[var(--accent-fg)] transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-45"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        Add
                    </button>
                </form>

                {/* Starter Templates */}
                <div className="flex flex-wrap gap-1 pt-0.5">
                    {AMBIENT_GROUP_TEMPLATES.map((tpl) => (
                        <button
                            key={tpl.label}
                            type="button"
                            onClick={() => createGroup(tpl.name, tpl.config)}
                            className="cursor-pointer rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2 py-0.5 text-[10px] font-medium text-[var(--text-secondary)] transition hover:border-amber-400/60 hover:text-[var(--text-primary)]"
                        >
                            + {tpl.label}
                        </button>
                    ))}
                </div>
            </div>

            {/* Existing Ambient Groups */}
            {ambientState.groups.length === 0 ? (
                <div className="rounded-xl border border-dashed border-[var(--border-subtle)] px-3 py-5 text-center text-[11px] text-[var(--text-muted)]">
                    No ambient groups yet. Tap a template above or click any 3D asset to add a timer.
                </div>
            ) : (
                <div className="space-y-2">
                    {ambientState.groups.map((grp) => {
                        const expanded = expandedGroupId === grp.id;
                        const isLit = evaluateAmbientLightOn(grp.config, atmosphere);
                        const memberIds = Object.entries(ambientState.assetGroupById)
                            .filter(([, gid]) => gid === grp.id)
                            .map(([aid]) => aid)
                            .filter((aid) => equipmentById.has(aid));
                        const presetMeta = AMBIENT_COLOR_PRESETS[grp.config.colorPreset];
                        const swatch =
                            grp.config.colorPreset === "custom" ? grp.config.colorHex : presetMeta.swatch;

                        return (
                            <div
                                key={grp.id}
                                className="overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40"
                            >
                                <div className="flex items-center justify-between gap-2 px-2.5 py-2">
                                    <button
                                        type="button"
                                        onClick={() => setExpandedGroupId(expanded ? null : grp.id)}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left"
                                    >
                                        {expanded ? (
                                            <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                        ) : (
                                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                        )}
                                        <span
                                            className="h-3 w-3 shrink-0 rounded-full border border-white/25"
                                            style={{ background: swatch }}
                                        />
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {grp.name}
                                            </div>
                                            <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                {describeAmbientSchedule(grp.config)} · {memberIds.length} 3D
                                            </div>
                                        </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1">
                                        <Badge tone={isLit ? "ok" : "neutral"}>{isLit ? "Lit" : "Off"}</Badge>
                                        <button
                                            type="button"
                                            onClick={() => deleteGroup(grp.id)}
                                            aria-label={`Delete ${grp.name}`}
                                            className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3 w-3" />
                                        </button>
                                    </div>
                                </div>

                                {expanded && (
                                    <div className="space-y-3 border-t border-[var(--border-subtle)]/70 p-2.5">
                                        <TwinAmbientConfigControls
                                            config={grp.config}
                                            onChange={(cfg) => updateGroupConfig(grp.id, cfg)}
                                        />

                                        {/* Assigned 3D Assets */}
                                        <div className="space-y-1.5 border-t border-[var(--border-subtle)]/60 pt-2">
                                            <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                3D Assets in Group ({memberIds.length})
                                            </div>
                                            {memberIds.length > 0 && (
                                                <div className="space-y-1">
                                                    {memberIds.map((aid) => {
                                                        const eq = equipmentById.get(aid);
                                                        if (!eq) return null;
                                                        return (
                                                            <div
                                                                key={aid}
                                                                className="flex items-center justify-between gap-1.5 rounded-lg bg-[var(--bg-canvas)]/70 px-2 py-1 text-[11px]"
                                                            >
                                                                <button
                                                                    type="button"
                                                                    onClick={() => onSelectEquipment(aid)}
                                                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 truncate text-left font-medium text-[var(--text-primary)] hover:text-[var(--accent)]"
                                                                >
                                                                    <Crosshair className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                                                                    <span className="truncate">
                                                                        {eq.asset.name}
                                                                    </span>
                                                                </button>
                                                                <button
                                                                    type="button"
                                                                    onClick={() => removeAssetFromGroup(aid)}
                                                                    aria-label={`Remove ${eq.asset.name} from group`}
                                                                    className="flex h-5 w-5 shrink-0 cursor-pointer items-center justify-center rounded text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                                                >
                                                                    <X className="h-3 w-3" />
                                                                </button>
                                                            </div>
                                                        );
                                                    })}
                                                </div>
                                            )}
                                            <select
                                                aria-label={`Add 3D asset to ${grp.name}`}
                                                value=""
                                                onChange={(e) => {
                                                    if (e.target.value)
                                                        assignAssetToGroup(e.target.value, grp.id);
                                                }}
                                                className="h-8 w-full cursor-pointer rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 text-xs text-[var(--text-secondary)] focus:border-[var(--accent)] focus:outline-none"
                                            >
                                                <option value="">+ Add 3D model to this group…</option>
                                                {sortedEquipment
                                                    .filter((eq) => !memberIds.includes(eq.asset.id))
                                                    .map((eq) => (
                                                        <option key={eq.asset.id} value={eq.asset.id}>
                                                            {eq.asset.name}
                                                            {eq.room_name ? ` (${eq.room_name})` : ""}
                                                        </option>
                                                    ))}
                                            </select>
                                        </div>
                                    </div>
                                )}
                            </div>
                        );
                    })}
                </div>
            )}

            {/* Standalone Timed 3D Assets */}
            {standaloneAssetIds.length > 0 && (
                <div className="space-y-1.5">
                    <div className="px-1 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                        Standalone Timed Assets ({standaloneAssetIds.length})
                    </div>
                    {standaloneAssetIds.map((aid) => {
                        const eq = equipmentById.get(aid);
                        const cfg = ambientState.assetConfigById[aid];
                        if (!eq || !cfg) return null;
                        const isLit = evaluateAmbientLightOn(cfg, atmosphere);
                        return (
                            <button
                                key={aid}
                                type="button"
                                onClick={() => onSelectEquipment(aid)}
                                className="flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl border border-transparent bg-[var(--bg-subtle)]/40 px-2.5 py-2 text-left transition hover:border-[var(--border-subtle)] hover:bg-[var(--bg-hover)]/70"
                            >
                                <div className="min-w-0 flex-1">
                                    <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                        {eq.asset.name}
                                    </div>
                                    <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                        {describeAmbientSchedule(cfg)}
                                    </div>
                                </div>
                                <Badge tone={isLit ? "ok" : "neutral"}>{isLit ? "Lit" : "Off"}</Badge>
                            </button>
                        );
                    })}
                </div>
            )}
        </div>
    );
}
