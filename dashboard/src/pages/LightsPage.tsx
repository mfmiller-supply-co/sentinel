import { useCallback, useMemo, useState } from "react";
import { DragDropProvider, DragOverlay, KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import { isSortableOperation, useSortable } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ArrowUpDown,
    Check,
    ChevronDown,
    ChevronRight,
    ChevronUp,
    Flame,
    GripVertical,
    Lamp,
    Lightbulb,
    MoonStar,
    Palette,
    Pencil,
    QrCode,
    Sparkles,
    Sun,
    UserCheck,
    Wifi,
    WifiOff,
} from "lucide-react";
import { api, sentinelQueries, type HouseholdMemberSummary, type Resource } from "../api/client";
import { AdaptiveAndScenesPanel, UnifiedScenesStrip } from "../components/AdaptiveAndScenesPanel";
import {
    AssignedMembersPills,
    DeviceAssignmentModal,
    readAssignedUserIds,
} from "../components/DeviceAssignmentEditor";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import {
    COLOR_SWATCHES,
    COLOR_TEMP_PRESETS,
    KelvinTempBar,
    LuminousBrightnessBar,
    QUICK_BRIGHTNESS,
    SpectrumColorBar,
    applyOptimisticLightCommand,
    asBool,
    asNum,
    asState,
    hasCap,
    isLightReachable,
    resolveLightRgb,
    type HueScene,
} from "../components/LightControls";
import { HueLightEditModal } from "../components/HueLightEditModal";
import { LifxSetupModal } from "../components/LifxSetupModal";
import { Badge, Button, EmptyState, IosSwitch, SegmentedControl } from "../components/ui";
import {
    extractUniFiClientWifiMap,
    resolveBulbWifiInfo,
    type BulbWifiInfo,
    type UniFiClientWifiMap,
} from "../lib/lightNetwork";

function isLifxLight(light: Resource): boolean {
    const meta = (light.metadata ?? {}) as Record<string, unknown>;
    return light.manufacturer?.toLowerCase() === "lifx" || typeof meta.lifx_serial === "string";
}

function isHueLight(light: Resource): boolean {
    const meta = (light.metadata ?? {}) as Record<string, unknown>;
    const m = (light.manufacturer ?? "").toLowerCase();
    return meta.hue_rtype === "light" || m.includes("hue") || m.includes("signify") || m.includes("philips");
}

function canConfigureLight(light: Resource): boolean {
    return isLifxLight(light) || isHueLight(light);
}
import { useResourceOrder } from "../hooks/useCameraOrder";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";

const LIGHT_DND_SENSORS = [
    PointerSensor.configure({
        activationConstraints: () => undefined,
        preventActivation(event, source) {
            const target = event.target;
            if (target instanceof HTMLElement && target.closest("input, textarea, select")) {
                return true;
            }
            const handle = source.handle;
            if (handle && target instanceof Node) {
                return !handle.contains(target);
            }
            return false;
        },
    }),
    KeyboardSensor,
];

const LIGHT_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

const LIGHT_DROP_ANIMATION = {
    duration: 200,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

interface MergedRoomScene {
    key: string;
    name: string;
    colors?: string[];
    targets: Array<{ roomId: string; sceneId: string }>;
}

interface UnifiedLightRoom {
    id: string;
    key: string;
    name: string;
    primaryRoom: Resource;
    rooms: Resource[];
    memberLights: Resource[];
    providers: string[];
    scenes: MergedRoomScene[];
}

function providerBrandLabel(r: Resource): string {
    const m = (r.manufacturer ?? "").trim().toLowerCase();
    const model = (r.model ?? "").trim().toLowerCase();
    if (m.includes("lifx") || model.includes("lifx")) return "LIFX";
    if (m.includes("hue") || m.includes("signify") || m.includes("philips") || model.includes("hue")) {
        return "Hue";
    }
    return r.manufacturer?.trim() || "Smart";
}

function LampTile({
    light,
    members = [],
    wifiInfo = null,
    onCommand,
    onConfigure,
    onAssign,
    nested = false,
}: {
    light: Resource;
    members?: HouseholdMemberSummary[];
    wifiInfo?: BulbWifiInfo | null;
    onCommand: (cmd: string, input: Record<string, unknown>) => void;
    onConfigure?: () => void;
    onAssign?: () => void;
    nested?: boolean;
}) {
    const st = asState(light);
    const reachable = isLightReachable(light);
    const serverOn = asBool(st.on) ?? false;
    const serverBri = asNum(st.brightness) ?? (serverOn ? 100 : 0);
    const colorTempK = asNum(st.color_temp_k);
    const supportsDim = hasCap(light, "dimmable");
    const supportsCT = hasCap(light, "color_temp_control");
    const supportsColor = hasCap(light, "color_control");

    const serverBriRounded = Math.round(serverBri);
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2200);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBriRounded, 2200);
    const [expandedColor, setExpandedColor] = useState(!nested && supportsColor);

    const effectiveOn = reachable && isOn;
    const rgb = resolveLightRgb(light);
    const [r, g, b] = rgb;
    const glowOpacity = effectiveOn ? Math.max(0.08, (brightness / 100) * 0.22) : 0;

    return (
        <div
            className={`flex min-w-0 max-w-full flex-col justify-between gap-2.5 overflow-hidden rounded-2xl border p-3 transition-all sm:gap-3 sm:p-3.5 ${
                !reachable ? "border-dashed opacity-75" : ""
            }`}
            style={{
                borderColor: !reachable
                    ? "rgba(245,158,11,0.35)"
                    : effectiveOn
                      ? `rgba(${r},${g},${b},0.46)`
                      : "var(--border-subtle)",
                background: effectiveOn
                    ? `radial-gradient(ellipse at 18% 0%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 72%), var(--bg-canvas)`
                    : "var(--bg-canvas)",
            }}
        >
            {/* Row 1: Lamp Identity + Master Switch (never clips on narrow phones) */}
            <div className="flex min-w-0 items-center justify-between gap-2.5">
                <Link
                    to="/resources/$resourceId"
                    params={{ resourceId: light.id }}
                    className="group/link flex min-w-0 flex-1 items-center gap-2.5 rounded-xl focus:outline-none"
                >
                    <div
                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition sm:h-10 sm:w-10"
                        style={
                            !reachable
                                ? {
                                      borderColor: "rgba(245,158,11,0.35)",
                                      backgroundColor: "rgba(245,158,11,0.1)",
                                      color: "#f59e0b",
                                  }
                                : effectiveOn
                                  ? {
                                        borderColor: `rgba(${r},${g},${b},0.55)`,
                                        backgroundColor: `rgba(${r},${g},${b},0.18)`,
                                        color: `rgb(${r},${g},${b})`,
                                        boxShadow: `0 0 18px rgba(${r},${g},${b},0.28)`,
                                    }
                                  : {
                                        borderColor: "var(--border-subtle)",
                                        backgroundColor: "var(--bg-subtle)",
                                        color: "var(--text-muted)",
                                    }
                        }
                    >
                        {reachable ? (
                            <Lamp className="h-4.5 w-4.5 sm:h-5 sm:w-5" />
                        ) : (
                            <WifiOff className="h-4 w-4" />
                        )}
                    </div>
                    <div className="min-w-0 flex-1">
                        <div className="flex min-w-0 items-center gap-1">
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)] transition-colors group-hover/link:text-[var(--accent)]">
                                {light.name}
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60 transition-transform group-hover/link:translate-x-0.5 group-hover/link:text-[var(--accent)] group-hover/link:opacity-100" />
                            {!reachable && <Badge tone="warn">No Power</Badge>}
                        </div>
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                            <span className="truncate">
                                {!reachable
                                    ? "Switched off or unreachable"
                                    : `${light.model ?? "Smart Light"}${colorTempK !== null && effectiveOn ? ` · ${Math.round(colorTempK)}K` : ""}`}
                            </span>
                            {wifiInfo && (
                                <span
                                    title={`Wi-Fi: ${wifiInfo.displayLabel}${wifiInfo.vlan ? ` (VLAN ${wifiInfo.vlan})` : ""}${wifiInfo.ip ? ` · ${wifiInfo.ip}` : ""}${wifiInfo.signalDbm !== null ? ` · ${wifiInfo.signalDbm} dBm` : ""}`}
                                    className={`inline-flex max-w-[116px] shrink-0 items-center gap-1 rounded-full border px-1.5 py-0.5 text-[10px] font-semibold ${
                                        wifiInfo.isIot
                                            ? "border-emerald-500/35 bg-emerald-500/12 text-emerald-400"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <Wifi className="h-2.5 w-2.5 shrink-0" />
                                    <span className="truncate">{wifiInfo.displayLabel}</span>
                                </span>
                            )}
                        </div>
                    </div>
                </Link>

                <div className="shrink-0">
                    <IosSwitch
                        size="sm"
                        checked={effectiveOn}
                        disabled={!reachable}
                        ariaLabel={`Toggle ${light.name}`}
                        onChange={(next) => {
                            if (!reachable) return;
                            setOptOn(next);
                            if (next && brightness === 0) setOptBri(100);
                            onCommand("switch.set_state", { on: next });
                        }}
                    />
                </div>
            </div>

            {/* Row 2: Assigned Family Pills + Compact Action Controls */}
            {(readAssignedUserIds(light).length > 0 ||
                onAssign ||
                onConfigure ||
                ((supportsColor || supportsCT) && reachable)) && (
                <div className="flex min-w-0 flex-wrap items-center justify-between gap-1.5">
                    <div className="min-w-0 flex-1">
                        <AssignedMembersPills resource={light} members={members} />
                    </div>
                    <div className="flex shrink-0 items-center gap-1.5">
                        {onAssign && (
                            <button
                                type="button"
                                onClick={onAssign}
                                title="Assign light to a family member"
                                aria-label={`Assign ${light.name} to a family member`}
                                className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border px-2 text-[11px] font-medium transition ${
                                    readAssignedUserIds(light).length > 0
                                        ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <UserCheck className="h-3.5 w-3.5" />
                                <span className="hidden xs:inline">Assign</span>
                            </button>
                        )}
                        {onConfigure && (
                            <button
                                type="button"
                                onClick={onConfigure}
                                title="Rename bulb, assign room, or view Apple Home bridge"
                                aria-label={`Configure ${light.name}`}
                                className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-2 text-[11px] font-medium text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                                <Pencil className="h-3.5 w-3.5" />
                                <span className="hidden xs:inline">Edit</span>
                            </button>
                        )}
                        {(supportsColor || supportsCT) && reachable && (
                            <button
                                type="button"
                                onClick={() => setExpandedColor((v) => !v)}
                                title="Color & white temperature controls"
                                aria-label={`Color controls for ${light.name}`}
                                className={`inline-flex h-8 cursor-pointer items-center gap-1 rounded-xl border px-2 text-[11px] font-medium transition ${
                                    expandedColor
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Palette className="h-3.5 w-3.5" />
                                <span className="hidden xs:inline">Color</span>
                            </button>
                        )}
                    </div>
                </div>
            )}

            {supportsDim && reachable && (
                <LuminousBrightnessBar
                    value={brightness}
                    isOn={effectiveOn}
                    label={light.name}
                    rgb={rgb}
                    compact
                    onCommit={(next) => {
                        setOptBri(next);
                        setOptOn(next > 0);
                        onCommand("light.set_brightness", { brightness: next });
                    }}
                />
            )}

            {expandedColor && reachable && (supportsColor || supportsCT) && (
                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                    {supportsColor && (
                        <>
                            <SpectrumColorBar
                                label={light.name}
                                onCommitHue={(hue) => {
                                    setOptOn(true);
                                    onCommand("light.set_color", { hue, saturation: 92 });
                                }}
                            />
                            <div className="grid grid-cols-4 gap-1.5">
                                {COLOR_SWATCHES.map((sw) => (
                                    <button
                                        key={sw.name}
                                        type="button"
                                        onClick={() => {
                                            setOptOn(true);
                                            onCommand("light.set_color", {
                                                hue: sw.hue,
                                                saturation: sw.sat,
                                            });
                                        }}
                                        className="flex min-h-[32px] cursor-pointer items-center justify-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-2 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <span
                                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                                            style={{ backgroundColor: sw.hex }}
                                        />
                                        <span className="truncate">{sw.name}</span>
                                    </button>
                                ))}
                            </div>
                        </>
                    )}
                    {supportsCT && (
                        <KelvinTempBar
                            currentK={colorTempK}
                            label={light.name}
                            onCommitK={(k) => {
                                setOptOn(true);
                                onCommand("light.set_color_temp", { color_temp_k: k });
                            }}
                        />
                    )}
                </div>
            )}
        </div>
    );
}

function RoomContainerCard({
    unified,
    index,
    reorderMode,
    compactAll = false,
    householdMembers,
    wifiMap,
    onCommand,
    onConfigureLight,
    onAssignLight,
}: {
    unified: UnifiedLightRoom;
    index: number;
    reorderMode: boolean;
    compactAll?: boolean;
    householdMembers: HouseholdMemberSummary[];
    wifiMap: UniFiClientWifiMap;
    onCommand: (resourceId: string, cmd: string, input: Record<string, unknown>) => void;
    onConfigureLight: (light: Resource) => void;
    onAssignLight: (light: Resource) => void;
}) {
    const room = unified.primaryRoom;
    const memberLights = unified.memberLights;
    const { ref, handleRef, isDragging } = useSortable({
        id: unified.id,
        index,
        group: "light-rooms",
        type: "light-room",
        transition: LIGHT_SORTABLE_TRANSITION,
    });

    const setCardRefs = useCallback(
        (node: HTMLElement | null) => {
            ref(node);
            if (reorderMode) {
                handleRef(node);
            }
        },
        [handleRef, ref, reorderMode],
    );

    const st = asState(room);
    const reachableMembers = memberLights.filter((l) => isLightReachable(l));
    const litMembers = reachableMembers.filter((l) => asBool(asState(l).on) === true);
    const litMemberCount = litMembers.length;
    const offlineMemberCount = memberLights.length - reachableMembers.length;
    const allMembersOffline = memberLights.length > 0 && offlineMemberCount === memberLights.length;

    // Derive authoritative room power & brightness across ALL merged member lamps (Hue + LIFX)
    const serverOn =
        memberLights.length > 0
            ? litMemberCount > 0
            : unified.rooms.some((rm) => asBool(asState(rm).on) === true);
    const serverBrightness =
        litMembers.length > 0
            ? Math.round(
                  litMembers.reduce((sum, l) => sum + (asNum(asState(l).brightness) ?? 100), 0) /
                      litMembers.length,
              )
            : (asNum(st.brightness) ?? (serverOn ? 100 : 0));
    const scenes = unified.scenes;
    const activeSceneName =
        unified.rooms
            .map((rm) => {
                const rmSt = asState(rm);
                const activeId = typeof rmSt.active_scene === "string" ? rmSt.active_scene : null;
                if (!activeId) return null;
                const rmScenes = Array.isArray(rmSt.scenes) ? (rmSt.scenes as HueScene[]) : [];
                return rmScenes.find((s) => s.id === activeId)?.name?.toLowerCase() ?? null;
            })
            .find((v) => v !== null) ?? null;
    const supportsCT =
        unified.rooms.some((rm) => hasCap(rm, "color_temp_control")) ||
        memberLights.some((l) => hasCap(l, "color_temp_control"));

    const serverBriRounded = Math.round(serverBrightness);
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2500);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBriRounded, 2500);
    const [selectedSceneKey, setOptSceneKey] = useOptimisticValue<string | null>(activeSceneName, 2500);
    const [lampsOverride, setLampsOverride] = useState<boolean | null>(null);
    const showLamps = lampsOverride ?? !compactAll;

    // Fan out room-level controls across ALL merged provider groups (e.g. Philips Hue + LIFX "Master")
    const dispatchToAllRooms = (cmd: string, input: Record<string, unknown>, requireCap?: string) => {
        const targets = requireCap ? unified.rooms.filter((rm) => hasCap(rm, requireCap)) : unified.rooms;
        for (const rm of targets) {
            onCommand(rm.id, cmd, input);
        }
    };

    // Derive room ambient glow from first lit color member light (or warm amber default)
    const activeColorMember =
        memberLights.find((l) => asBool(asState(l).on) === true && hasCap(l, "color_control")) ??
        memberLights.find((l) => hasCap(l, "color_control"));
    const rgb = activeColorMember
        ? resolveLightRgb(activeColorMember)
        : ([250, 189, 47] as [number, number, number]);
    const [r, g, b] = rgb;

    const effectiveRoomOn = allMembersOffline ? false : isOn;
    const glowOpacity = effectiveRoomOn ? Math.max(0.08, (brightness / 100) * 0.24) : 0;

    return (
        <section
            ref={setCardRefs}
            className={`group flex min-w-0 max-w-full flex-col gap-3.5 overflow-hidden rounded-[22px] border p-3.5 shadow-[var(--shadow-sm)] transition-[opacity,box-shadow,border-color] duration-150 sm:gap-4 sm:p-5 ${
                reorderMode ? "cursor-grab touch-none select-none active:cursor-grabbing" : ""
            } ${
                isDragging
                    ? "opacity-35 ring-2 ring-dashed ring-[var(--accent)]"
                    : reorderMode
                      ? "ring-2 ring-[var(--accent)]/55"
                      : ""
            }`}
            style={{
                ...(reorderMode ? { WebkitTouchCallout: "none" } : undefined),
                borderColor: effectiveRoomOn ? `rgba(${r},${g},${b},0.46)` : "var(--border-subtle)",
                background: effectiveRoomOn
                    ? `radial-gradient(ellipse at 16% 0%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 62%), var(--bg-surface)`
                    : "var(--bg-surface)",
            }}
        >
            {/* Room Header */}
            <div className="flex min-w-0 items-start justify-between gap-2.5 sm:gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-2.5 sm:gap-3">
                    {reorderMode ? (
                        <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]">
                            <GripVertical className="h-4 w-4" />
                        </div>
                    ) : (
                        <button
                            ref={handleRef}
                            type="button"
                            aria-label={`Drag to reorder ${room.name}`}
                            title="Drag to reorder"
                            className="hidden h-9 w-7 shrink-0 cursor-grab touch-none items-center justify-center rounded-xl text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:cursor-grabbing md:inline-flex"
                        >
                            <GripVertical className="h-4 w-4" />
                        </button>
                    )}
                    <Link
                        to="/resources/$resourceId"
                        params={{ resourceId: room.id }}
                        className={`group/room flex min-w-0 flex-1 items-center gap-2.5 focus:outline-none sm:gap-3 ${
                            reorderMode ? "pointer-events-none" : ""
                        }`}
                    >
                        <div
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition sm:h-12 sm:w-12"
                            style={
                                effectiveRoomOn
                                    ? {
                                          borderColor: `rgba(${r},${g},${b},0.55)`,
                                          backgroundColor: `rgba(${r},${g},${b},0.18)`,
                                          color: `rgb(${r},${g},${b})`,
                                          boxShadow: `0 0 24px rgba(${r},${g},${b},0.3)`,
                                      }
                                    : {
                                          borderColor: "var(--border-subtle)",
                                          backgroundColor: "var(--bg-subtle)",
                                          color: "var(--text-muted)",
                                      }
                            }
                        >
                            <Lightbulb className="h-5 w-5 sm:h-6 sm:w-6" />
                        </div>
                        <div className="min-w-0 flex-1">
                            <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                                <h2 className="truncate text-[17px] font-semibold text-[var(--text-primary)] transition-colors group-hover/room:text-[var(--accent)] sm:text-[18px]">
                                    {unified.name}
                                </h2>
                                {!reorderMode && (
                                    <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-55 transition-transform group-hover/room:translate-x-0.5 group-hover/room:text-[var(--accent)] group-hover/room:opacity-100" />
                                )}
                                <Badge tone={allMembersOffline ? "warn" : effectiveRoomOn ? "ok" : "neutral"}>
                                    {allMembersOffline
                                        ? "All Offline"
                                        : effectiveRoomOn
                                          ? `${brightness > 0 ? brightness : 100}%`
                                          : "Off"}
                                </Badge>
                            </div>
                            <div className="mt-0.5 truncate text-xs text-[var(--text-muted)]">
                                {memberLights.length > 0
                                    ? `${litMemberCount} of ${memberLights.length} lights on`
                                    : (room.model ?? "Light Room")}
                                {unified.providers.length > 1 ? ` · ${unified.providers.join(" + ")}` : ""}
                                {offlineMemberCount > 0 ? (
                                    <span className="text-amber-400"> · {offlineMemberCount} offline</span>
                                ) : null}
                            </div>
                            <div className="mt-1">
                                <AssignedMembersPills resource={room} members={householdMembers} />
                            </div>
                        </div>
                    </Link>
                </div>

                {reorderMode ? (
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] font-mono text-xs font-semibold text-[var(--text-secondary)]">
                        {index + 1}
                    </span>
                ) : (
                    <div className="flex shrink-0 items-center gap-1.5 sm:gap-2">
                        <button
                            type="button"
                            onClick={() => onAssignLight(room)}
                            title={`Assign ${unified.name} to family members`}
                            aria-label={`Assign ${unified.name} to family members`}
                            className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border transition ${
                                readAssignedUserIds(room).length > 0
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <UserCheck className="h-4 w-4" />
                        </button>
                        <IosSwitch
                            checked={effectiveRoomOn}
                            disabled={allMembersOffline}
                            ariaLabel={`Toggle ${unified.name}`}
                            onChange={(next) => {
                                if (allMembersOffline) return;
                                setOptOn(next);
                                if (next && brightness === 0) setOptBri(100);
                                dispatchToAllRooms("switch.set_state", { on: next });
                            }}
                        />
                    </div>
                )}
            </div>

            {!reorderMode && (
                <>
                    {/* Room Master Brightness Bar + 1-Tap Steps */}
                    {!allMembersOffline && (
                        <div className="min-w-0 space-y-2">
                            <LuminousBrightnessBar
                                value={brightness}
                                isOn={effectiveRoomOn}
                                label={unified.name}
                                rgb={rgb}
                                onCommit={(next) => {
                                    setOptBri(next);
                                    setOptOn(next > 0);
                                    dispatchToAllRooms("light.set_brightness", { brightness: next });
                                }}
                            />
                            <div className="grid grid-cols-4 gap-1.5">
                                {QUICK_BRIGHTNESS.map((pct) => (
                                    <button
                                        key={pct}
                                        type="button"
                                        onClick={() => {
                                            setOptBri(pct);
                                            setOptOn(true);
                                            dispatchToAllRooms("light.set_brightness", { brightness: pct });
                                        }}
                                        className={`min-h-[32px] min-w-0 cursor-pointer rounded-xl border font-mono text-[11px] font-semibold transition active:scale-95 ${
                                            isOn && Math.abs((brightness || 100) - pct) <= 4
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {pct}%
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Color Temp Quick Row (2x2 on narrow mobile, 4-across on sm+ — zero right-edge clipping) */}
                    {!allMembersOffline && supportsCT && (
                        <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                            {COLOR_TEMP_PRESETS.map((ct) => (
                                <button
                                    key={ct.k}
                                    type="button"
                                    onClick={() => {
                                        setOptOn(true);
                                        dispatchToAllRooms(
                                            "light.set_color_temp",
                                            { color_temp_k: ct.k },
                                            "color_temp_control",
                                        );
                                    }}
                                    className="flex min-h-[36px] min-w-0 cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <span
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: ct.swatch }}
                                    />
                                    <span className="truncate">{ct.label}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Room Scene Gallery with real palette swatches */}
                    {!allMembersOffline && scenes.length > 0 && (
                        <div className="min-w-0 space-y-2 border-t border-[var(--border-subtle)] pt-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                Scenes
                            </div>
                            <div className="flex flex-wrap gap-1.5 sm:gap-2">
                                {scenes.map((sc) => {
                                    const active = selectedSceneKey === sc.key;
                                    const palette = Array.isArray(sc.colors) ? sc.colors.slice(0, 3) : [];
                                    return (
                                        <button
                                            key={sc.key}
                                            type="button"
                                            onClick={() => {
                                                setOptOn(true);
                                                setOptSceneKey(sc.key);
                                                for (const t of sc.targets) {
                                                    onCommand(t.roomId, "scene.activate", {
                                                        scene_id: t.sceneId,
                                                    });
                                                }
                                            }}
                                            className={`inline-flex min-h-[36px] max-w-full cursor-pointer items-center gap-1.5 rounded-full border px-3 text-xs font-semibold transition active:scale-95 sm:min-h-[38px] sm:gap-2 sm:px-3.5 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {palette.length > 0 ? (
                                                <span className="flex shrink-0 -space-x-1">
                                                    {palette.map((hex, i) => (
                                                        <span
                                                            key={`${sc.key}-${i}`}
                                                            className="h-3 w-3 rounded-full border border-black/30"
                                                            style={{ backgroundColor: hex }}
                                                        />
                                                    ))}
                                                </span>
                                            ) : (
                                                <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                            )}
                                            <span className="truncate">{sc.name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Nested Member Lamps */}
                    {memberLights.length > 0 && (
                        <div className="min-w-0 space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                            <button
                                type="button"
                                onClick={() => setLampsOverride(!showLamps)}
                                className="flex w-full cursor-pointer items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                <span className="truncate">
                                    Lights in {unified.name} ({memberLights.length})
                                </span>
                                {showLamps ? (
                                    <ChevronUp className="h-3.5 w-3.5 shrink-0" />
                                ) : (
                                    <ChevronDown className="h-3.5 w-3.5 shrink-0" />
                                )}
                            </button>
                            {showLamps && (
                                <div className="grid min-w-0 gap-2.5 sm:grid-cols-2">
                                    {memberLights.map((light) => (
                                        <LampTile
                                            key={light.id}
                                            light={light}
                                            members={householdMembers}
                                            wifiInfo={
                                                isLifxLight(light)
                                                    ? resolveBulbWifiInfo(
                                                          {
                                                              metadata: (light.metadata ?? {}) as Record<
                                                                  string,
                                                                  unknown
                                                              >,
                                                              state: asState(light),
                                                          },
                                                          wifiMap,
                                                      )
                                                    : null
                                            }
                                            nested
                                            onAssign={() => onAssignLight(light)}
                                            onConfigure={
                                                canConfigureLight(light)
                                                    ? () => onConfigureLight(light)
                                                    : undefined
                                            }
                                            onCommand={(cmd, input) => onCommand(light.id, cmd, input)}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    )}
                </>
            )}
        </section>
    );
}

export function LightsPage() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 30_000,
    });
    const [assigningLight, setAssigningLight] = useState<Resource | null>(null);
    const [viewMode, setViewMode] = useState<"rooms" | "grid" | "on" | "adaptive" | "schedules">("rooms");
    const [selectedRoomKey, setSelectedRoomKey] = useState<string>("__all__");
    const [compactRooms, setCompactRooms] = useState(false);
    const [reorderMode, setReorderMode] = useState(false);
    const [masterBusy, setMasterBusy] = useState(false);
    const [lifxModalOpen, setLifxModalOpen] = useState(
        () => new URLSearchParams(window.location.search).get("setup") === "lifx",
    );
    const [lifxModalTab, setLifxModalTab] = useState<"scan" | "discover">("discover");
    const [editingLifxBulb, setEditingLifxBulb] = useState<Resource | null>(null);
    const [editingHueBulb, setEditingHueBulb] = useState<Resource | null>(null);

    const openAddLifx = (tab: "scan" | "discover" = "discover") => {
        setEditingLifxBulb(null);
        setLifxModalTab(tab);
        setLifxModalOpen(true);
    };

    const openEditLight = (light: Resource) => {
        if (isLifxLight(light)) {
            setEditingLifxBulb(light);
            setLifxModalOpen(true);
        } else if (isHueLight(light)) {
            setEditingHueBulb(light);
        }
    };

    const rawRooms = useMemo(
        () => resources.filter((r) => (r.kind as string) === "light_group"),
        [resources],
    );
    const {
        ordered: rooms,
        saveOrder,
        isSaving: isSavingOrder,
    } = useResourceOrder("light_room_order", rawRooms);
    const lights = resources.filter(
        (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
    );

    const lightsOnCount = lights.filter((l) => isLightReachable(l) && asBool(asState(l).on) === true).length;
    const offlineLightsCount = lights.filter((l) => !isLightReachable(l)).length;
    const allLightTargets = [...rooms, ...lights];
    const lightScheduleCount = automations.filter(
        (a) =>
            a.triggers.some((t) => t.type === "schedule") &&
            a.actions.some(
                (act) =>
                    act.type === "invoke_command" &&
                    (act.command_name.startsWith("light.") ||
                        act.command_name === "scene.activate" ||
                        act.command_name === "switch.set_state"),
            ),
    ).length;

    const wifiMap = useMemo(() => extractUniFiClientWifiMap(resources), [resources]);

    // Merge same-name LightGroups across brands (e.g. Philips Hue "Master" + LIFX "Master")
    // into a single unified Room card with combined member lamps and cross-brand control fan-out.
    // Also prevents ghost duplicate room placements when a bulb moves rooms or is cleared to No Room.
    const { unifiedRooms, unassignedLights } = useMemo(() => {
        const assignedLightIds = new Set<string>();
        const roomAssignedLightIds = new Set<string>();
        const groupedByName = new Map<string, Resource[]>();
        for (const room of rooms) {
            const key = room.name.trim().toLowerCase() || room.id;
            const list = groupedByName.get(key) ?? [];
            list.push(room);
            groupedByName.set(key, list);
        }

        const merged: UnifiedLightRoom[] = [];
        for (const [key, groupRooms] of groupedByName.entries()) {
            const primaryRoom = groupRooms[0];
            if (!primaryRoom) continue;

            const isZoneGroup = groupRooms.every((rm) => {
                const rmMeta = (rm.metadata ?? {}) as Record<string, unknown>;
                const rmSt = asState(rm);
                return rmMeta.hue_group_kind === "zone" || rmSt.group_kind === "zone";
            });

            const memberList: Resource[] = [];
            const seenMemberIds = new Set<string>();
            for (const rm of groupRooms) {
                const meta = (rm.metadata ?? {}) as Record<string, unknown>;
                const extIds = Array.isArray(meta.member_light_external_ids)
                    ? (meta.member_light_external_ids as string[])
                    : [];
                const rmNameKey = rm.name.trim().toLowerCase();
                const rmMembers = lights.filter((l) => {
                    if (l.integration_instance_id !== rm.integration_instance_id) return false;
                    if (!extIds.includes(l.external_id)) return false;
                    if (isZoneGroup) return true;
                    const lMeta = (l.metadata ?? {}) as Record<string, unknown>;
                    if (lMeta.sentinel_room_cleared === true) return false;
                    // If the light carries an authoritative room name, ensure it matches this room
                    const authRoom =
                        typeof lMeta.lifx_room === "string"
                            ? lMeta.lifx_room.trim().toLowerCase()
                            : typeof lMeta.hue_room === "string"
                              ? lMeta.hue_room.trim().toLowerCase()
                              : "";
                    if (authRoom && authRoom !== rmNameKey) return false;
                    // A bulb belongs to at most one Room (Zones may still overlay)
                    return !roomAssignedLightIds.has(l.id);
                });
                for (const m of rmMembers) {
                    if (!seenMemberIds.has(m.id)) {
                        seenMemberIds.add(m.id);
                        assignedLightIds.add(m.id);
                        if (!isZoneGroup) {
                            roomAssignedLightIds.add(m.id);
                        }
                        memberList.push(m);
                    }
                }
            }

            // Hide empty Hue / LIFX rooms (e.g. after moving or removing the last bulb)
            const allHueOrLifx = groupRooms.every(
                (rm) => providerBrandLabel(rm) === "Hue" || providerBrandLabel(rm) === "LIFX",
            );
            if (allHueOrLifx && memberList.length === 0) {
                continue;
            }

            const providerSet = new Set<string>();
            for (const rm of groupRooms) {
                providerSet.add(providerBrandLabel(rm));
            }

            const sceneMap = new Map<string, MergedRoomScene>();
            for (const rm of groupRooms) {
                const rmSt = asState(rm);
                const rmScenes = Array.isArray(rmSt.scenes) ? (rmSt.scenes as HueScene[]) : [];
                for (const sc of rmScenes) {
                    const skey = sc.name.trim().toLowerCase();
                    if (!skey) continue;
                    const existing = sceneMap.get(skey);
                    if (existing) {
                        existing.targets.push({ roomId: rm.id, sceneId: sc.id });
                        if ((!existing.colors || existing.colors.length === 0) && sc.colors?.length) {
                            existing.colors = sc.colors;
                        }
                    } else {
                        sceneMap.set(skey, {
                            key: skey,
                            name: sc.name,
                            colors: sc.colors,
                            targets: [{ roomId: rm.id, sceneId: sc.id }],
                        });
                    }
                }
            }

            merged.push({
                id: primaryRoom.id,
                key,
                name: primaryRoom.name,
                primaryRoom,
                rooms: groupRooms,
                memberLights: memberList,
                providers: Array.from(providerSet),
                scenes: Array.from(sceneMap.values()),
            });
        }

        const unassigned = lights.filter((l) => !assignedLightIds.has(l.id));
        return { unifiedRooms: merged, unassignedLights: unassigned };
    }, [rooms, lights]);

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            await qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                applyOptimisticLightCommand(old, {
                    command_name: req.command_name,
                    resource_id: req.resource_id,
                    input: (req.input ?? {}) as Record<string, unknown>,
                }),
            );
            return { previous };
        },
        onError: (err, _req, ctx) => {
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
            toast.err(err instanceof Error ? err.message : "Light command failed");
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const dispatch = (resourceId: string, command_name: string, input: Record<string, unknown>) => {
        cmdMut.mutate({ command_name, resource_id: resourceId, input });
    };

    const setAllLights = async (on: boolean) => {
        setMasterBusy(true);
        const reachableRoomIds = unifiedRooms
            .filter((u) => u.memberLights.length === 0 || u.memberLights.some((m) => isLightReachable(m)))
            .flatMap((u) => u.rooms);
        const reachableUnassigned = unassignedLights.filter((l) => isLightReachable(l));
        const reachableLights = lights.filter((l) => isLightReachable(l));
        const targets =
            unifiedRooms.length > 0 ? [...reachableRoomIds, ...reachableUnassigned] : reachableLights;
        if (targets.length === 0) {
            toast.info("All lights are currently unreachable (no power)");
            setMasterBusy(false);
            return;
        }
        await Promise.allSettled(
            targets.map((r) =>
                api.executeCommand({
                    command_name: "switch.set_state",
                    resource_id: r.id,
                    input: { on },
                }),
            ),
        );
        void qc.invalidateQueries({ queryKey: ["resources"] });
        setMasterBusy(false);
    };

    const setCozyEvening = async () => {
        setMasterBusy(true);
        const reachableLights = lights.filter((l) => isLightReachable(l));
        if (reachableLights.length === 0) {
            toast.info("All lights are currently unreachable (no power)");
            setMasterBusy(false);
            return;
        }
        await Promise.allSettled(
            reachableLights.map((l) => {
                if (hasCap(l, "color_temp_control")) {
                    return api.executeCommand({
                        command_name: "light.set_color_temp",
                        resource_id: l.id,
                        input: { color_temp_k: 2400, brightness: 45 },
                    });
                }
                return api.executeCommand({
                    command_name: "light.set_brightness",
                    resource_id: l.id,
                    input: { brightness: 40 },
                });
            }),
        );
        void qc.invalidateQueries({ queryKey: ["resources"] });
        setMasterBusy(false);
    };

    const litLights = lights.filter((l) => isLightReachable(l) && asBool(asState(l).on) === true);

    const activeRoomFilter =
        selectedRoomKey === "__all__" ||
        (selectedRoomKey === "__other__" && unassignedLights.length > 0) ||
        unifiedRooms.some((r) => r.key === selectedRoomKey)
            ? selectedRoomKey
            : "__all__";
    const visibleRooms =
        activeRoomFilter === "__all__"
            ? unifiedRooms
            : activeRoomFilter === "__other__"
              ? []
              : unifiedRooms.filter((r) => r.key === activeRoomFilter);
    const showUnassignedInRooms =
        unassignedLights.length > 0 && (activeRoomFilter === "__all__" || activeRoomFilter === "__other__");

    return (
        <div className="w-full min-w-0 max-w-full space-y-4 overflow-x-hidden sm:space-y-5">
            {/* Calm, Human Header */}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 sm:gap-3">
                <div className="min-w-0">
                    <h1 className="hidden text-2xl font-bold tracking-tight text-[var(--text-primary)] md:block sm:text-[28px]">
                        Lights
                    </h1>
                    {lights.length > 0 && (
                        <p className="text-[13.5px] text-[var(--text-muted)] md:mt-0.5 md:text-xs">
                            {lightsOnCount} of {lights.length} on
                            {offlineLightsCount > 0 ? (
                                <span className="text-[var(--status-warn)]">
                                    {" "}
                                    · {offlineLightsCount} off at switch
                                </span>
                            ) : null}
                        </p>
                    )}
                </div>

                {/* Quick Whole-Home Light Actions + LIFX Setup (contained horizontal scroll on mobile) */}
                <div className="no-scrollbar flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto pb-0.5">
                    <button
                        type="button"
                        onClick={() => openAddLifx("discover")}
                        className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/35 px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/55"
                    >
                        <QrCode className="h-3.5 w-3.5" /> Add LIFX
                    </button>
                    {(rooms.length > 0 || lights.length > 0) && (
                        <>
                            <button
                                type="button"
                                disabled={masterBusy}
                                onClick={() => void setAllLights(true)}
                                className="sentinel-btn sentinel-btn-primary inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--accent-fg)] disabled:opacity-50"
                            >
                                <Sun className="h-3.5 w-3.5" /> All On
                            </button>
                            <button
                                type="button"
                                disabled={masterBusy}
                                onClick={() => void setAllLights(false)}
                                className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                            >
                                <MoonStar className="h-3.5 w-3.5" /> All Off
                            </button>
                            <button
                                type="button"
                                disabled={masterBusy}
                                onClick={() => void setCozyEvening()}
                                className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                            >
                                <Flame className="h-3.5 w-3.5 text-[var(--accent)]" /> Cozy
                            </button>
                        </>
                    )}
                </div>
            </div>

            {/* 1-Tap Unified Cross-Brand Scenes Bar */}
            <UnifiedScenesStrip />

            {/* Scrollable Segmented View Control (zero overlap on mobile) */}
            {(rooms.length > 0 || lights.length > 0) && (
                <div className="flex items-center justify-between gap-2">
                    <SegmentedControl
                        ariaLabel="Lights view"
                        value={viewMode}
                        onChange={setViewMode}
                        tone="accent"
                        scrollable
                        className="min-w-0 flex-1 sm:flex-none"
                        options={[
                            { value: "rooms", label: "Rooms" },
                            { value: "grid", label: "Lamps" },
                            { value: "on", label: `On (${lightsOnCount})` },
                            { value: "adaptive", label: "Circadian & Scenes" },
                            {
                                value: "schedules",
                                label: lightScheduleCount > 0 ? `Timers (${lightScheduleCount})` : "Timers",
                            },
                        ]}
                    />

                    {viewMode === "rooms" && unifiedRooms.length > 1 && (
                        <div className="flex shrink-0 items-center gap-1">
                            {activeRoomFilter === "__all__" && !reorderMode && (
                                <Button
                                    size="sm"
                                    variant={compactRooms ? "secondary" : "ghost"}
                                    onClick={() => {
                                        hapticTap("light");
                                        setCompactRooms((v) => !v);
                                    }}
                                >
                                    <span>{compactRooms ? "Expand" : "Compact"}</span>
                                </Button>
                            )}
                            <Button
                                size="sm"
                                variant={reorderMode ? "primary" : "ghost"}
                                onClick={() => setReorderMode((v) => !v)}
                            >
                                {reorderMode ? (
                                    <>
                                        <Check className="h-3.5 w-3.5" />
                                        <span>{isSavingOrder ? "Saving…" : "Done"}</span>
                                    </>
                                ) : (
                                    <>
                                        <ArrowUpDown className="h-3.5 w-3.5" />
                                        <span className="hidden sm:inline">Reorder</span>
                                    </>
                                )}
                            </Button>
                        </div>
                    )}
                </div>
            )}

            {/* Sticky 1-Tap Room Selector Strip (instant room jump — zero endless scrolling) */}
            {viewMode === "rooms" &&
                (unifiedRooms.length > 1 || unassignedLights.length > 0) &&
                !reorderMode && (
                    <div className="no-scrollbar -mx-1 flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setSelectedRoomKey("__all__");
                            }}
                            className={`inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition active:scale-95 ${
                                activeRoomFilter === "__all__"
                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <span>All Rooms</span>
                            <span
                                className={`rounded-full px-1.5 py-0.5 font-mono text-[10px] ${
                                    activeRoomFilter === "__all__"
                                        ? "bg-black/20 text-current"
                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                }`}
                            >
                                {unifiedRooms.length}
                            </span>
                        </button>
                        {unifiedRooms.map((u) => {
                            const active = activeRoomFilter === u.key;
                            const litCount = u.memberLights.filter(
                                (l) => isLightReachable(l) && asBool(asState(l).on) === true,
                            ).length;
                            return (
                                <button
                                    key={u.key}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setSelectedRoomKey(active ? "__all__" : u.key);
                                    }}
                                    className={`inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition active:scale-95 ${
                                        active
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span
                                        className={`h-2 w-2 shrink-0 rounded-full ${
                                            litCount > 0
                                                ? active
                                                    ? "bg-white"
                                                    : "bg-[var(--accent)] shadow-[0_0_8px_var(--accent)]"
                                                : "bg-[var(--text-muted)]/40"
                                        }`}
                                    />
                                    <span>{u.name}</span>
                                    <span
                                        className={`font-mono text-[10px] ${
                                            active ? "opacity-85" : "text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {litCount > 0
                                            ? `${litCount}/${u.memberLights.length}`
                                            : u.memberLights.length}
                                    </span>
                                </button>
                            );
                        })}
                        {unassignedLights.length > 0 && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setSelectedRoomKey(
                                        activeRoomFilter === "__other__" ? "__all__" : "__other__",
                                    );
                                }}
                                className={`inline-flex min-h-[36px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3.5 text-xs font-semibold whitespace-nowrap transition active:scale-95 ${
                                    activeRoomFilter === "__other__"
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <span>Other</span>
                                <span className="font-mono text-[10px] opacity-80">
                                    {unassignedLights.length}
                                </span>
                            </button>
                        )}
                    </div>
                )}

            {rooms.length === 0 && lights.length === 0 ? (
                <EmptyState
                    title="No lights connected yet"
                    description="Scan a LIFX Matter QR code to add local Wi-Fi bulbs, or pair a Philips Hue Bridge in Integrations."
                    action={
                        <div className="flex flex-wrap items-center justify-center gap-2">
                            <Button variant="primary" onClick={() => openAddLifx("scan")}>
                                <QrCode className="h-4 w-4" /> Scan LIFX QR &amp; Discover
                            </Button>
                            <Link to="/integrations">
                                <Button variant="secondary">Open Integrations →</Button>
                            </Link>
                        </div>
                    }
                />
            ) : viewMode === "adaptive" ? (
                <AdaptiveAndScenesPanel allResources={resources} lights={lights} />
            ) : viewMode === "schedules" ? (
                <DeviceSchedulePanel domain="lights" targets={allLightTargets} />
            ) : viewMode === "rooms" ? (
                <div className="space-y-5">
                    <DragDropProvider
                        sensors={LIGHT_DND_SENSORS}
                        onDragEnd={(event) => {
                            if (event.canceled || !isSortableOperation(event.operation)) {
                                return;
                            }
                            const currentIds = unifiedRooms.map((r) => r.id);
                            const nextIds = move(currentIds, event);
                            const changed =
                                nextIds.length === currentIds.length &&
                                nextIds.some((id, idx) => id !== currentIds[idx]);
                            if (changed) {
                                saveOrder(nextIds);
                                toast.ok("Room order saved");
                            }
                        }}
                    >
                        <div
                            className={`grid min-w-0 gap-4 ${
                                visibleRooms.length === 1 ? "grid-cols-1" : "lg:grid-cols-2"
                            }`}
                        >
                            {visibleRooms.map((unified, index) => (
                                <RoomContainerCard
                                    key={unified.key}
                                    unified={unified}
                                    index={index}
                                    reorderMode={reorderMode}
                                    compactAll={activeRoomFilter === "__all__" && compactRooms}
                                    householdMembers={householdMembers}
                                    wifiMap={wifiMap}
                                    onCommand={dispatch}
                                    onConfigureLight={openEditLight}
                                    onAssignLight={setAssigningLight}
                                />
                            ))}
                        </div>
                        <DragOverlay dropAnimation={LIGHT_DROP_ANIMATION}>
                            {(source) => {
                                const dragged = unifiedRooms.find((r) => r.id === String(source.id));
                                if (!dragged) return null;
                                return (
                                    <div className="pointer-events-none flex items-center gap-3 rounded-2xl border border-[var(--accent)] bg-[var(--bg-elevated)] px-4 py-3 shadow-[var(--shadow-md)]">
                                        <GripVertical className="h-4 w-4 text-[var(--accent)]" />
                                        <Lightbulb className="h-4 w-4 text-[var(--accent)]" />
                                        <span className="text-sm font-semibold text-[var(--text-primary)]">
                                            {dragged.name}
                                        </span>
                                    </div>
                                );
                            }}
                        </DragOverlay>
                    </DragDropProvider>

                    {showUnassignedInRooms && (
                        <div className="space-y-3">
                            <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Other Lights ({unassignedLights.length})
                            </h2>
                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                {unassignedLights.map((light) => (
                                    <LampTile
                                        key={light.id}
                                        light={light}
                                        members={householdMembers}
                                        wifiInfo={
                                            isLifxLight(light)
                                                ? resolveBulbWifiInfo(
                                                      {
                                                          metadata: (light.metadata ?? {}) as Record<
                                                              string,
                                                              unknown
                                                          >,
                                                          state: asState(light),
                                                      },
                                                      wifiMap,
                                                  )
                                                : null
                                        }
                                        onAssign={() => setAssigningLight(light)}
                                        onConfigure={
                                            canConfigureLight(light) ? () => openEditLight(light) : undefined
                                        }
                                        onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                                    />
                                ))}
                            </div>
                        </div>
                    )}
                </div>
            ) : viewMode === "on" ? (
                litLights.length === 0 ? (
                    <EmptyState
                        title="All lights are off"
                        description="Tap All On above or switch to Rooms to illuminate a room."
                    />
                ) : (
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {litLights.map((light) => (
                            <LampTile
                                key={light.id}
                                light={light}
                                members={householdMembers}
                                wifiInfo={
                                    isLifxLight(light)
                                        ? resolveBulbWifiInfo(
                                              {
                                                  metadata: (light.metadata ?? {}) as Record<string, unknown>,
                                                  state: asState(light),
                                              },
                                              wifiMap,
                                          )
                                        : null
                                }
                                onAssign={() => setAssigningLight(light)}
                                onConfigure={
                                    canConfigureLight(light) ? () => openEditLight(light) : undefined
                                }
                                onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                            />
                        ))}
                    </div>
                )
            ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {lights.map((light) => (
                        <LampTile
                            key={light.id}
                            light={light}
                            members={householdMembers}
                            wifiInfo={
                                isLifxLight(light)
                                    ? resolveBulbWifiInfo(
                                          {
                                              metadata: (light.metadata ?? {}) as Record<string, unknown>,
                                              state: asState(light),
                                          },
                                          wifiMap,
                                      )
                                    : null
                            }
                            onAssign={() => setAssigningLight(light)}
                            onConfigure={canConfigureLight(light) ? () => openEditLight(light) : undefined}
                            onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                        />
                    ))}
                </div>
            )}

            {lifxModalOpen && (
                <LifxSetupModal
                    key={editingLifxBulb?.id ?? lifxModalTab}
                    open={lifxModalOpen}
                    onOpenChange={(next) => {
                        setLifxModalOpen(next);
                        if (!next) setEditingLifxBulb(null);
                    }}
                    existingRooms={unifiedRooms.map((r) => r.name)}
                    initialBulb={editingLifxBulb}
                    currentRoom={
                        editingLifxBulb
                            ? (unifiedRooms.find((u) =>
                                  u.memberLights.some((m) => m.id === editingLifxBulb.id),
                              )?.name ?? "")
                            : ""
                    }
                    initialTab={lifxModalTab}
                />
            )}

            {editingHueBulb && (
                <HueLightEditModal
                    key={editingHueBulb.id}
                    light={editingHueBulb}
                    currentRoom={
                        unifiedRooms.find((u) => u.memberLights.some((m) => m.id === editingHueBulb.id))
                            ?.name ?? ""
                    }
                    existingRooms={unifiedRooms.map((r) => r.name)}
                    onClose={() => setEditingHueBulb(null)}
                />
            )}

            <DeviceAssignmentModal resource={assigningLight} onClose={() => setAssigningLight(null)} />
        </div>
    );
}
