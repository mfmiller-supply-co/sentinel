import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    ChevronDown,
    ChevronRight,
    Flame,
    Minus,
    MoonStar,
    Plane,
    Plus,
    Power,
    SlidersHorizontal,
    Sparkles,
    Sun,
    Video,
} from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import {
    buildRoomPresetCommands,
    presetOrbBackground,
    useCustomLightPresets,
    type CustomLightPreset,
} from "../lib/lightPresets";
import { pickPrimaryThermostat, updateMobilePrefs, useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { CompactRoomTile, type CompactRoomTileData } from "./CompactRoomTile";
import { HomeAppLauncherCard } from "./HomeAppLauncherCard";
import {
    HatchEqualizerCard,
    HomeAgentInlineBar,
    ThermostatMiniArc,
    buildLatestVisionBadgeByCamera,
} from "./HomeSharedPrimitives";
import {
    applyOptimisticLightCommand,
    asBool,
    asNum,
    asState,
    getLightGroupMembers,
    hasCap,
    isLightGroupReachable,
    isLightReachable,
} from "./LightControls";
import { LightControlDrawer } from "./LightControlDrawer";
import {
    MobileQuickControlStrip,
    type QuickSheetKind,
    type WholeHomeSceneMode,
} from "./MobileQuickControlStrip";
import { SmoothCameraSnapshot } from "./SmoothCameraSnapshot";

function isTrueLightResource(r: Resource): boolean {
    const kind = String(r.kind);
    return kind === "light" || kind === "light_group" || kind === "floodlight";
}

function isSoundMachineResource(r: Resource): boolean {
    const st = asState(r);
    return hasCap(r, "sound_machine") || asStr(st.appliance_type) === "sound_machine";
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

/**
 * Thumb-first Mobile Home Control Plane (`< md`).
 *
 * Unified with Desktop's Calm Architectural Bento while tuned for effortless one-handed iPhone operation:
 * - Upper glance zone: calm greeting + swipeable live camera peek cards with Visual Memory identity pills
 * - Thumb zone: direct horizontal slide-to-dim RGB room tiles (`CompactRoomTile`), SVG thermostat arc gauge
 *   with inline +/- steppers, animated Hatch Rest sound machine card with 1-tap Sound routine cycler,
 *   inline streaming Sentinel Agent prompt bar, and a unified Modes + Custom Presets rail.
 * - Deeper adjustments open in bidirectional iOS detent half-sheets without leaving Home.
 */
export function MobileThumbControlPlane({
    workspaceName,
    brandConfig,
    onRunWholeHomeScene,
    onOpenAddApp,
    sceneBusy = null,
}: {
    workspaceName: string;
    brandConfig?: Record<string, unknown>;
    onRunWholeHomeScene: (mode: WholeHomeSceneMode) => void;
    onOpenAddApp?: () => void;
    sceneBusy?: string | null;
}) {
    const navigate = useNavigate();
    const qc = useQueryClient();
    const mobilePrefs = useMobilePrefs();
    const [activeSheet, setActiveSheet] = useState<QuickSheetKind>(null);
    const [editingLightId, setEditingLightId] = useState<string | null>(null);
    const [showAllLights, setShowAllLights] = useState(false);
    const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);
    const [familyMode, setFamilyMode] = useState<boolean>(() => {
        try {
            return window.localStorage.getItem("sentinel:family-home-mode") === "1";
        } catch {
            return false;
        }
    });
    const toggleFamilyMode = () => {
        hapticTap("light");
        setFamilyMode((prev) => {
            const next = !prev;
            try {
                window.localStorage.setItem("sentinel:family-home-mode", next ? "1" : "0");
            } catch {
                // ignore storage errors
            }
            return next;
        });
    };

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: launcherApps = [] } = useQuery(sentinelQueries.launcherApps(false));
    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: api.listUnifiedScenes,
        staleTime: 30_000,
    });
    const { data: visionMatches = [] } = useQuery({
        queryKey: ["vision-matches", "home-spotlight"],
        queryFn: () => api.listVisionMatches({ limit: 40 }),
        staleTime: 25_000,
        retry: false,
    });
    const { presets: customPresets } = useCustomLightPresets();

    const visionBadgeByCamera = useMemo(() => buildLatestVisionBadgeByCamera(visionMatches), [visionMatches]);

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

    const lightGroups = useMemo(() => resources.filter((r) => String(r.kind) === "light_group"), [resources]);
    const individualLights = useMemo(
        () => resources.filter((r) => String(r.kind) === "light" || String(r.kind) === "floodlight"),
        [resources],
    );

    // Prefer rooms (light_group) as slide-to-dim tiles; fall back to individual lights.
    // Stable alphabetical order so tiles never jump under your thumb when toggled.
    const roomTiles: CompactRoomTileData[] = useMemo(() => {
        if (lightGroups.length > 0) {
            return [...lightGroups]
                .sort((a, b) => a.name.localeCompare(b.name))
                .map((group) => ({
                    id: group.id,
                    key: group.id,
                    name: group.name,
                    primaryRoom: group,
                    rooms: [group],
                    memberLights: getLightGroupMembers(group, individualLights),
                    providers: [group.manufacturer ?? "local"],
                }));
        }
        return [...individualLights]
            .sort((a, b) => a.name.localeCompare(b.name))
            .map((light) => ({
                id: light.id,
                key: light.id,
                name: light.name,
                primaryRoom: light,
                rooms: [light],
                memberLights: [light],
                providers: [light.manufacturer ?? "local"],
            }));
    }, [lightGroups, individualLights]);

    const litIndividualCount = useMemo(
        () => individualLights.filter((l) => isLightReachable(l) && asBool(asState(l).on) === true).length,
        [individualLights],
    );
    const litTileCount = useMemo(
        () =>
            roomTiles.filter((tile) => {
                if (tile.memberLights.length > 0) {
                    return tile.memberLights.some(
                        (m) => isLightReachable(m) && asBool(asState(m).on) === true,
                    );
                }
                return (
                    isLightGroupReachable(tile.primaryRoom, individualLights) &&
                    asBool(asState(tile.primaryRoom).on) === true
                );
            }).length,
        [roomTiles, individualLights],
    );
    const anyLit = litIndividualCount > 0 || litTileCount > 0;

    const cameras = useMemo(
        () =>
            resources
                .filter((r) => r.kind === "camera" || r.kind === "doorbell")
                .sort((a, b) => a.name.localeCompare(b.name)),
        [resources],
    );
    const thermostats = useMemo(
        () => resources.filter((r) => r.kind === "thermostat").sort((a, b) => a.name.localeCompare(b.name)),
        [resources],
    );
    const primaryThermostat = useMemo(
        () => pickPrimaryThermostat(thermostats, mobilePrefs.primaryThermostatId),
        [thermostats, mobilePrefs.primaryThermostatId],
    );
    const selectPrimaryThermostat = (thermostatId: string) => {
        hapticTap("light");
        const updated = updateMobilePrefs({ primaryThermostatId: thermostatId });
        void api
            .putPreference("mobile_experience", updated as unknown as Record<string, unknown>)
            .catch(() => {});
    };
    const primaryThermState = primaryThermostat ? asState(primaryThermostat) : {};
    const currentTemp =
        asNum(primaryThermState.current_temp_f) ??
        asNum(primaryThermState.temperature_f) ??
        asNum(primaryThermState.current_temperature_f) ??
        asNum(primaryThermState.temperature);
    const targetTemp =
        asNum(primaryThermState.target_temp_f) ??
        asNum(primaryThermState.target_temperature_f) ??
        asNum(primaryThermState.heat_setpoint_f) ??
        asNum(primaryThermState.cool_setpoint_f) ??
        currentTemp;
    const primaryHumidity = asNum(primaryThermState.humidity_pct) ?? asNum(primaryThermState.humidity);
    const hvacState =
        asStr(primaryThermState.hvac_state) ??
        asStr(primaryThermState.hvac_mode) ??
        asStr(primaryThermState.mode) ??
        "auto";

    const primaryHatch = useMemo(() => resources.find(isSoundMachineResource) ?? null, [resources]);

    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(id);
    }, []);
    const hour = now.getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const customName =
        typeof brandConfig?.name === "string" && brandConfig.name.trim().length > 0
            ? brandConfig.name.trim()
            : workspaceName;
    const showCustomTitle = customName.trim().length > 0 && customName.trim().toLowerCase() !== "home";
    const dateLabel = now.toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
    });

    const handleAllLightsOff = async () => {
        const targets = lightGroups.length > 0 ? lightGroups : individualLights;
        if (targets.length === 0) return;
        hapticTap("medium");
        qc.setQueryData<Resource[]>(["resources"], (old) => {
            let next = old;
            for (const t of targets) {
                next = applyOptimisticLightCommand(next, {
                    command_name: "switch.set_state",
                    resource_id: t.id,
                    input: { on: false },
                });
            }
            return next;
        });
        await Promise.allSettled(
            targets.map((t) =>
                api.executeCommand({
                    command_name: "switch.set_state",
                    resource_id: t.id,
                    input: { on: false },
                }),
            ),
        );
        toast.ok("Lights turned off");
    };

    const handleApplyCustomPreset = async (preset: CustomLightPreset) => {
        setApplyingPresetId(preset.id);
        hapticTap("medium");
        try {
            const plans = buildRoomPresetCommands(
                preset,
                individualLights,
                lightGroups.map((g) => g.id),
            );
            if (plans.length === 0) {
                toast.err("No reachable lights found");
                return;
            }
            await Promise.allSettled(
                plans.map((p) =>
                    api.executeCommand({
                        resource_id: p.resource_id,
                        command_name: p.command_name,
                        input: p.input,
                    }),
                ),
            );
            void qc.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`Applied “${preset.name}”`);
        } finally {
            setApplyingPresetId(null);
        }
    };

    const stepThermostat = (delta: -1 | 1) => {
        if (!primaryThermostat || targetTemp === null) return;
        hapticTap("medium");
        const nextTemp = Math.max(55, Math.min(82, Math.round(targetTemp) + delta));
        qc.setQueryData<Resource[]>(["resources"], (old) =>
            old?.map((r) =>
                r.id === primaryThermostat.id
                    ? {
                          ...r,
                          state: {
                              ...asState(r),
                              target_temp_f: nextTemp,
                              target_temperature_f: nextTemp,
                          },
                      }
                    : r,
            ),
        );
        cmdMut.mutate({
            resourceId: primaryThermostat.id,
            command: "climate.set_target_temperature",
            input: { target_temp_f: nextTemp },
        });
    };

    const visibleLights = showAllLights ? roomTiles : roomTiles.slice(0, 6);
    const hasMoreLights = roomTiles.length > 6;

    return (
        <div data-ptr-ignore="true" className="space-y-3 md:hidden">
            {/* 1. Calm Architectural Greeting Bar */}
            <div className="flex items-center justify-between gap-2 px-0.5 pt-0.5">
                <div className="min-w-0">
                    <div className="truncate text-[19px] leading-tight font-semibold tracking-tight text-[var(--text-primary)]">
                        {showCustomTitle ? customName : greeting}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        <span className="font-mono tabular-nums">{dateLabel}</span>
                        {anyLit && (
                            <>
                                <span aria-hidden="true">·</span>
                                <span className="font-medium text-[var(--status-warn)]">
                                    {litIndividualCount > 0 ? litIndividualCount : litTileCount} on
                                </span>
                            </>
                        )}
                    </div>
                </div>

                <div className="flex shrink-0 items-center gap-1.5">
                    <button
                        type="button"
                        onClick={toggleFamilyMode}
                        aria-pressed={familyMode}
                        className={`inline-flex h-9 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11.5px] font-semibold transition active:scale-95 ${
                            familyMode
                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                        }`}
                    >
                        <span>{familyMode ? "Family" : "Full"}</span>
                    </button>

                    {anyLit ? (
                        <button
                            type="button"
                            onClick={() => void handleAllLightsOff()}
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)] px-3 text-[12px] font-semibold text-[var(--status-warn)] transition active:scale-95"
                        >
                            <Power className="h-3.5 w-3.5" />
                            <span>All Off</span>
                        </button>
                    ) : (
                        cameras.length > 0 && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    void navigate({ to: "/security" });
                                }}
                                className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-secondary)] transition active:scale-95"
                            >
                                <span className="h-1.5 w-1.5 rounded-full bg-[var(--status-ok)]" />
                                <span>{cameras.length} Cams</span>
                            </button>
                        )
                    )}
                </div>
            </div>

            {/* 2. Upper Glance Zone: Swipeable Live Camera Strip with Visual Memory Identity Pills */}
            {cameras.length > 0 && (
                <div className="no-scrollbar -mx-1 flex flex-nowrap gap-2 overflow-x-auto px-1 pb-0.5 snap-x snap-mandatory">
                    {cameras.slice(0, 6).map((cam) => {
                        const visionBadge = visionBadgeByCamera.get(cam.id);
                        return (
                            <button
                                key={cam.id}
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    void navigate({
                                        to: "/security",
                                        search: { camera: cam.id, mode: "live" },
                                    });
                                }}
                                className="group relative w-[48%] min-w-[168px] shrink-0 snap-start cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] text-left transition active:scale-[0.98]"
                            >
                                <SmoothCameraSnapshot
                                    cameraId={cam.id}
                                    alt={cam.name}
                                    refreshIntervalMs={12_000}
                                    aspectClassName="aspect-[16/10]"
                                />
                                {visionBadge && (
                                    <div className="pointer-events-none absolute top-1.5 right-1.5 max-w-[80%] truncate rounded-full bg-black/70 px-2 py-0.5 text-[10px] font-semibold text-[var(--accent)]">
                                        {visionBadge.subjectName}
                                        {visionBadge.ageLabel ? ` · ${visionBadge.ageLabel}` : ""}
                                    </div>
                                )}
                                <div className="pointer-events-none absolute inset-x-0 bottom-0 flex items-center justify-between gap-1.5 bg-gradient-to-t from-black/85 via-black/40 to-transparent px-2.5 pt-5 pb-1.5">
                                    <span className="flex min-w-0 items-center gap-1.5">
                                        <span
                                            className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                                cam.health === "healthy"
                                                    ? "bg-[var(--status-ok)]"
                                                    : "bg-[var(--status-err)]"
                                            }`}
                                        />
                                        <span className="truncate text-[11.5px] font-semibold text-white drop-shadow">
                                            {cam.name}
                                        </span>
                                    </span>
                                    <Video className="h-3 w-3 shrink-0 text-white/75" />
                                </div>
                            </button>
                        );
                    })}
                </div>
            )}

            {/* 3. Thumb-Zone Slide-to-Dim Room Tiles (orb = toggle, swipe horizontally = dim, tap name = drawer) */}
            {roomTiles.length > 0 && (
                <div className="space-y-2">
                    <div className="flex items-center justify-between px-0.5">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                            {lightGroups.length > 0 ? "Rooms · Slide to Dim" : "Lights"}
                        </span>
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setActiveSheet("lights");
                            }}
                            className="inline-flex cursor-pointer items-center gap-1 text-[11.5px] font-semibold text-[var(--accent)] active:opacity-75"
                        >
                            <SlidersHorizontal className="h-3 w-3" />
                            <span>Dim &amp; All</span>
                        </button>
                    </div>

                    <div className="grid grid-cols-2 gap-2">
                        {visibleLights.map((tile) => (
                            <CompactRoomTile
                                key={tile.id}
                                unified={tile}
                                onTogglePower={(next) => {
                                    cmdMut.mutate({
                                        resourceId: tile.primaryRoom.id,
                                        command: "switch.set_state",
                                        input: { on: next },
                                    });
                                }}
                                onSetBrightness={(pct) => {
                                    cmdMut.mutate({
                                        resourceId: tile.primaryRoom.id,
                                        command: "light.set_brightness",
                                        input: { brightness: pct },
                                    });
                                }}
                                onOpenSheet={() => setEditingLightId(tile.primaryRoom.id)}
                            />
                        ))}
                    </div>

                    {hasMoreLights && (
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setShowAllLights((v) => !v);
                            }}
                            className="flex h-8 w-full cursor-pointer items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)]/75 bg-[var(--bg-surface)]/70 text-[11.5px] font-medium text-[var(--text-secondary)] active:scale-[0.99]"
                        >
                            <span>{showAllLights ? "Show fewer" : `Show ${roomTiles.length - 6} more`}</span>
                            <ChevronDown
                                className={`h-3.5 w-3.5 transition-transform ${showAllLights ? "rotate-180" : ""}`}
                            />
                        </button>
                    )}
                </div>
            )}

            {/* 4. Inline Thumb-Zone Climate (SVG Arc Dial) + Animated Hatch Rest Direct Controls */}
            {(primaryThermostat || primaryHatch) && (
                <div className="space-y-2">
                    {primaryThermostat && (
                        <div className="sentinel-surface-card rounded-2xl px-3 py-2.5">
                            {thermostats.length > 1 && (
                                <div
                                    role="tablist"
                                    aria-label="Choose Home thermostat"
                                    className="no-scrollbar mb-2 flex flex-nowrap items-center gap-1 overflow-x-auto border-b border-[var(--border-subtle)]/65 pb-2"
                                >
                                    {thermostats.map((th) => {
                                        const active = th.id === primaryThermostat.id;
                                        return (
                                            <button
                                                key={th.id}
                                                type="button"
                                                role="tab"
                                                aria-selected={active}
                                                onClick={() => selectPrimaryThermostat(th.id)}
                                                className={`inline-flex h-7 shrink-0 cursor-pointer items-center rounded-full border px-2.5 text-[11px] font-semibold whitespace-nowrap transition active:scale-95 ${
                                                    active
                                                        ? "border-[var(--accent)]/55 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-muted)]"
                                                }`}
                                            >
                                                {th.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}

                            <div className="flex min-h-[48px] items-center justify-between gap-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setActiveSheet("climate");
                                    }}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                >
                                    <ThermostatMiniArc
                                        currentTemp={currentTemp}
                                        targetTemp={targetTemp}
                                        hvacState={hvacState}
                                        size={46}
                                    />
                                    <span className="min-w-0">
                                        <span className="flex items-baseline gap-1.5">
                                            <span className="font-mono text-[15px] font-bold tabular-nums text-[var(--text-primary)]">
                                                {currentTemp !== null ? `${Math.round(currentTemp)}°` : "—"}
                                            </span>
                                            {targetTemp !== null && (
                                                <span className="font-mono text-[11.5px] font-semibold tabular-nums text-[var(--accent)]">
                                                    → {Math.round(targetTemp)}°
                                                </span>
                                            )}
                                        </span>
                                        <span className="block truncate font-mono text-[11px] capitalize text-[var(--text-muted)]">
                                            {primaryThermostat.name} · {hvacState}
                                            {primaryHumidity !== null
                                                ? ` · ${Math.round(primaryHumidity)}% RH`
                                                : ""}
                                        </span>
                                    </span>
                                </button>

                                <div className="flex shrink-0 items-center gap-1.5">
                                    <button
                                        type="button"
                                        aria-label="Decrease target temperature"
                                        onClick={() => stepThermostat(-1)}
                                        className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--status-info)] transition active:scale-90"
                                    >
                                        <Minus className="h-4 w-4" />
                                    </button>
                                    <button
                                        type="button"
                                        aria-label="Increase target temperature"
                                        onClick={() => stepThermostat(1)}
                                        className="flex h-10 w-10 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--status-warn)] transition active:scale-90"
                                    >
                                        <Plus className="h-4 w-4" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    )}

                    {primaryHatch && (
                        <HatchEqualizerCard
                            resource={primaryHatch}
                            compact
                            onTogglePower={(nextOn) => {
                                cmdMut.mutate({
                                    resourceId: primaryHatch.id,
                                    command: "switch.set_state",
                                    input: { on: nextOn },
                                });
                            }}
                            onPlayRoutine={(routineId, label) => {
                                cmdMut.mutate({
                                    resourceId: primaryHatch.id,
                                    command: "appliance.control",
                                    input: { action: "play_routine", routine_id: routineId },
                                });
                                toast.ok(`${primaryHatch.name} → ${label}`);
                            }}
                            onOpenDetails={() => setActiveSheet("hatch")}
                        />
                    )}
                </div>
            )}

            {/* 5. Compact Quick Apps & Bookmarks Grid (or calm Household Guide card in Family View) */}
            {familyMode ? (
                <button
                    type="button"
                    onClick={() =>
                        void navigate({
                            to: "/runbook/$slug",
                            params: { slug: "household-quickstart" },
                        })
                    }
                    className="sentinel-surface-card flex w-full cursor-pointer items-center justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] px-4 py-3 text-left transition active:scale-[0.99]"
                >
                    <div>
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            Household Quick Start Guide
                        </div>
                        <div className="text-[11.5px] text-[var(--text-muted)]">
                            Plain-English Wi-Fi, Plex, cameras &amp; house cheat sheet
                        </div>
                    </div>
                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                </button>
            ) : (
                <HomeAppLauncherCard apps={launcherApps} onOpenAddApp={onOpenAddApp} compact />
            )}

            {/* 6. Compact Inline Sentinel Agent Quick-Ask Bar */}
            <HomeAgentInlineBar compact />

            {/* 6. Single-Row Thumb-Reachable Modes, Saved Custom Presets & Scenes Rail */}
            {(thermostats.length > 0 ||
                roomTiles.length > 0 ||
                customPresets.length > 0 ||
                scenes.length > 0) && (
                <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                    {(thermostats.length > 0 || roomTiles.length > 0) &&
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
                                disabled={sceneBusy !== null || applyingPresetId !== null}
                                onClick={() => {
                                    hapticTap("medium");
                                    onRunWholeHomeScene(id);
                                }}
                                className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[12px] font-semibold whitespace-nowrap transition active:scale-95 disabled:opacity-50 ${
                                    sceneBusy === id
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                }`}
                            >
                                <Icon
                                    className={`h-3.5 w-3.5 ${
                                        sceneBusy === id ? "text-[var(--accent-fg)]" : "text-[var(--accent)]"
                                    }`}
                                />
                                {label}
                            </button>
                        ))}

                    {customPresets.slice(0, 3).map((preset) => (
                        <button
                            key={preset.id}
                            type="button"
                            disabled={sceneBusy !== null || applyingPresetId !== null}
                            onClick={() => void handleApplyCustomPreset(preset)}
                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-[12px] font-semibold whitespace-nowrap transition active:scale-95 disabled:opacity-50 ${
                                applyingPresetId === preset.id
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                            }`}
                        >
                            <span
                                className="h-3 w-3 shrink-0 rounded-full border border-white/20"
                                style={{ background: presetOrbBackground(preset.stops) }}
                            />
                            <span>{preset.name}</span>
                        </button>
                    ))}

                    {scenes.length > 0 && (
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setActiveSheet("scenes");
                            }}
                            className="inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-[12px] font-semibold whitespace-nowrap text-[var(--text-secondary)] transition active:scale-95"
                        >
                            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>Scenes</span>
                        </button>
                    )}
                </div>
            )}

            {/* Shared Bidirectional Detent Half-Sheets for Deeper Controls (Dimming, Climate, Sound Machine, Scenes) */}
            <MobileQuickControlStrip
                controlledSheet={activeSheet}
                onControlledSheetChange={setActiveSheet}
                hideTriggerBar
            />

            {/* Per-Room / Per-Light Adjustment Drawer */}
            <LightControlDrawer
                resourceId={editingLightId}
                resources={resources}
                onClose={() => setEditingLightId(null)}
            />
        </div>
    );
}

export { isTrueLightResource };
