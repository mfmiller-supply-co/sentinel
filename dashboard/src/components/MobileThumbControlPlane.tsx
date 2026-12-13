import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useNavigate } from "@tanstack/react-router";
import {
    ChevronDown,
    ChevronRight,
    Flame,
    Lightbulb,
    Minus,
    Moon,
    MoonStar,
    Plane,
    Play,
    Plus,
    Power,
    SlidersHorizontal,
    Sparkles,
    Square,
    Sun,
    Thermometer,
    Video,
} from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { recordTouchTapStart, shouldSuppressTouchClick, trackTouchTapMove } from "../lib/touchScrollGuard";
import { pickPrimaryThermostat, updateMobilePrefs, useMobilePrefs } from "../pwa/mobilePreferences";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import {
    applyOptimisticLightCommand,
    asBool,
    asNum,
    asState,
    getLightBadgeContrastInk,
    getLightGroupMembers,
    isLightGroupReachable,
    isLightReachable,
    resolveLightRgb,
} from "./LightControls";
import { LightControlDrawer } from "./LightControlDrawer";
import { SmoothCameraSnapshot } from "./SmoothCameraSnapshot";
import {
    MobileQuickControlStrip,
    type QuickSheetKind,
    type WholeHomeSceneMode,
} from "./MobileQuickControlStrip";

function isTrueLightResource(r: Resource): boolean {
    const kind = String(r.kind);
    return kind === "light" || kind === "light_group" || kind === "floodlight";
}

function isHatchResource(r: Resource): boolean {
    const m = (r.manufacturer ?? "").toLowerCase();
    const model = (r.model ?? "").toLowerCase();
    const name = r.name.toLowerCase();
    return m.includes("hatch") || model.includes("hatch") || name.includes("hatch");
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

const LONG_PRESS_MS = 400;

/**
 * Tactile Home Light/Room tile matching each bulb's real live RGB/Kelvin color.
 * - Tap the illuminated bulb orb on the left for an instant 1-tap ON/OFF toggle.
 * - Tap the card body OR long-press the orb to open the full brightness/color adjustment drawer.
 */
function HomeLightTile({
    tile,
    individualLights,
    onToggle,
    onOpenDrawer,
}: {
    tile: Resource;
    individualLights: Resource[];
    onToggle: (resourceId: string, nextOn: boolean) => void;
    onOpenDrawer: (resourceId: string) => void;
}) {
    const longPressTimerRef = useRef<number | null>(null);
    const pressOriginRef = useRef<{ x: number; y: number } | null>(null);
    const suppressNextClickRef = useRef(false);

    const clearLongPress = useCallback(() => {
        if (longPressTimerRef.current !== null) {
            window.clearTimeout(longPressTimerRef.current);
            longPressTimerRef.current = null;
        }
        pressOriginRef.current = null;
    }, []);

    useEffect(() => clearLongPress, [clearLongPress]);

    const st = asState(tile);
    const isGroup = String(tile.kind) === "light_group";
    const groupMembers = isGroup ? getLightGroupMembers(tile, individualLights) : [];
    const reachable = isGroup ? isLightGroupReachable(tile, individualLights) : isLightReachable(tile);
    const litMembers = groupMembers.filter((m) => isLightReachable(m) && asBool(asState(m).on) === true);
    const isOn = !reachable
        ? false
        : groupMembers.length > 0
          ? litMembers.length > 0
          : asBool(st.on) === true;
    const bri =
        groupMembers.length > 0 && litMembers.length > 0
            ? Math.round(
                  litMembers.reduce((sum, m) => sum + (asNum(asState(m).brightness) ?? 100), 0) /
                      litMembers.length,
              )
            : asNum(st.brightness);

    const rgb = resolveLightRgb(tile, individualLights);
    const [r, g, b] = rgb;
    const badgeInk = getLightBadgeContrastInk(rgb);
    const glowOpacity = isOn ? Math.max(0.14, ((bri ?? 100) / 100) * 0.24) : 0;

    return (
        <div
            data-light-tile={tile.id}
            data-light-rgb={`${r},${g},${b}`}
            className={`relative flex min-h-[68px] items-center overflow-hidden rounded-2xl border transition-colors ${
                !reachable ? "border-dashed opacity-70" : ""
            } ${!isOn ? "border-[var(--border-subtle)] bg-[var(--bg-surface)]" : ""}`}
            style={
                isOn
                    ? {
                          borderColor: `rgba(${r},${g},${b},0.52)`,
                          background: `radial-gradient(ellipse at 14% 12%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 74%), var(--bg-surface)`,
                      }
                    : undefined
            }
        >
            {/* Subtle bottom brightness edge bar tinted to the light's exact live color */}
            {isOn && (
                <div
                    aria-hidden="true"
                    className="pointer-events-none absolute bottom-0 left-0 h-[2.5px] opacity-90 transition-all duration-200"
                    style={{
                        width: `${Math.max(10, Math.min(100, Math.round(bri ?? 100)))}%`,
                        backgroundColor: `rgb(${r},${g},${b})`,
                    }}
                />
            )}

            {/* Left Orb Button: quick press toggles ON/OFF, long press opens adjustment drawer */}
            <button
                type="button"
                disabled={!reachable}
                aria-pressed={isOn}
                aria-label={`${isOn ? "Turn off" : "Turn on"} ${tile.name}`}
                style={{ WebkitTouchCallout: "none" }}
                onContextMenu={(e) => e.preventDefault()}
                onPointerDown={(e) => {
                    recordTouchTapStart(e);
                    if (!reachable) return;
                    suppressNextClickRef.current = false;
                    pressOriginRef.current = { x: e.clientX, y: e.clientY };
                    clearLongPress();
                    longPressTimerRef.current = window.setTimeout(() => {
                        longPressTimerRef.current = null;
                        suppressNextClickRef.current = true;
                        hapticTap("medium");
                        onOpenDrawer(tile.id);
                    }, LONG_PRESS_MS);
                }}
                onPointerMove={(e) => {
                    trackTouchTapMove(e);
                    const origin = pressOriginRef.current;
                    if (!origin) return;
                    if (Math.hypot(e.clientX - origin.x, e.clientY - origin.y) > 8) {
                        clearLongPress();
                    }
                }}
                onPointerUp={clearLongPress}
                onPointerCancel={clearLongPress}
                onPointerLeave={clearLongPress}
                onClick={(e) => {
                    if (suppressNextClickRef.current) {
                        suppressNextClickRef.current = false;
                        return;
                    }
                    if (shouldSuppressTouchClick(e) || !reachable) return;
                    hapticTap("light");
                    onToggle(tile.id, !isOn);
                }}
                className="flex shrink-0 cursor-pointer select-none items-center justify-center py-2.5 pr-1.5 pl-2.5 transition active:scale-90 disabled:cursor-default"
            >
                <span
                    className="flex h-9 w-9 items-center justify-center rounded-xl border transition-all"
                    style={
                        isOn
                            ? {
                                  borderColor: `rgba(${r},${g},${b},0.75)`,
                                  backgroundColor: `rgb(${r},${g},${b})`,
                                  color: badgeInk,
                                  boxShadow: `0 0 16px rgba(${r},${g},${b},0.38)`,
                              }
                            : {
                                  borderColor: "transparent",
                                  backgroundColor: "var(--bg-subtle)",
                                  color: "var(--text-muted)",
                              }
                    }
                >
                    <Lightbulb className="h-4.5 w-4.5" />
                </span>
            </button>

            {/* Right Body Button: tap opens LightControlDrawer for brightness, temp, color & scenes */}
            <button
                type="button"
                aria-label={`Adjust ${tile.name}`}
                onPointerDown={recordTouchTapStart}
                onPointerMove={trackTouchTapMove}
                onClick={(e) => {
                    if (shouldSuppressTouchClick(e)) return;
                    hapticTap("light");
                    onOpenDrawer(tile.id);
                }}
                className="flex min-w-0 flex-1 cursor-pointer items-center justify-between gap-1 py-2.5 pr-2.5 pl-1 text-left transition active:opacity-75"
            >
                <span className="min-w-0 flex-1">
                    <span className="block truncate text-[13px] font-semibold leading-snug text-[var(--text-primary)]">
                        {tile.name}
                    </span>
                    <span
                        className={`mt-0.5 block truncate font-mono text-[11px] tabular-nums ${
                            !reachable
                                ? "text-[var(--status-err)]"
                                : isOn
                                  ? "font-semibold text-[var(--text-secondary)]"
                                  : "text-[var(--text-muted)]"
                        }`}
                    >
                        {!reachable
                            ? "No Power"
                            : isOn
                              ? bri !== null
                                  ? `On · ${Math.round(bri)}%`
                                  : "On"
                              : "Off"}
                    </span>
                </span>
                <ChevronRight
                    aria-hidden="true"
                    className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60"
                />
            </button>
        </div>
    );
}

/**
 * Thumb-first Mobile Home Control Plane (`< md`).
 *
 * Designed for effortless one-handed iPhone operation:
 * - Upper glance zone: compact greeting + live camera peek carousel (viewport-gated)
 * - Middle/lower thumb zone: direct 1-tap room/light toggle tiles, inline thermostat +/- steppers,
 *   direct Hatch play/stop control, and a single-row whole-home Modes & Scenes rail right above
 *   the machined bottom dock.
 * - Deeper adjustments (dimming, colors, full camera peek, Hatch routines, custom scenes) open
 *   in bidirectional iOS detent half-sheets without leaving Home.
 */
export function MobileThumbControlPlane({
    workspaceName,
    brandConfig,
    onRunWholeHomeScene,
    sceneBusy = null,
}: {
    workspaceName: string;
    brandConfig?: Record<string, unknown>;
    onRunWholeHomeScene: (mode: WholeHomeSceneMode) => void;
    sceneBusy?: string | null;
}) {
    const navigate = useNavigate();
    const qc = useQueryClient();
    const mobilePrefs = useMobilePrefs();
    const [activeSheet, setActiveSheet] = useState<QuickSheetKind>(null);
    const [editingLightId, setEditingLightId] = useState<string | null>(null);
    const [showAllLights, setShowAllLights] = useState(false);

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: api.listUnifiedScenes,
        staleTime: 30_000,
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

    const lightGroups = useMemo(() => resources.filter((r) => String(r.kind) === "light_group"), [resources]);
    const individualLights = useMemo(
        () => resources.filter((r) => String(r.kind) === "light" || String(r.kind) === "floodlight"),
        [resources],
    );
    // Prefer rooms (light_group) as 1-tap tiles; fall back to individual lights when no rooms exist.
    // Keep stable alphabetical order so tiles never jump around under your thumb when toggled!
    const lightTiles = useMemo(() => {
        const base = lightGroups.length > 0 ? lightGroups : individualLights;
        return [...base].sort((a, b) => a.name.localeCompare(b.name));
    }, [lightGroups, individualLights]);

    const litIndividualCount = useMemo(
        () => individualLights.filter((l) => isLightReachable(l) && asBool(asState(l).on) === true).length,
        [individualLights],
    );
    const litTileCount = useMemo(
        () =>
            lightTiles.filter((l) => {
                if (String(l.kind) === "light_group") {
                    const members = getLightGroupMembers(l, individualLights);
                    if (members.length > 0) {
                        return members.some((m) => isLightReachable(m) && asBool(asState(m).on) === true);
                    }
                    return isLightGroupReachable(l, individualLights) && asBool(asState(l).on) === true;
                }
                return isLightReachable(l) && asBool(asState(l).on) === true;
            }).length,
        [lightTiles, individualLights],
    );
    const anyLit = litIndividualCount > 0 || litTileCount > 0;

    const cameras = useMemo(
        () => resources.filter((r) => r.kind === "camera" || r.kind === "doorbell"),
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
    const hvacMode = asStr(primaryThermState.hvac_mode) ?? asStr(primaryThermState.mode) ?? "auto";

    const hatches = useMemo(() => resources.filter(isHatchResource), [resources]);
    const primaryHatch = hatches[0] ?? null;
    const primaryHatchState = primaryHatch ? asState(primaryHatch) : {};
    const hatchOn = asBool(primaryHatchState.on) === true;
    const hatchPlaying = asBool(primaryHatchState.is_playing) === true || hatchOn;
    const hatchSound =
        asStr(primaryHatchState.sound_name) ?? asStr(primaryHatchState.active_program) ?? "Sound";
    const hatchVol = asNum(primaryHatchState.volume_pct) ?? 40;

    // Calm single-line header metadata (no duplicate weather — top bar already shows outdoor temp)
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
        const targets = lightTiles.filter((t) => isLightReachable(t) && asBool(asState(t).on) === true);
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

    const visibleLights = showAllLights ? lightTiles : lightTiles.slice(0, 6);
    const hasMoreLights = lightTiles.length > 6;

    return (
        <div data-ptr-ignore="true" className="space-y-3 md:hidden">
            {/* 1. Calm Architectural Greeting Bar (zero duplicate weather/clock clutter) */}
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

            {/* 2. Upper Glance Zone: Live Camera Strip (swipe horizontally, tap to watch live) */}
            {cameras.length > 0 && (
                <div className="no-scrollbar -mx-1 flex flex-nowrap gap-2 overflow-x-auto px-1 pb-0.5 snap-x snap-mandatory">
                    {cameras.slice(0, 6).map((cam) => (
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
                            className="group relative w-[46%] min-w-[162px] shrink-0 snap-start cursor-pointer overflow-hidden rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] text-left transition active:scale-[0.98]"
                        >
                            <SmoothCameraSnapshot
                                cameraId={cam.id}
                                alt={cam.name}
                                refreshIntervalMs={12_000}
                                aspectClassName="aspect-[16/10]"
                            />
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
                    ))}
                </div>
            )}

            {/* 3. Thumb-Zone Light / Room Controls (tap orb = toggle, tap card or long-press = adjust drawer) */}
            {lightTiles.length > 0 && (
                <div className="space-y-2">
                    <div className="flex items-center justify-between px-0.5">
                        <span className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                            {lightGroups.length > 0 ? "Rooms" : "Lights"}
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
                            <HomeLightTile
                                key={tile.id}
                                tile={tile}
                                individualLights={individualLights}
                                onToggle={(resourceId, nextOn) => {
                                    cmdMut.mutate({
                                        resourceId,
                                        command: "switch.set_state",
                                        input: { on: nextOn },
                                    });
                                }}
                                onOpenDrawer={(resourceId) => setEditingLightId(resourceId)}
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
                            <span>{showAllLights ? "Show fewer" : `Show ${lightTiles.length - 6} more`}</span>
                            <ChevronDown
                                className={`h-3.5 w-3.5 transition-transform ${showAllLights ? "rotate-180" : ""}`}
                            />
                        </button>
                    )}
                </div>
            )}

            {/* 4. Inline Thumb-Zone Climate + Hatch Direct Controls (zero modal needed for +/- 1° or Play/Stop!) */}
            {(primaryThermostat || primaryHatch) && (
                <div className="space-y-2">
                    {primaryThermostat && (
                        <div className="sentinel-surface-card rounded-2xl px-3 py-2">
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

                            <div className="flex min-h-[46px] items-center justify-between gap-2">
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setActiveSheet("climate");
                                    }}
                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                >
                                    <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                        <Thermometer className="h-4.5 w-4.5" />
                                    </span>
                                    <span className="min-w-0">
                                        <span className="flex items-baseline gap-1.5">
                                            <span className="font-mono text-[16px] font-bold tabular-nums text-[var(--text-primary)]">
                                                {currentTemp !== null ? `${Math.round(currentTemp)}°` : "—"}
                                            </span>
                                            {targetTemp !== null && (
                                                <span className="font-mono text-[11.5px] tabular-nums text-[var(--accent)]">
                                                    → {Math.round(targetTemp)}°
                                                </span>
                                            )}
                                        </span>
                                        <span className="block truncate text-[11px] capitalize text-[var(--text-muted)]">
                                            {primaryThermostat.name} · {hvacMode}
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
                        <div className="sentinel-surface-card flex min-h-[60px] items-center justify-between gap-2 rounded-2xl px-3 py-2">
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setActiveSheet("hatch");
                                }}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                            >
                                <span
                                    className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-xl ${
                                        hatchPlaying
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                    }`}
                                >
                                    <Moon className="h-4.5 w-4.5" />
                                </span>
                                <span className="min-w-0">
                                    <span className="block truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        {primaryHatch.name}
                                    </span>
                                    <span className="block truncate font-mono text-[11px] text-[var(--text-muted)]">
                                        {hatchPlaying
                                            ? `${hatchSound} · ${Math.round(hatchVol)}%`
                                            : "Standby"}
                                    </span>
                                </span>
                                <ChevronRight className="ml-auto h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]/60" />
                            </button>

                            <button
                                type="button"
                                aria-label={hatchPlaying ? "Stop Hatch" : "Start Hatch"}
                                onClick={() => {
                                    hapticTap("medium");
                                    cmdMut.mutate({
                                        resourceId: primaryHatch.id,
                                        command: "switch.set_state",
                                        input: { on: !hatchPlaying },
                                    });
                                }}
                                className={`flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-xl transition active:scale-90 ${
                                    hatchPlaying
                                        ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                        : "bg-[var(--accent-soft)] text-[var(--accent)]"
                                }`}
                            >
                                {hatchPlaying ? (
                                    <Square className="h-4 w-4 fill-current" />
                                ) : (
                                    <Play className="h-4 w-4 fill-current" />
                                )}
                            </button>
                        </div>
                    )}
                </div>
            )}

            {/* 5. Single-Row Thumb-Reachable Modes & Scenes Rail */}
            {(thermostats.length > 0 || lightTiles.length > 0 || scenes.length > 0) && (
                <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                    {(thermostats.length > 0 || lightTiles.length > 0) &&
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

            {/* Shared Bidirectional Detent Half-Sheets for Deeper Controls (Dimming, Climate, Hatch, Scenes) */}
            <MobileQuickControlStrip
                controlledSheet={activeSheet}
                onControlledSheetChange={setActiveSheet}
                hideTriggerBar
            />

            {/* Per-Room / Per-Light Adjustment Drawer (Brightness, Color Temp, RGB Canvas, Scenes & Lamps) */}
            <LightControlDrawer
                resourceId={editingLightId}
                resources={resources}
                onClose={() => setEditingLightId(null)}
            />
        </div>
    );
}

export { isTrueLightResource };
