import { useCallback, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    ArrowRight,
    ChevronRight,
    Flame,
    Lightbulb,
    Minus,
    Moon,
    MoonStar,
    Network,
    Plane,
    Play,
    Plus,
    Power,
    Sparkles,
    Square,
    Sun,
    Thermometer,
    Video,
    Volume2,
    VolumeX,
    X,
} from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { pickPrimaryThermostat, updateMobilePrefs, useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { applyOptimisticLightCommand, getLightBadgeContrastInk, resolveLightRgb } from "./LightControls";
import { LightControlDrawer } from "./LightControlDrawer";
import { HapticTapButton, IosSwitch } from "./ui";

export type QuickSheetKind = "lights" | "climate" | "hatch" | "cameras" | "scenes" | null;

function asBool(v: unknown): boolean {
    return v === true;
}

function asNum(v: unknown): number | null {
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
        const n = Number(v);
        if (Number.isFinite(n)) return n;
    }
    return null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function stateOf(r: Resource | null | undefined): Record<string, unknown> {
    if (!r || typeof r.state !== "object" || r.state === null) return {};
    return r.state as Record<string, unknown>;
}

function isHatchDevice(r: Resource): boolean {
    const provider = String(r.metadata?.provider ?? "").toLowerCase();
    const manufacturer = (r.manufacturer ?? "").toLowerCase();
    const name = r.name.toLowerCase();
    const st = stateOf(r);
    return (
        provider.includes("hatch") ||
        manufacturer.includes("hatch") ||
        name.includes("hatch") ||
        asStr(st.appliance_type) === "sound_machine"
    );
}

/**
 * Thumb-First Mobile Control Center Strip (Home page, mobile only):
 * Live status pills at the top of Home that pop compact half-sheets right under your thumb
 * for 3-second actions (kill lights, nudge thermostat ±1°, control Hatch, peek cameras, run scenes).
 */
export type WholeHomeSceneMode = "morning" | "cozy" | "goodnight" | "away";

export function MobileQuickControlStrip({
    onRunWholeHomeScene,
    sceneBusy = null,
    controlledSheet,
    onControlledSheetChange,
    hideTriggerBar = false,
}: {
    onRunWholeHomeScene?: (mode: WholeHomeSceneMode) => void;
    sceneBusy?: string | null;
    controlledSheet?: QuickSheetKind;
    onControlledSheetChange?: (next: QuickSheetKind) => void;
    hideTriggerBar?: boolean;
} = {}) {
    const navigate = useNavigate();
    const qc = useQueryClient();
    const mobilePrefs = useMobilePrefs();
    const [internalSheet, setInternalSheet] = useState<QuickSheetKind>(null);
    const [adjustingLightId, setAdjustingLightId] = useState<string | null>(null);
    const sheet = controlledSheet !== undefined ? controlledSheet : internalSheet;
    const setSheet = useCallback(
        (next: QuickSheetKind) => {
            if (onControlledSheetChange) {
                onControlledSheetChange(next);
            } else {
                setInternalSheet(next);
            }
        },
        [onControlledSheetChange],
    );

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: api.listUnifiedScenes,
        staleTime: 30_000,
    });

    const closeSheet = useCallback(() => setSheet(null), [setSheet]);
    const swipe = useSwipeToDismiss({
        onDismiss: closeSheet,
        enabled: sheet !== null,
        enableDetents: true,
        initialDetent: "medium",
        mediumPeekRatio: 0.14,
        mobileOnly: false,
    });

    const cmdMut = useMutation({
        mutationFn: ({
            resourceId,
            command,
            input,
        }: {
            resourceId: string;
            command: string;
            input: Record<string, unknown>;
        }) =>
            api.executeCommand({
                resource_id: resourceId,
                command_name: command,
                input,
            }),
        onMutate: (vars) => {
            void qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                applyOptimisticLightCommand(old, {
                    command_name: vars.command,
                    resource_id: vars.resourceId,
                    input: vars.input,
                }),
            );
            return { previous };
        },
        onError: (err, _vars, ctx) => {
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
            toast.err(err instanceof Error ? err.message : "Command failed");
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    // Strictly include actual lighting resources (never generic `switch` resources like water shutoff valves!)
    const lights = useMemo(
        () => resources.filter((r) => String(r.kind) === "light" || String(r.kind) === "floodlight"),
        [resources],
    );
    const lightsOn = useMemo(
        () =>
            lights.filter(
                (l) => l.health !== "unreachable" && stateOf(l).reachable !== false && asBool(stateOf(l).on),
            ),
        [lights],
    );
    const thermostats = useMemo(
        () => resources.filter((r) => r.kind === "thermostat").sort((a, b) => a.name.localeCompare(b.name)),
        [resources],
    );
    const cameras = useMemo(
        () => resources.filter((r) => r.kind === "camera" || r.kind === "doorbell"),
        [resources],
    );
    const hatches = useMemo(() => resources.filter(isHatchDevice), [resources]);
    const totalClients = useMemo(
        () =>
            resources
                .filter((r) => r.kind === "network_device")
                .reduce(
                    (sum, d) =>
                        sum + (asNum(stateOf(d).connected_clients) ?? asNum(stateOf(d).client_count) ?? 0),
                    0,
                ),
        [resources],
    );

    const primaryThermostat = useMemo(
        () => pickPrimaryThermostat(thermostats, mobilePrefs.primaryThermostatId),
        [thermostats, mobilePrefs.primaryThermostatId],
    );
    const setPrimaryThermostat = (thermostat: Resource) => {
        hapticTap("light");
        const updated = updateMobilePrefs({ primaryThermostatId: thermostat.id });
        void api
            .putPreference("mobile_experience", updated as unknown as Record<string, unknown>)
            .catch(() => {});
        toast.ok(`${thermostat.name} pinned to Home`);
    };
    const primaryThermostatState = stateOf(primaryThermostat);
    const currentTemp = primaryThermostat
        ? (asNum(primaryThermostatState.current_temp_f) ??
          asNum(primaryThermostatState.temperature_f) ??
          asNum(primaryThermostatState.current_temperature_f) ??
          asNum(primaryThermostatState.temperature))
        : null;
    const targetTemp = primaryThermostat
        ? (asNum(primaryThermostatState.target_temp_f) ??
          asNum(primaryThermostatState.target_temperature_f) ??
          asNum(primaryThermostatState.heat_setpoint_f) ??
          asNum(primaryThermostatState.cool_setpoint_f) ??
          currentTemp)
        : null;

    const primaryHatch = hatches[0] ?? null;
    const primaryHatchState = stateOf(primaryHatch);
    const hatchOn = primaryHatch ? asBool(primaryHatchState.on) : false;
    const hatchPlaying = primaryHatch ? asBool(primaryHatchState.is_playing) : false;
    const hatchSound = primaryHatch ? (asStr(primaryHatchState.sound_name) ?? "Off") : "Off";
    const hatchVol = primaryHatch ? Math.round(asNum(primaryHatchState.volume) ?? 0) : 0;

    if (lights.length === 0 && thermostats.length === 0 && cameras.length === 0 && hatches.length === 0) {
        return null;
    }

    const openSheet = (next: QuickSheetKind) => {
        hapticTap("light");
        setSheet(next);
    };

    const runAllLightsOff = async () => {
        hapticTap("medium");
        try {
            const res = await api.shortcutAction({ action: "all_lights_off" });
            hapticTap("success");
            toast.ok(res.summary);
            void qc.invalidateQueries({ queryKey: ["resources"] });
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to turn off lights");
        }
    };

    const runScene = async (sceneId: string) => {
        hapticTap("medium");
        try {
            const res = await api.shortcutAction({ action: "run_scene", scene_id: sceneId });
            hapticTap("success");
            toast.ok(res.summary);
            void qc.invalidateQueries({ queryKey: ["resources"] });
            closeSheet();
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to activate scene");
        }
    };

    return (
        <>
            {!hideTriggerBar && (
                <div data-ptr-ignore="true" className="space-y-2.5 md:hidden">
                    {/* 2-Column Tactile Home Control Tiles (Apple Home-inspired glanceable grid) */}
                    <div className="grid grid-cols-2 gap-2">
                        {lights.length > 0 &&
                            (() => {
                                const sampleLit = lightsOn[0] ?? null;
                                const sampleRgb = sampleLit ? resolveLightRgb(sampleLit, lights) : null;
                                const sampleInk = sampleRgb ? getLightBadgeContrastInk(sampleRgb) : null;
                                return (
                                    <button
                                        type="button"
                                        onClick={() => openSheet("lights")}
                                        className="sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98]"
                                        style={
                                            sampleRgb
                                                ? {
                                                      borderColor: `rgba(${sampleRgb[0]},${sampleRgb[1]},${sampleRgb[2]},0.48)`,
                                                  }
                                                : undefined
                                        }
                                    >
                                        <span
                                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                                !sampleRgb
                                                    ? "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                    : ""
                                            }`}
                                            style={
                                                sampleRgb && sampleInk
                                                    ? {
                                                          backgroundColor: `rgb(${sampleRgb[0]},${sampleRgb[1]},${sampleRgb[2]})`,
                                                          color: sampleInk,
                                                      }
                                                    : undefined
                                            }
                                        >
                                            <Lightbulb className="h-4.5 w-4.5" />
                                        </span>
                                        <span className="min-w-0 flex-1">
                                            <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                Lights
                                            </span>
                                            <span
                                                className={`block truncate font-mono text-[11.5px] tabular-nums ${
                                                    lightsOn.length > 0
                                                        ? "font-semibold text-[var(--text-secondary)]"
                                                        : "text-[var(--text-muted)]"
                                                }`}
                                            >
                                                {lightsOn.length > 0 ? `${lightsOn.length} On` : "All Off"}
                                            </span>
                                        </span>
                                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                                    </button>
                                );
                            })()}

                        {primaryThermostat && (
                            <button
                                type="button"
                                onClick={() => openSheet("climate")}
                                className="sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98]"
                            >
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Thermometer className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        Climate
                                    </span>
                                    <span className="block truncate font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                                        {currentTemp !== null ? `${Math.round(currentTemp)}°` : "Live"}
                                        {targetTemp !== null ? ` → ${Math.round(targetTemp)}°` : ""}
                                    </span>
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>
                        )}

                        {cameras.length > 0 && (
                            <button
                                type="button"
                                onClick={() => openSheet("cameras")}
                                className="sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98]"
                            >
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--status-ok-bg)] text-[var(--status-ok)]">
                                    <Video className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        Cameras
                                    </span>
                                    <span className="block truncate font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                                        {cameras.length} Live
                                    </span>
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>
                        )}

                        {primaryHatch ? (
                            <button
                                type="button"
                                onClick={() => openSheet("hatch")}
                                className={`sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98] ${
                                    hatchOn ? "border-[var(--accent)]/45" : ""
                                }`}
                            >
                                <span
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                        hatchOn
                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                    }`}
                                >
                                    <Moon className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        Hatch
                                    </span>
                                    <span className="block truncate font-mono text-[11.5px] text-[var(--text-secondary)]">
                                        {hatchPlaying
                                            ? `${hatchSound} · ${hatchVol}%`
                                            : hatchOn
                                              ? "On"
                                              : "Off"}
                                    </span>
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>
                        ) : scenes.length > 0 ? (
                            <button
                                type="button"
                                onClick={() => openSheet("scenes")}
                                className="sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98]"
                            >
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                    <Sparkles className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        Scenes
                                    </span>
                                    <span className="block truncate font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                                        {scenes.length} ready
                                    </span>
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>
                        ) : totalClients > 0 ? (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    void navigate({ to: "/network" });
                                }}
                                className="sentinel-surface-card flex min-h-[64px] cursor-pointer items-center gap-2.5 rounded-2xl px-3 py-2.5 text-left transition active:scale-[0.98]"
                            >
                                <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--status-info-bg)] text-[var(--status-info)]">
                                    <Network className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0 flex-1">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        Network
                                    </span>
                                    <span className="block truncate font-mono text-[11.5px] tabular-nums text-[var(--text-secondary)]">
                                        {totalClients} online
                                    </span>
                                </span>
                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>
                        ) : null}
                    </div>

                    {/* Single-Row Horizontal Modes & Scenes Rail (never wraps into multi-row clutter) */}
                    {((onRunWholeHomeScene && (thermostats.length > 0 || lights.length > 0)) ||
                        (primaryHatch && scenes.length > 0)) && (
                        <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                            {onRunWholeHomeScene &&
                                (thermostats.length > 0 || lights.length > 0) &&
                                (
                                    [
                                        { id: "morning", label: "Morning", Icon: Sun },
                                        { id: "cozy", label: "Cozy", Icon: Flame },
                                        { id: "goodnight", label: "Goodnight", Icon: MoonStar },
                                        { id: "away", label: "Away", Icon: Plane },
                                    ] as const
                                ).map(({ id, label, Icon }) => (
                                    <button
                                        key={id}
                                        type="button"
                                        disabled={sceneBusy !== null}
                                        onClick={() => {
                                            hapticTap("medium");
                                            onRunWholeHomeScene(id);
                                        }}
                                        className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold whitespace-nowrap transition active:scale-95 disabled:opacity-50 ${
                                            sceneBusy === id
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        <Icon
                                            className={`h-3.5 w-3.5 ${
                                                sceneBusy === id
                                                    ? "text-[var(--accent-fg)]"
                                                    : "text-[var(--accent)]"
                                            }`}
                                        />
                                        {label}
                                    </button>
                                ))}

                            {primaryHatch && scenes.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => openSheet("scenes")}
                                    className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-semibold whitespace-nowrap text-[var(--text-secondary)] transition active:scale-95"
                                >
                                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Scenes
                                </button>
                            )}
                        </div>
                    )}
                </div>
            )}

            {/* Compact Half-Sheet under your thumb */}
            {sheet && (
                <div
                    className="fixed inset-0 z-[76] md:hidden"
                    role="dialog"
                    aria-modal="true"
                    aria-label="Quick Control"
                >
                    <div
                        ref={swipe.overlayRef}
                        className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                        onClick={swipe.dismissAnimated}
                        aria-hidden="true"
                    />
                    <div
                        ref={swipe.sheetRef}
                        className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 flex max-h-[86dvh] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
                    >
                        <div
                            ref={swipe.handleRef}
                            style={{ touchAction: "none" }}
                            className="shrink-0 cursor-grab select-none"
                        >
                            <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
                                <span className="h-1.5 w-10 rounded-full bg-[var(--border-strong)]" />
                            </div>
                            <div className="flex items-center justify-between border-b border-[var(--border-subtle)]/70 px-5 py-2.5">
                                <div className="text-[16px] font-semibold text-[var(--text-primary)]">
                                    {sheet === "lights"
                                        ? "Quick Lights"
                                        : sheet === "climate"
                                          ? "Quick Climate"
                                          : sheet === "hatch"
                                            ? (primaryHatch?.name ?? "Hatch Sleep Machine")
                                            : sheet === "cameras"
                                              ? "Camera Peek"
                                              : "Quick Scenes"}
                                </div>
                                <button
                                    type="button"
                                    onClick={swipe.dismissAnimated}
                                    aria-label="Close quick control"
                                    className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                >
                                    <X className="h-4.5 w-4.5" />
                                </button>
                            </div>
                        </div>

                        <div
                            ref={swipe.bodyRef}
                            className="min-h-0 flex-1 space-y-3 overflow-y-auto overscroll-contain px-5 pt-4 pb-16"
                        >
                            {sheet === "lights" && (
                                <>
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-[12.5px] text-[var(--text-muted)]">
                                            {lightsOn.length} of {lights.length} active
                                        </span>
                                        <div className="flex items-center gap-2">
                                            {lightsOn.length > 0 && (
                                                <button
                                                    type="button"
                                                    onClick={() => void runAllLightsOff()}
                                                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-3 text-[12px] font-semibold text-[var(--status-err)] active:scale-95"
                                                >
                                                    <Power className="h-3.5 w-3.5" />
                                                    All Indoor Off
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    closeSheet();
                                                    void navigate({ to: "/lights" });
                                                }}
                                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full bg-[var(--bg-subtle)] px-3 text-[12px] font-semibold text-[var(--accent)]"
                                            >
                                                Full Page <ArrowRight className="h-3 w-3" />
                                            </button>
                                        </div>
                                    </div>
                                    <div className="space-y-2">
                                        {[...lights]
                                            .sort((a, b) => a.name.localeCompare(b.name))
                                            .slice(0, 12)
                                            .map((light) => {
                                                const st = stateOf(light);
                                                const isOn = asBool(st.on);
                                                const bri = asNum(st.brightness);
                                                const rgb = resolveLightRgb(light, lights);
                                                const [r, g, b] = rgb;
                                                const ink = getLightBadgeContrastInk(rgb);
                                                return (
                                                    <div
                                                        key={light.id}
                                                        className="flex items-center justify-between gap-3 rounded-2xl border px-3 py-2.5 transition"
                                                        style={
                                                            isOn
                                                                ? {
                                                                      borderColor: `rgba(${r},${g},${b},0.46)`,
                                                                      background: `linear-gradient(95deg, rgba(${r},${g},${b},0.14), transparent 70%), var(--bg-canvas)`,
                                                                  }
                                                                : {
                                                                      borderColor: "var(--border-subtle)",
                                                                      backgroundColor: "var(--bg-canvas)",
                                                                  }
                                                        }
                                                    >
                                                        <button
                                                            type="button"
                                                            onClick={() => {
                                                                hapticTap("light");
                                                                setAdjustingLightId(light.id);
                                                            }}
                                                            className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                                        >
                                                            <span
                                                                className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border transition-colors"
                                                                style={
                                                                    isOn
                                                                        ? {
                                                                              borderColor: `rgba(${r},${g},${b},0.75)`,
                                                                              backgroundColor: `rgb(${r},${g},${b})`,
                                                                              color: ink,
                                                                              boxShadow: `0 0 12px rgba(${r},${g},${b},0.32)`,
                                                                          }
                                                                        : {
                                                                              borderColor:
                                                                                  "var(--border-subtle)",
                                                                              backgroundColor:
                                                                                  "var(--bg-subtle)",
                                                                              color: "var(--text-muted)",
                                                                          }
                                                                }
                                                            >
                                                                <Lightbulb className="h-4 w-4" />
                                                            </span>
                                                            <span className="min-w-0 flex-1">
                                                                <span className="flex items-center gap-1">
                                                                    <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                                        {light.name}
                                                                    </span>
                                                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                                                                </span>
                                                                <span className="block text-[11px] text-[var(--text-muted)]">
                                                                    {isOn
                                                                        ? bri !== null
                                                                            ? `On · ${Math.round(bri)}%`
                                                                            : "On"
                                                                        : "Off"}
                                                                </span>
                                                            </span>
                                                        </button>
                                                        <IosSwitch
                                                            size="sm"
                                                            checked={isOn}
                                                            ariaLabel={`Toggle ${light.name}`}
                                                            onChange={(next) => {
                                                                cmdMut.mutate({
                                                                    resourceId: light.id,
                                                                    command: "switch.set_state",
                                                                    input: { on: next },
                                                                });
                                                            }}
                                                        />
                                                    </div>
                                                );
                                            })}
                                    </div>
                                </>
                            )}

                            {sheet === "climate" && (
                                <div className="space-y-3">
                                    {thermostats.map((th) => {
                                        const st = stateOf(th);
                                        const cur =
                                            asNum(st.current_temp_f) ??
                                            asNum(st.temperature_f) ??
                                            asNum(st.current_temperature_f) ??
                                            asNum(st.temperature);
                                        const tgt =
                                            asNum(st.target_temp_f) ??
                                            asNum(st.target_temperature_f) ??
                                            asNum(st.heat_setpoint_f) ??
                                            asNum(st.cool_setpoint_f) ??
                                            cur ??
                                            70;
                                        const mode = asStr(st.hvac_mode) ?? asStr(st.mode) ?? "auto";
                                        const roundedTgt = Math.round(tgt);
                                        const isHomePinned = primaryThermostat?.id === th.id;
                                        return (
                                            <div
                                                key={th.id}
                                                className={`space-y-3 rounded-2xl border bg-[var(--bg-canvas)]/75 p-4 ${
                                                    isHomePinned && thermostats.length > 1
                                                        ? "border-[var(--accent)]/45"
                                                        : "border-[var(--border-subtle)]"
                                                }`}
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-2">
                                                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                                {th.name}
                                                            </span>
                                                            {thermostats.length > 1 && (
                                                                <button
                                                                    type="button"
                                                                    onClick={() => setPrimaryThermostat(th)}
                                                                    className={`inline-flex h-6 shrink-0 cursor-pointer items-center rounded-full border px-2 text-[10.5px] font-semibold transition active:scale-95 ${
                                                                        isHomePinned
                                                                            ? "border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                                    }`}
                                                                >
                                                                    {isHomePinned ? "On Home" : "Pin to Home"}
                                                                </button>
                                                            )}
                                                        </div>
                                                        <div className="text-[11.5px] text-[var(--text-muted)]">
                                                            Current{" "}
                                                            {cur !== null ? `${Math.round(cur)}°F` : "—"} ·
                                                            Mode {mode}
                                                        </div>
                                                    </div>
                                                    <div className="shrink-0 font-mono text-[26px] font-bold tabular-nums text-[var(--accent)]">
                                                        {roundedTgt}°
                                                    </div>
                                                </div>
                                                <div className="grid grid-cols-2 gap-2">
                                                    <HapticTapButton
                                                        disabled={cmdMut.isPending}
                                                        hapticStyle="medium"
                                                        onClick={() => {
                                                            cmdMut.mutate({
                                                                resourceId: th.id,
                                                                command: "climate.set_target_temperature",
                                                                input: {
                                                                    target_temp_f: Math.max(
                                                                        55,
                                                                        roundedTgt - 1,
                                                                    ),
                                                                },
                                                            });
                                                        }}
                                                        className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[14px] font-semibold text-[var(--text-primary)] active:scale-95"
                                                    >
                                                        <Minus className="h-4.5 w-4.5 text-[var(--status-info)]" />
                                                        Cooler (-1°)
                                                    </HapticTapButton>
                                                    <HapticTapButton
                                                        disabled={cmdMut.isPending}
                                                        hapticStyle="medium"
                                                        onClick={() => {
                                                            cmdMut.mutate({
                                                                resourceId: th.id,
                                                                command: "climate.set_target_temperature",
                                                                input: {
                                                                    target_temp_f: Math.min(
                                                                        82,
                                                                        roundedTgt + 1,
                                                                    ),
                                                                },
                                                            });
                                                        }}
                                                        className="flex h-12 cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[14px] font-semibold text-[var(--text-primary)] active:scale-95"
                                                    >
                                                        <Plus className="h-4.5 w-4.5 text-[var(--status-warn)]" />
                                                        Warmer (+1°)
                                                    </HapticTapButton>
                                                </div>
                                            </div>
                                        );
                                    })}
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            void navigate({ to: "/climate" });
                                        }}
                                        className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--accent)]"
                                    >
                                        Open Full Climate &amp; Room Sensors{" "}
                                        <ArrowRight className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}

                            {sheet === "hatch" && primaryHatch && (
                                <div className="space-y-3">
                                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-4 py-3">
                                        <div>
                                            <div className="text-[14px] font-semibold text-[var(--text-primary)]">
                                                {hatchPlaying
                                                    ? hatchSound
                                                    : hatchOn
                                                      ? "Nightlight On"
                                                      : "Standby"}
                                            </div>
                                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                                Volume {hatchVol}%
                                            </div>
                                        </div>
                                        <div className="flex items-center gap-1.5">
                                            {hatchPlaying && (
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        cmdMut.mutate({
                                                            resourceId: primaryHatch.id,
                                                            command: "appliance.control",
                                                            input: { action: "stop_sound" },
                                                        });
                                                    }}
                                                    className="inline-flex h-9 cursor-pointer items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[12px] font-semibold text-[var(--text-secondary)] active:scale-95"
                                                >
                                                    <VolumeX className="h-3.5 w-3.5" />
                                                    Mute
                                                </button>
                                            )}
                                            <button
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("medium");
                                                    cmdMut.mutate({
                                                        resourceId: primaryHatch.id,
                                                        command: "appliance.control",
                                                        input: { action: hatchOn ? "off" : "on" },
                                                    });
                                                }}
                                                className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-xl px-3 text-[12px] font-semibold active:scale-95 ${
                                                    hatchOn
                                                        ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                                        : "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                }`}
                                            >
                                                {hatchOn ? (
                                                    <>
                                                        <Square className="h-3 w-3 fill-current" />
                                                        Stop
                                                    </>
                                                ) : (
                                                    <>
                                                        <Play className="h-3 w-3 fill-current" />
                                                        Start
                                                    </>
                                                )}
                                            </button>
                                        </div>
                                    </div>

                                    <div className="grid grid-cols-2 gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                cmdMut.mutate({
                                                    resourceId: primaryHatch.id,
                                                    command: "appliance.control",
                                                    input: {
                                                        action: "set_volume",
                                                        volume: Math.max(0, hatchVol - 5),
                                                    },
                                                });
                                            }}
                                            className="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[13px] font-semibold text-[var(--text-primary)] active:scale-95"
                                        >
                                            <Volume2 className="h-4 w-4 text-[var(--text-muted)]" />
                                            Vol -5%
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                cmdMut.mutate({
                                                    resourceId: primaryHatch.id,
                                                    command: "appliance.control",
                                                    input: {
                                                        action: "set_volume",
                                                        volume: Math.min(100, hatchVol + 5),
                                                    },
                                                });
                                            }}
                                            className="flex h-11 cursor-pointer items-center justify-center gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[13px] font-semibold text-[var(--text-primary)] active:scale-95"
                                        >
                                            <Volume2 className="h-4 w-4 text-[var(--accent)]" />
                                            Vol +5%
                                        </button>
                                    </div>

                                    {Array.isArray(primaryHatchState.favorites) &&
                                        primaryHatchState.favorites.length > 0 && (
                                            <div className="space-y-1.5">
                                                <div className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Routines &amp; Favorites
                                                </div>
                                                <div className="grid grid-cols-2 gap-1.5">
                                                    {(
                                                        primaryHatchState.favorites as Array<{
                                                            id?: number;
                                                            name?: string;
                                                        }>
                                                    )
                                                        .slice(0, 6)
                                                        .map((fav, i) => (
                                                            <button
                                                                key={fav.id ?? i}
                                                                type="button"
                                                                onClick={() => {
                                                                    hapticTap("medium");
                                                                    cmdMut.mutate({
                                                                        resourceId: primaryHatch.id,
                                                                        command: "appliance.control",
                                                                        input: {
                                                                            action: "play_favorite",
                                                                            favorite_id: fav.id,
                                                                        },
                                                                    });
                                                                }}
                                                                className="flex min-h-[42px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 text-left text-[12px] font-semibold text-[var(--text-primary)] active:scale-95"
                                                            >
                                                                <Play className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                                                <span className="truncate">
                                                                    {fav.name || `Routine ${i + 1}`}
                                                                </span>
                                                            </button>
                                                        ))}
                                                </div>
                                            </div>
                                        )}

                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            void navigate({ to: "/appliances" });
                                        }}
                                        className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--accent)]"
                                    >
                                        Full Hatch Controls &amp; Schedules{" "}
                                        <ArrowRight className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}

                            {sheet === "cameras" && (
                                <div className="space-y-3">
                                    <div className="grid grid-cols-2 gap-2">
                                        {cameras.slice(0, 6).map((cam) => (
                                            <button
                                                key={cam.id}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    closeSheet();
                                                    void navigate({
                                                        to: "/security",
                                                        search: { camera: cam.id, mode: "live" },
                                                    });
                                                }}
                                                className="group overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-left active:scale-[0.98]"
                                            >
                                                <div className="relative aspect-video w-full bg-black/50">
                                                    <img
                                                        src={`/api/v1/resources/${encodeURIComponent(cam.id)}/snapshot`}
                                                        alt={cam.name}
                                                        loading="lazy"
                                                        className="h-full w-full object-cover"
                                                    />
                                                    <span className="sentinel-canvas-hud absolute top-1.5 right-1.5 inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--status-ok)]">
                                                        <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                                                        LIVE
                                                    </span>
                                                </div>
                                                <div className="truncate px-2.5 py-2 text-[12px] font-semibold text-[var(--text-primary)]">
                                                    {cam.name}
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            closeSheet();
                                            void navigate({ to: "/security" });
                                        }}
                                        className="flex h-11 w-full cursor-pointer items-center justify-center gap-2 rounded-2xl bg-[var(--bg-subtle)] text-[13px] font-semibold text-[var(--accent)]"
                                    >
                                        Open Security Cameras <ArrowRight className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            )}

                            {sheet === "scenes" && (
                                <div className="grid grid-cols-2 gap-2">
                                    {scenes.map((sc) => (
                                        <button
                                            key={sc.id}
                                            type="button"
                                            onClick={() => void runScene(sc.id)}
                                            className="flex min-h-[58px] cursor-pointer flex-col justify-center rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3.5 py-2.5 text-left transition active:scale-95 hover:border-[var(--accent)]/50"
                                        >
                                            <span className="flex items-center gap-1.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                                                <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                <span className="truncate">{sc.name}</span>
                                            </span>
                                            <span className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                {sc.actions.length} actions
                                            </span>
                                        </button>
                                    ))}
                                </div>
                            )}
                        </div>
                    </div>
                </div>
            )}
            <LightControlDrawer
                resourceId={adjustingLightId}
                resources={resources}
                onClose={() => setAdjustingLightId(null)}
            />
        </>
    );
}
