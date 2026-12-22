import { memo, useCallback, useMemo, useState } from "react";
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
    Plus,
    QrCode,
    Sparkles,
    Sun,
    UserCheck,
    Wifi,
    WifiOff,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    type HouseholdMemberSummary,
    type IntegrationDescriptor,
    type Resource,
} from "../api/client";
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
    resolveLightRoomName,
    supportsCommand,
    type HueScene,
} from "../components/LightControls";
import { GoveeSetupModal } from "../components/GoveeSetupModal";
import { HueLightEditModal } from "../components/HueLightEditModal";
import { LifxSetupModal } from "../components/LifxSetupModal";
import { MatterCommissionModal } from "../components/MatterCommissionModal";
import { RoomPresetModal } from "../components/RoomPresetModal";
import { Button, EmptyState, IosSwitch, SegmentedControl } from "../components/ui";
import {
    buildLanClientWifiMap,
    resolveBulbWifiInfo,
    type BulbWifiInfo,
    type UniFiClientWifiMap,
} from "../lib/lightNetwork";
import {
    buildRoomPresetCommands,
    presetOrbBackground,
    useCustomLightPresets,
    type CustomLightPreset,
} from "../lib/lightPresets";

function hasWifiCapableLight(light: Resource, descriptor?: IntegrationDescriptor | null): boolean {
    if (descriptor?.setup_flows?.some((fl) => fl.flow_type === "wifi_migrate")) {
        return true;
    }
    const st = asState(light);
    const meta = (light.metadata ?? {}) as Record<string, unknown>;
    return (
        typeof st.ip === "string" ||
        typeof meta.serial === "string" ||
        typeof meta.mac === "string" ||
        typeof meta.wifi_ssid === "string"
    );
}

function canConfigureLight(light: Resource, descriptor?: IntegrationDescriptor | null): boolean {
    return (
        supportsCommand(light, "light.set_label", descriptor) ||
        supportsCommand(light, "light.set_room", descriptor) ||
        supportsCommand(light, "light.identify", descriptor)
    );
}
import { useResourceOrder } from "../hooks/useCameraOrder";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { recordTouchTapStart, shouldSuppressTouchClick, trackTouchTapMove } from "../lib/touchScrollGuard";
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
    return r.manufacturer?.trim() || "Smart";
}

const LampTile = memo(function LampTile({
    light,
    members = [],
    wifiInfo = null,
    onCommand,
    onConfigure,
    onAssign,
}: {
    light: Resource;
    members?: HouseholdMemberSummary[];
    wifiInfo?: BulbWifiInfo | null;
    onCommand: (cmd: string, input: Record<string, unknown>) => void;
    onConfigure?: () => void;
    onAssign?: () => void;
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
    const [expandedColor, setExpandedColor] = useState(false);

    const effectiveOn = reachable && isOn;
    const rgb = resolveLightRgb(light);
    const [r, g, b] = rgb;
    const glowOpacity = effectiveOn ? Math.max(0.1, (brightness / 100) * 0.24) : 0;
    const assignedCount = readAssignedUserIds(light).length;

    const handleToggle = (next: boolean) => {
        hapticTap("light");
        setOptOn(next);
        if (next && brightness === 0) setOptBri(100);
        onCommand("switch.set_state", { on: next });
    };

    const statusSummary = !reachable
        ? "Offline · tap to retry"
        : effectiveOn
          ? [
                supportsDim ? `${brightness || 100}%` : "On",
                colorTempK !== null && st.color_mode !== "hs" ? `${Math.round(colorTempK)}K` : null,
            ]
                .filter(Boolean)
                .join(" · ")
          : "Off";

    return (
        <div
            className={`flex min-w-0 max-w-full flex-col justify-between gap-2.5 overflow-hidden rounded-2xl border p-3 transition-all duration-200 sm:p-3.5 ${
                !reachable ? "border-dashed opacity-75" : ""
            }`}
            style={{
                borderColor: !reachable
                    ? "rgba(245,158,11,0.35)"
                    : effectiveOn
                      ? `rgba(${r},${g},${b},0.46)`
                      : "var(--border-subtle)",
                background: effectiveOn
                    ? `radial-gradient(ellipse at 12% 0%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 72%), var(--bg-canvas)`
                    : "var(--bg-canvas)",
            }}
        >
            {/* Row 1: Interactive Orb + Name + Master Switch */}
            <div className="flex min-w-0 items-center justify-between gap-2.5">
                <div className="flex min-w-0 flex-1 items-center gap-2.5">
                    <button
                        type="button"
                        onPointerDown={recordTouchTapStart}
                        onPointerMove={trackTouchTapMove}
                        onClick={(e) => {
                            if (shouldSuppressTouchClick(e)) return;
                            handleToggle(!effectiveOn);
                        }}
                        aria-label={effectiveOn ? `Turn off ${light.name}` : `Turn on ${light.name}`}
                        className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-2xl border transition active:scale-95"
                        style={
                            !reachable
                                ? {
                                      borderColor: "color-mix(in srgb, var(--status-warn) 35%, transparent)",
                                      backgroundColor: "var(--status-warn-bg)",
                                      color: "var(--status-warn)",
                                  }
                                : effectiveOn
                                  ? {
                                        borderColor: `rgba(${r},${g},${b},0.6)`,
                                        backgroundColor: `rgba(${r},${g},${b},0.22)`,
                                        color: `rgb(${r},${g},${b})`,
                                        boxShadow: `0 0 20px rgba(${r},${g},${b},0.32)`,
                                    }
                                  : {
                                        borderColor: "var(--border-subtle)",
                                        backgroundColor: "var(--bg-subtle)",
                                        color: "var(--text-muted)",
                                    }
                        }
                    >
                        {reachable ? <Lamp className="h-4.5 w-4.5" /> : <WifiOff className="h-4 w-4" />}
                    </button>

                    <Link
                        to="/resources/$resourceId"
                        params={{ resourceId: light.id }}
                        onPointerDown={recordTouchTapStart}
                        onPointerMove={trackTouchTapMove}
                        onClick={(e) => {
                            if (shouldSuppressTouchClick(e)) {
                                e.preventDefault();
                            }
                        }}
                        className="group/link min-w-0 flex-1 focus:outline-none"
                    >
                        <div className="flex min-w-0 items-center gap-1">
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)] transition-colors group-hover/link:text-[var(--accent)]">
                                {light.name}
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-50 transition-transform group-hover/link:translate-x-0.5 group-hover/link:text-[var(--accent)] group-hover/link:opacity-100" />
                        </div>
                        <div className="mt-0.5 flex min-w-0 items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span
                                className={`truncate font-medium ${
                                    !reachable
                                        ? "text-[var(--status-warn)]"
                                        : effectiveOn
                                          ? "text-[var(--text-secondary)]"
                                          : ""
                                }`}
                            >
                                {statusSummary}
                            </span>
                            {wifiInfo && (
                                <span
                                    title={`Wi-Fi: ${wifiInfo.displayLabel}${wifiInfo.vlan ? ` (VLAN ${wifiInfo.vlan})` : ""}${wifiInfo.ip ? ` · ${wifiInfo.ip}` : ""}`}
                                    className={`inline-flex max-w-[96px] shrink-0 items-center gap-0.5 rounded-full border px-1.5 py-0.5 text-[9.5px] font-semibold ${
                                        wifiInfo.isIot
                                            ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <Wifi className="h-2.5 w-2.5 shrink-0" />
                                    <span className="truncate">{wifiInfo.displayLabel}</span>
                                </span>
                            )}
                        </div>
                    </Link>
                </div>

                <div className="shrink-0">
                    <IosSwitch
                        size="sm"
                        checked={effectiveOn}
                        ariaLabel={`Toggle ${light.name}`}
                        onChange={handleToggle}
                    />
                </div>
            </div>

            {/* Row 2: Luminous Brightness Bar */}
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

            {/* Row 3: Minimal Action Footer */}
            {(assignedCount > 0 ||
                onAssign ||
                onConfigure ||
                ((supportsColor || supportsCT) && reachable)) && (
                <div className="flex min-w-0 items-center justify-between gap-2 pt-0.5">
                    <div className="min-w-0 flex-1">
                        {assignedCount > 0 ? (
                            <AssignedMembersPills resource={light} members={members} />
                        ) : (
                            <span className="truncate text-[10.5px] text-[var(--text-muted)]">
                                {providerBrandLabel(light)}
                            </span>
                        )}
                    </div>
                    <div className="flex shrink-0 items-center gap-1">
                        {(supportsColor || supportsCT) && reachable && (
                            <button
                                type="button"
                                onClick={() => setExpandedColor((v) => !v)}
                                title="Color & white temperature"
                                aria-label={`Color controls for ${light.name}`}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-[11px] font-medium transition active:scale-95 ${
                                    expandedColor
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <Palette className="h-3 w-3" />
                                <span>Color</span>
                            </button>
                        )}
                        {onConfigure && (
                            <button
                                type="button"
                                onClick={onConfigure}
                                title="Edit name, room, or Wi-Fi"
                                aria-label={`Configure ${light.name}`}
                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <Pencil className="h-3 w-3" />
                            </button>
                        )}
                        {onAssign && (
                            <button
                                type="button"
                                onClick={onAssign}
                                title="Assign to a family member"
                                aria-label={`Assign ${light.name} to a family member`}
                                className={`flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border transition active:scale-95 ${
                                    assignedCount > 0
                                        ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                        : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                <UserCheck className="h-3 w-3" />
                            </button>
                        )}
                    </div>
                </div>
            )}

            {/* Expandable Inline Color & White Studio */}
            {expandedColor && reachable && (supportsColor || supportsCT) && (
                <div className="space-y-3 border-t border-[var(--border-subtle)]/70 pt-3">
                    {supportsColor && (
                        <>
                            <SpectrumColorBar
                                label={light.name}
                                onCommitHue={(hue) => {
                                    setOptOn(true);
                                    onCommand("light.set_color", { hue, saturation: 92 });
                                }}
                            />
                            <div className="flex flex-wrap items-center justify-between gap-1.5">
                                {COLOR_SWATCHES.map((sw) => (
                                    <button
                                        key={sw.name}
                                        type="button"
                                        title={sw.name}
                                        aria-label={`Set ${light.name} to ${sw.name}`}
                                        onClick={() => {
                                            hapticTap("light");
                                            setOptOn(true);
                                            onCommand("light.set_color", {
                                                hue: sw.hue,
                                                saturation: sw.sat,
                                            });
                                        }}
                                        className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/20 shadow-sm transition hover:scale-110 active:scale-95"
                                        style={{ backgroundColor: sw.hex }}
                                    />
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
});

const RoomContainerCard = memo(function RoomContainerCard({
    unified,
    index,
    reorderMode,
    defaultExpanded = false,
    householdMembers,
    wifiMap,
    descriptorByInstance,
    customPresets,
    onCommand,
    onApplyCustomPreset,
    onSavePresetFromRoom,
    onConfigureLight,
    onAssignLight,
}: {
    unified: UnifiedLightRoom;
    index: number;
    reorderMode: boolean;
    defaultExpanded?: boolean;
    householdMembers: HouseholdMemberSummary[];
    wifiMap: UniFiClientWifiMap;
    descriptorByInstance: Map<string, IntegrationDescriptor>;
    customPresets: CustomLightPreset[];
    onCommand: (resourceId: string, cmd: string, input: Record<string, unknown>) => void;
    onApplyCustomPreset: (preset: CustomLightPreset, unified: UnifiedLightRoom) => void;
    onSavePresetFromRoom: (unified: UnifiedLightRoom) => void;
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
    const supportsColor =
        unified.rooms.some((rm) => hasCap(rm, "color_control")) ||
        memberLights.some((l) => hasCap(l, "color_control"));

    const serverBriRounded = Math.round(serverBrightness);
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2500);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBriRounded, 2500);
    const [selectedSceneKey, setOptSceneKey] = useOptimisticValue<string | null>(activeSceneName, 2500);
    const [lampsOverride, setLampsOverride] = useState<boolean | null>(null);
    const [showToneDrawer, setShowToneDrawer] = useState(false);
    const showLamps = lampsOverride ?? defaultExpanded;

    const dispatchToAllRooms = (cmd: string, input: Record<string, unknown>, requireCap?: string) => {
        const targets = requireCap ? unified.rooms.filter((rm) => hasCap(rm, requireCap)) : unified.rooms;
        const coveredLightIds = new Set<string>();
        for (const rm of targets) {
            onCommand(rm.id, cmd, input);
            const rmMeta = (rm.metadata ?? {}) as Record<string, unknown>;
            const extIds = Array.isArray(rmMeta.member_light_external_ids)
                ? (rmMeta.member_light_external_ids as string[])
                : [];
            for (const m of memberLights) {
                if (
                    m.integration_instance_id === rm.integration_instance_id &&
                    extIds.includes(m.external_id)
                ) {
                    coveredLightIds.add(m.id);
                }
            }
        }
        // Also dispatch directly to any member light merged into this room by `room_name`
        // (e.g. mixed Hue + LIFX/Matter room or a newly assigned room before its LightGroup syncs).
        for (const m of memberLights) {
            if (coveredLightIds.has(m.id)) continue;
            if (requireCap && !hasCap(m, requireCap)) continue;
            onCommand(m.id, cmd, input);
        }
    };

    const handleRoomToggle = (next: boolean) => {
        hapticTap("light");
        setOptOn(next);
        if (next && brightness === 0) setOptBri(100);
        dispatchToAllRooms("switch.set_state", { on: next });
    };

    // Derive room ambient glow from first lit color/temp member light
    const activeColorMember =
        litMembers.find((l) => hasCap(l, "color_control")) ??
        litMembers[0] ??
        memberLights.find((l) => hasCap(l, "color_control")) ??
        memberLights[0];
    const rgb = activeColorMember
        ? resolveLightRgb(activeColorMember)
        : ([250, 189, 47] as [number, number, number]);
    const [r, g, b] = rgb;

    const effectiveRoomOn = allMembersOffline ? false : isOn;
    const glowOpacity = effectiveRoomOn ? Math.max(0.1, (brightness / 100) * 0.25) : 0;

    return (
        <section
            ref={setCardRefs}
            className={`group flex min-w-0 max-w-full flex-col gap-3.5 overflow-hidden rounded-[24px] border p-4 shadow-[var(--shadow-sm)] transition-all duration-200 sm:p-5 ${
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
                    ? `radial-gradient(ellipse at 14% 0%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 65%), var(--bg-surface)`
                    : "var(--bg-surface)",
            }}
        >
            {/* Room Header: Interactive Luminous Orb + Title + Switch */}
            <div className="flex min-w-0 items-center justify-between gap-3">
                <div className="flex min-w-0 flex-1 items-center gap-3">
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
                            className="hidden h-9 w-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-lg text-[var(--text-muted)] opacity-0 transition-opacity group-hover:opacity-100 hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:cursor-grabbing md:inline-flex"
                        >
                            <GripVertical className="h-4 w-4" />
                        </button>
                    )}

                    <button
                        type="button"
                        disabled={reorderMode}
                        onPointerDown={recordTouchTapStart}
                        onPointerMove={trackTouchTapMove}
                        onClick={(e) => {
                            if (shouldSuppressTouchClick(e)) return;
                            handleRoomToggle(!effectiveRoomOn);
                        }}
                        aria-label={effectiveRoomOn ? `Turn off ${unified.name}` : `Turn on ${unified.name}`}
                        className="flex h-12 w-12 shrink-0 cursor-pointer items-center justify-center rounded-2xl border transition active:scale-95 disabled:cursor-default"
                        style={
                            effectiveRoomOn
                                ? {
                                      borderColor: `rgba(${r},${g},${b},0.6)`,
                                      backgroundColor: `rgba(${r},${g},${b},0.2)`,
                                      color: `rgb(${r},${g},${b})`,
                                      boxShadow: `0 0 26px rgba(${r},${g},${b},0.34)`,
                                  }
                                : {
                                      borderColor: "var(--border-subtle)",
                                      backgroundColor: "var(--bg-subtle)",
                                      color: "var(--text-muted)",
                                  }
                        }
                    >
                        <Lightbulb className="h-5.5 w-5.5" />
                    </button>

                    <Link
                        to="/resources/$resourceId"
                        params={{ resourceId: room.id }}
                        onPointerDown={recordTouchTapStart}
                        onPointerMove={trackTouchTapMove}
                        onClick={(e) => {
                            if (shouldSuppressTouchClick(e)) {
                                e.preventDefault();
                            }
                        }}
                        className={`group/room min-w-0 flex-1 focus:outline-none ${
                            reorderMode ? "pointer-events-none" : ""
                        }`}
                    >
                        <div className="flex min-w-0 items-center gap-1.5">
                            <h2 className="truncate text-[17px] font-semibold tracking-tight text-[var(--text-primary)] transition-colors group-hover/room:text-[var(--accent)] sm:text-[18px]">
                                {unified.name}
                            </h2>
                            {!reorderMode && (
                                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-50 transition-transform group-hover/room:translate-x-0.5 group-hover/room:text-[var(--accent)] group-hover/room:opacity-100" />
                            )}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
                            <span
                                className={`font-medium ${
                                    allMembersOffline
                                        ? "text-[var(--status-warn)]"
                                        : effectiveRoomOn
                                          ? "text-[var(--text-secondary)]"
                                          : ""
                                }`}
                            >
                                {allMembersOffline
                                    ? "All offline"
                                    : effectiveRoomOn
                                      ? `${brightness > 0 ? brightness : 100}% · ${litMemberCount} of ${memberLights.length || 1} on`
                                      : memberLights.length > 0
                                        ? `Off · ${memberLights.length} ${memberLights.length === 1 ? "light" : "lights"}`
                                        : "Off"}
                            </span>
                            {unified.providers.length > 1 && (
                                <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                    {unified.providers.join(" + ")}
                                </span>
                            )}
                            {offlineMemberCount > 0 && !allMembersOffline && (
                                <span className="text-[var(--status-warn)]">
                                    · {offlineMemberCount} offline
                                </span>
                            )}
                        </div>
                        {readAssignedUserIds(room).length > 0 && (
                            <div className="mt-1">
                                <AssignedMembersPills resource={room} members={householdMembers} />
                            </div>
                        )}
                    </Link>
                </div>

                {reorderMode ? (
                    <span className="inline-flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[var(--bg-subtle)] font-mono text-xs font-semibold text-[var(--text-secondary)]">
                        {index + 1}
                    </span>
                ) : (
                    <IosSwitch
                        checked={effectiveRoomOn}
                        ariaLabel={`Toggle ${unified.name}`}
                        onChange={handleRoomToggle}
                    />
                )}
            </div>

            {!reorderMode && (
                <>
                    {/* Full-Width Luminous Room Brightness Bar */}
                    {!allMembersOffline && (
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
                    )}

                    {/* Single-Row Horizontal Presets & Scene Strip (Custom Room Presets + Native Scenes) */}
                    {!allMembersOffline &&
                        (customPresets.length > 0 || scenes.length > 0 || memberLights.length > 0) && (
                            <div className="no-scrollbar -mx-1 flex max-w-full flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                                {customPresets.map((preset) => {
                                    const presetKey = `custom:${preset.id}`;
                                    const active = selectedSceneKey === presetKey;
                                    return (
                                        <button
                                            key={presetKey}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setOptOn(true);
                                                setOptBri(preset.brightness);
                                                setOptSceneKey(presetKey);
                                                onApplyCustomPreset(preset, unified);
                                            }}
                                            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold whitespace-nowrap transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                    : "border-[var(--border-subtle)]/90 bg-[var(--bg-canvas)]/75 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <span
                                                className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25 shadow-xs"
                                                style={{ background: presetOrbBackground(preset.stops) }}
                                            />
                                            <span>{preset.name}</span>
                                        </button>
                                    );
                                })}
                                {scenes.map((sc) => {
                                    const active = selectedSceneKey === sc.key;
                                    const palette = Array.isArray(sc.colors) ? sc.colors.slice(0, 3) : [];
                                    const orbBg =
                                        palette.length >= 2
                                            ? `linear-gradient(135deg, ${palette[0]} 0%, ${palette[1]} 100%)`
                                            : palette[0];
                                    return (
                                        <button
                                            key={sc.key}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setOptOn(true);
                                                setOptSceneKey(sc.key);
                                                for (const t of sc.targets) {
                                                    onCommand(t.roomId, "scene.activate", {
                                                        scene_id: t.sceneId,
                                                    });
                                                }
                                            }}
                                            className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold whitespace-nowrap transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                    : "border-[var(--border-subtle)]/90 bg-[var(--bg-canvas)]/75 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {orbBg ? (
                                                <span
                                                    className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25 shadow-xs"
                                                    style={{ background: orbBg }}
                                                />
                                            ) : (
                                                <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                                            )}
                                            <span>{sc.name}</span>
                                        </button>
                                    );
                                })}
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        onSavePresetFromRoom(unified);
                                    }}
                                    title={`Save ${unified.name}'s current lights as a reusable preset`}
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/45 px-2.5 text-[11px] font-semibold whitespace-nowrap text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95"
                                >
                                    <Plus className="h-3 w-3" />
                                    <span>Save Preset</span>
                                </button>
                            </div>
                        )}

                    {/* Compact Pill Toolbar: Lights Drawer · Tone & Color · Assign */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                        <div className="flex flex-wrap items-center gap-1.5">
                            {memberLights.length > 0 && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setLampsOverride(!showLamps);
                                    }}
                                    className={`inline-flex h-8 cursor-pointer items-center gap-2 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                                        showLamps
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span className="flex items-center -space-x-1">
                                        {memberLights.slice(0, 4).map((m) => {
                                            const mReach = isLightReachable(m);
                                            const mOn = mReach && asBool(asState(m).on) === true;
                                            const [mr, mg, mb] = resolveLightRgb(m);
                                            return (
                                                <span
                                                    key={m.id}
                                                    className="h-2.5 w-2.5 rounded-full border border-[var(--bg-surface)]"
                                                    style={{
                                                        backgroundColor: !mReach
                                                            ? "var(--status-warn)"
                                                            : mOn
                                                              ? `rgb(${mr},${mg},${mb})`
                                                              : "var(--text-muted)",
                                                        opacity: mOn ? 1 : 0.4,
                                                    }}
                                                />
                                            );
                                        })}
                                    </span>
                                    <span>
                                        {memberLights.length} {memberLights.length === 1 ? "Light" : "Lights"}
                                    </span>
                                    {showLamps ? (
                                        <ChevronUp className="h-3.5 w-3.5" />
                                    ) : (
                                        <ChevronDown className="h-3.5 w-3.5" />
                                    )}
                                </button>
                            )}

                            {!allMembersOffline && (supportsCT || supportsColor) && (
                                <button
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        setShowToneDrawer((v) => !v);
                                    }}
                                    className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                                        showToneDrawer
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Palette className="h-3.5 w-3.5" />
                                    <span>Tone &amp; Presets</span>
                                </button>
                            )}
                        </div>

                        <button
                            type="button"
                            onClick={() => onAssignLight(room)}
                            title={`Assign ${unified.name} to family members`}
                            aria-label={`Assign ${unified.name} to family members`}
                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border transition active:scale-95 ${
                                readAssignedUserIds(room).length > 0
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <UserCheck className="h-3.5 w-3.5" />
                        </button>
                    </div>

                    {/* Expandable Tone, Brightness & Color Presets Drawer */}
                    {showToneDrawer && !allMembersOffline && (
                        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 p-3">
                            <div className="grid grid-cols-4 gap-1.5">
                                {QUICK_BRIGHTNESS.map((pct) => (
                                    <button
                                        key={pct}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setOptBri(pct);
                                            setOptOn(true);
                                            dispatchToAllRooms("light.set_brightness", { brightness: pct });
                                        }}
                                        className={`min-h-[32px] cursor-pointer rounded-xl border font-mono text-[11px] font-semibold transition active:scale-95 ${
                                            isOn && Math.abs((brightness || 100) - pct) <= 4
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {pct}%
                                    </button>
                                ))}
                            </div>

                            {supportsCT && (
                                <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-4">
                                    {COLOR_TEMP_PRESETS.map((ct) => (
                                        <button
                                            key={ct.k}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setOptOn(true);
                                                dispatchToAllRooms(
                                                    "light.set_color_temp",
                                                    { color_temp_k: ct.k },
                                                    "color_temp_control",
                                                );
                                            }}
                                            className="flex min-h-[34px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                        >
                                            <span
                                                className="h-2.5 w-2.5 shrink-0 rounded-full border border-black/15"
                                                style={{ backgroundColor: ct.swatch }}
                                            />
                                            <span className="truncate">{ct.label}</span>
                                        </button>
                                    ))}
                                </div>
                            )}

                            {supportsColor && (
                                <div className="flex flex-wrap items-center justify-between gap-1.5 pt-0.5">
                                    {COLOR_SWATCHES.map((sw) => (
                                        <button
                                            key={sw.name}
                                            type="button"
                                            title={sw.name}
                                            aria-label={`Set ${unified.name} to ${sw.name}`}
                                            onClick={() => {
                                                hapticTap("light");
                                                setOptOn(true);
                                                dispatchToAllRooms(
                                                    "light.set_color",
                                                    { hue: sw.hue, saturation: sw.sat },
                                                    "color_control",
                                                );
                                            }}
                                            className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-white/20 shadow-sm transition hover:scale-110 active:scale-95"
                                            style={{ backgroundColor: sw.hex }}
                                        />
                                    ))}
                                </div>
                            )}
                        </div>
                    )}

                    {/* Nested Member Lamps */}
                    {showLamps && memberLights.length > 0 && (
                        <div className="grid min-w-0 gap-2.5 pt-0.5 sm:grid-cols-2">
                            {memberLights.map((light) => {
                                const lightDesc = descriptorByInstance.get(light.integration_instance_id);
                                return (
                                    <LampTile
                                        key={light.id}
                                        light={light}
                                        members={householdMembers}
                                        wifiInfo={
                                            hasWifiCapableLight(light, lightDesc)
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
                                        onAssign={() => onAssignLight(light)}
                                        onConfigure={
                                            canConfigureLight(light, lightDesc)
                                                ? () => onConfigureLight(light)
                                                : undefined
                                        }
                                        onCommand={(cmd, input) => onCommand(light.id, cmd, input)}
                                    />
                                );
                            })}
                        </div>
                    )}
                </>
            )}
        </section>
    );
});

export function LightsPage() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 30_000,
    });
    const { data: lanClientsResp } = useQuery({
        queryKey: ["network-clients"],
        queryFn: api.listLanClients,
        staleTime: 30_000,
    });
    const { data: integrations = [] } = useQuery({
        queryKey: ["integrations"],
        queryFn: api.listIntegrations,
        staleTime: 60_000,
    });
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
        staleTime: 60_000,
    });
    const descriptorByInstance = useMemo(() => {
        const descByKey = new Map(descriptors.map((d) => [d.provider_key, d]));
        const map = new Map<string, IntegrationDescriptor>();
        for (const inst of integrations) {
            const desc = descByKey.get(inst.provider_key);
            if (desc) map.set(inst.id, desc);
        }
        return map;
    }, [descriptors, integrations]);
    const [assigningLight, setAssigningLight] = useState<Resource | null>(null);
    const [viewMode, setViewMode] = useState<"rooms" | "grid" | "on" | "adaptive" | "schedules">("rooms");
    const [selectedRoomKey, setSelectedRoomKey] = useState<string>(
        () => new URLSearchParams(window.location.search).get("room")?.trim().toLowerCase() || "__all__",
    );
    const [expandAllRooms, setExpandAllRooms] = useState(false);
    const [expandEpoch, setExpandEpoch] = useState(0);
    const [reorderMode, setReorderMode] = useState(false);
    const [masterBusy, setMasterBusy] = useState(false);
    const [matterModalOpen, setMatterModalOpen] = useState(
        () => new URLSearchParams(window.location.search).get("setup") === "matter",
    );
    const [goveeModalOpen, setGoveeModalOpen] = useState(
        () => new URLSearchParams(window.location.search).get("setup") === "govee",
    );
    const [setupModalOpen, setSetupModalOpen] = useState(
        () => new URLSearchParams(window.location.search).get("setup") === "lifx",
    );
    const [setupModalTab, setSetupModalTab] = useState<"qr" | "discover" | "wifi">("discover");
    const [editingWifiBulb, setEditingWifiBulb] = useState<Resource | null>(null);
    const [editingGenericBulb, setEditingGenericBulb] = useState<Resource | null>(null);
    const [presetModalRoom, setPresetModalRoom] = useState<UnifiedLightRoom | null>(null);
    const {
        presets: customPresets,
        savePreset: saveCustomPreset,
        deletePreset: deleteCustomPreset,
    } = useCustomLightPresets();

    const openAddWifiBulb = (tab: "qr" | "discover" | "wifi" = "qr") => {
        if (tab === "qr") {
            setMatterModalOpen(true);
            return;
        }
        setEditingWifiBulb(null);
        setSetupModalTab(tab);
        setSetupModalOpen(true);
    };

    const openEditLight = (light: Resource) => {
        const desc = descriptorByInstance.get(light.integration_instance_id);
        if (
            hasWifiCapableLight(light, desc) &&
            desc?.setup_flows?.some((fl) => fl.flow_type === "wifi_migrate" || fl.flow_type === "qr_code")
        ) {
            setEditingWifiBulb(light);
            setSetupModalOpen(true);
        } else if (canConfigureLight(light, desc)) {
            setEditingGenericBulb(light);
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

    const wifiMap = useMemo(
        () => buildLanClientWifiMap(lanClientsResp?.clients ?? [], resources),
        [lanClientsResp, resources],
    );

    // Merge same-name LightGroups across integrations into a single unified Room card
    // with combined member lamps and cross-provider control fan-out.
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
                    const authRoom = resolveLightRoomName(l).trim().toLowerCase();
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

            // Hide empty dynamically synced rooms (e.g. after moving or removing the last bulb)
            const tracksMembers = groupRooms.every((rm) => {
                const rmMeta = (rm.metadata ?? {}) as Record<string, unknown>;
                return Array.isArray(rmMeta.member_light_external_ids);
            });
            if (tracksMembers && memberList.length === 0) {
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

        // Pass 2: Reconcile any light that carries an authoritative room label (e.g. a LIFX/Matter
        // bulb assigned to an existing Hue room or a room whose LightGroup hasn't synced yet) so
        // lights ALWAYS appear inside the exact room their label names instead of falling into Other.
        const mergedByKey = new Map<string, UnifiedLightRoom>();
        for (const u of merged) {
            const isZone = u.rooms.every((rm) => {
                const rmMeta = (rm.metadata ?? {}) as Record<string, unknown>;
                const rmSt = asState(rm);
                return rmMeta.hue_group_kind === "zone" || rmSt.group_kind === "zone";
            });
            if (!isZone && !mergedByKey.has(u.key)) {
                mergedByKey.set(u.key, u);
            }
        }
        const virtualByKey = new Map<string, { name: string; lights: Resource[] }>();
        for (const l of lights) {
            if (roomAssignedLightIds.has(l.id)) continue;
            const lMeta = (l.metadata ?? {}) as Record<string, unknown>;
            if (lMeta.sentinel_room_cleared === true) continue;
            const authRoomName = resolveLightRoomName(l).trim();
            if (!authRoomName) continue;
            const authKey = authRoomName.toLowerCase();
            const existingUnified = mergedByKey.get(authKey);
            if (existingUnified) {
                if (!existingUnified.memberLights.some((m) => m.id === l.id)) {
                    existingUnified.memberLights.push(l);
                }
                const brand = providerBrandLabel(l);
                if (brand && !existingUnified.providers.includes(brand)) {
                    existingUnified.providers.push(brand);
                }
                assignedLightIds.add(l.id);
                roomAssignedLightIds.add(l.id);
            } else {
                const entry = virtualByKey.get(authKey) ?? { name: authRoomName, lights: [] };
                entry.lights.push(l);
                virtualByKey.set(authKey, entry);
                assignedLightIds.add(l.id);
                roomAssignedLightIds.add(l.id);
            }
        }
        for (const [vKey, vRoom] of Array.from(virtualByKey.entries()).sort((a, b) =>
            a[1].name.localeCompare(b[1].name),
        )) {
            const firstLight = vRoom.lights[0];
            if (!firstLight) continue;
            const providerSet = new Set<string>();
            for (const l of vRoom.lights) {
                providerSet.add(providerBrandLabel(l));
            }
            merged.push({
                id: `virtual-room:${vKey}`,
                key: vKey,
                name: vRoom.name,
                primaryRoom: firstLight,
                rooms: [],
                memberLights: vRoom.lights,
                providers: Array.from(providerSet),
                scenes: [],
            });
        }

        const unassigned = lights.filter((l) => !assignedLightIds.has(l.id));
        return { unifiedRooms: merged, unassignedLights: unassigned };
    }, [rooms, lights]);

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: (req) => {
            // Apply optimistic state synchronously on the click frame (don't block behind async cancelQueries)
            void qc.cancelQueries({ queryKey: ["resources"] });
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

    const { mutate: executeLightMutate } = cmdMut;
    const dispatch = useCallback(
        (resourceId: string, command_name: string, input: Record<string, unknown>) => {
            executeLightMutate({ command_name, resource_id: resourceId, input });
        },
        [executeLightMutate],
    );

    const collectAllReachableTargets = () => {
        const coveredLightIds = new Set<string>();
        const roomTargets: Resource[] = [];
        const extraMemberTargets: Resource[] = [];
        for (const u of unifiedRooms) {
            if (u.memberLights.length > 0 && !u.memberLights.some((m) => isLightReachable(m))) {
                continue;
            }
            for (const rm of u.rooms) {
                roomTargets.push(rm);
                const rmMeta = (rm.metadata ?? {}) as Record<string, unknown>;
                const extIds = Array.isArray(rmMeta.member_light_external_ids)
                    ? (rmMeta.member_light_external_ids as string[])
                    : [];
                for (const m of u.memberLights) {
                    if (
                        m.integration_instance_id === rm.integration_instance_id &&
                        extIds.includes(m.external_id)
                    ) {
                        coveredLightIds.add(m.id);
                    }
                }
            }
            for (const m of u.memberLights) {
                if (!coveredLightIds.has(m.id) && isLightReachable(m)) {
                    extraMemberTargets.push(m);
                }
            }
        }
        const reachableUnassigned = unassignedLights.filter((l) => isLightReachable(l));
        const reachableLights = lights.filter((l) => isLightReachable(l));
        return unifiedRooms.length > 0
            ? [...roomTargets, ...extraMemberTargets, ...reachableUnassigned]
            : reachableLights;
    };

    const setAllLights = async (on: boolean) => {
        setMasterBusy(true);
        const targets = collectAllReachableTargets();
        if (targets.length === 0) {
            toast.info("All lights are currently unreachable (no power)");
            setMasterBusy(false);
            return;
        }
        // Apply immediate optimistic state across all reachable targets
        qc.setQueryData<Resource[]>(["resources"], (old) => {
            let next = old;
            for (const t of targets) {
                next = applyOptimisticLightCommand(next, {
                    command_name: "switch.set_state",
                    resource_id: t.id,
                    input: { on },
                });
            }
            return next;
        });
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
        // Dispatch to room groups + uncovered/unassigned bulbs rather than blasting every
        // individual bulb concurrently so bridge queues never saturate on whole-home presets.
        const targets = collectAllReachableTargets();
        if (targets.length === 0) {
            toast.info("All lights are currently unreachable (no power)");
            setMasterBusy(false);
            return;
        }
        qc.setQueryData<Resource[]>(["resources"], (old) => {
            let next = old;
            for (const l of targets) {
                next = applyOptimisticLightCommand(next, {
                    command_name: hasCap(l, "color_temp_control")
                        ? "light.set_color_temp"
                        : "light.set_brightness",
                    resource_id: l.id,
                    input: hasCap(l, "color_temp_control")
                        ? { color_temp_k: 2400, brightness: 45 }
                        : { brightness: 40 },
                });
            }
            return next;
        });
        await Promise.allSettled(
            targets.map((l) => {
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

    const heroRgb = useMemo<[number, number, number]>(() => {
        if (litLights.length === 0) return [250, 189, 47];
        let sr = 0;
        let sg = 0;
        let sb = 0;
        for (const l of litLights) {
            const [lr, lg, lb] = resolveLightRgb(l);
            sr += lr;
            sg += lg;
            sb += lb;
        }
        return [
            Math.round(sr / litLights.length),
            Math.round(sg / litLights.length),
            Math.round(sb / litLights.length),
        ];
    }, [litLights]);
    const [hr, hg, hb] = heroRgb;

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
            {/* Ambient Whole-Home Lighting Hero Bar */}
            <section
                className="relative overflow-hidden rounded-[24px] border p-4 shadow-[var(--shadow-sm)] transition-all duration-300 sm:p-5"
                style={{
                    borderColor: lightsOnCount > 0 ? `rgba(${hr},${hg},${hb},0.42)` : "var(--border-subtle)",
                    background:
                        lightsOnCount > 0
                            ? `radial-gradient(ellipse at 10% 0%, rgba(${hr},${hg},${hb},0.20), transparent 60%), var(--bg-surface)`
                            : "var(--bg-surface)",
                }}
            >
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex min-w-0 items-center gap-3">
                        <div
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition"
                            style={
                                lightsOnCount > 0
                                    ? {
                                          borderColor: `rgba(${hr},${hg},${hb},0.55)`,
                                          backgroundColor: `rgba(${hr},${hg},${hb},0.2)`,
                                          color: `rgb(${hr},${hg},${hb})`,
                                          boxShadow: `0 0 24px rgba(${hr},${hg},${hb},0.32)`,
                                      }
                                    : {
                                          borderColor: "var(--border-subtle)",
                                          backgroundColor: "var(--bg-subtle)",
                                          color: "var(--text-muted)",
                                      }
                            }
                        >
                            <Lightbulb className="h-5 w-5" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-2">
                                <h1 className="hidden text-[20px] font-bold tracking-tight text-[var(--text-primary)] md:block sm:text-[24px]">
                                    Lights
                                </h1>
                                {lights.length > 0 && (
                                    <span
                                        className={`inline-flex items-center gap-1 rounded-full px-2 py-0.5 font-mono text-[11px] font-semibold ${
                                            lightsOnCount > 0
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                        }`}
                                    >
                                        {lightsOnCount}/{lights.length} on
                                    </span>
                                )}
                            </div>
                            <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                                {lights.length === 0
                                    ? "Connect smart lights in Integrations"
                                    : lightsOnCount === 0
                                      ? "All rooms off"
                                      : `${unifiedRooms.length} ${unifiedRooms.length === 1 ? "room" : "rooms"}`}
                                {offlineLightsCount > 0 ? (
                                    <span className="text-[var(--status-warn)]">
                                        {" "}
                                        · {offlineLightsCount} off at switch
                                    </span>
                                ) : null}
                            </p>
                        </div>
                    </div>

                    {/* Quick Whole-Home Controls */}
                    <div className="flex max-w-full flex-wrap items-center gap-1.5 py-0.5">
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
                                    className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    <MoonStar className="h-3.5 w-3.5" /> All Off
                                </button>
                                <button
                                    type="button"
                                    disabled={masterBusy}
                                    onClick={() => void setCozyEvening()}
                                    className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3.5 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    <Flame className="h-3.5 w-3.5 text-[var(--accent)]" /> Cozy
                                </button>
                            </>
                        )}
                        <button
                            type="button"
                            onClick={() => openAddWifiBulb("qr")}
                            className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 px-3 text-xs font-semibold whitespace-nowrap text-[var(--accent)] hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/50"
                        >
                            <QrCode className="h-3.5 w-3.5" /> Scan Matter QR
                        </button>
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setGoveeModalOpen(true);
                            }}
                            className="sentinel-btn inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-3 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                            <Plus className="h-3.5 w-3.5 text-[var(--accent)]" /> Add Govee
                        </button>
                    </div>
                </div>
            </section>

            {/* 1-Tap Unified Cross-Brand Scenes Bar */}
            <UnifiedScenesStrip compact />

            {/* Scrollable Segmented View Control */}
            {(rooms.length > 0 || lights.length > 0) && (
                <div className="flex flex-col gap-2 sm:flex-row sm:items-center sm:justify-between">
                    <SegmentedControl
                        ariaLabel="Lights view"
                        value={viewMode}
                        onChange={setViewMode}
                        tone="accent"
                        scrollable
                        className="w-full min-w-0 sm:w-auto sm:flex-none"
                        options={[
                            { value: "rooms", label: "Rooms" },
                            { value: "grid", label: "Lamps" },
                            { value: "on", label: `On (${lightsOnCount})` },
                            { value: "adaptive", label: "Circadian" },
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
                                    variant={expandAllRooms ? "secondary" : "ghost"}
                                    onClick={() => {
                                        hapticTap("light");
                                        setExpandAllRooms((v) => !v);
                                        setExpandEpoch((n) => n + 1);
                                    }}
                                >
                                    <span>{expandAllRooms ? "Collapse" : "Show Lights"}</span>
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

            {/* 1-Tap Live-Color Room Selector Strip */}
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
                            const litInRoom = u.memberLights.filter(
                                (l) => isLightReachable(l) && asBool(asState(l).on) === true,
                            );
                            const litCount = litInRoom.length;
                            const colorSample = litInRoom[0] ?? u.memberLights[0];
                            const [rr, rg, rb] = colorSample ? resolveLightRgb(colorSample) : [250, 189, 47];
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
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={
                                            litCount > 0
                                                ? active
                                                    ? { backgroundColor: "var(--accent-fg)" }
                                                    : {
                                                          backgroundColor: `rgb(${rr},${rg},${rb})`,
                                                          boxShadow: `0 0 8px rgba(${rr},${rg},${rb},0.85)`,
                                                      }
                                                : { backgroundColor: "var(--text-muted)", opacity: 0.35 }
                                        }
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
                    description="Scan a Matter QR code to add local Wi-Fi bulbs, or pair a lighting bridge in Integrations."
                    action={
                        <div className="flex flex-wrap items-center justify-center gap-2">
                            <Button variant="primary" onClick={() => openAddWifiBulb("qr")}>
                                <QrCode className="h-4 w-4" /> Scan Matter QR
                            </Button>
                            <Button variant="secondary" onClick={() => setGoveeModalOpen(true)}>
                                <Plus className="h-4 w-4" /> Add Govee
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
                                    key={`${unified.key}-${activeRoomFilter === "__all__" ? "all" : "solo"}-${expandEpoch}`}
                                    unified={unified}
                                    index={index}
                                    reorderMode={reorderMode}
                                    defaultExpanded={activeRoomFilter !== "__all__" || expandAllRooms}
                                    householdMembers={householdMembers}
                                    wifiMap={wifiMap}
                                    descriptorByInstance={descriptorByInstance}
                                    customPresets={customPresets}
                                    onCommand={dispatch}
                                    onApplyCustomPreset={(preset, targetRoom) => {
                                        const plans = buildRoomPresetCommands(
                                            preset,
                                            targetRoom.memberLights,
                                            targetRoom.rooms.map((r) => r.id),
                                        );
                                        for (const plan of plans) {
                                            dispatch(plan.resource_id, plan.command_name, plan.input);
                                        }
                                        toast.ok(`Applied "${preset.name}" to ${targetRoom.name}`);
                                    }}
                                    onSavePresetFromRoom={(targetRoom) => setPresetModalRoom(targetRoom)}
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
                                {unassignedLights.map((light) => {
                                    const lightDesc = descriptorByInstance.get(light.integration_instance_id);
                                    return (
                                        <LampTile
                                            key={light.id}
                                            light={light}
                                            members={householdMembers}
                                            wifiInfo={
                                                hasWifiCapableLight(light, lightDesc)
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
                                                canConfigureLight(light, lightDesc)
                                                    ? () => openEditLight(light)
                                                    : undefined
                                            }
                                            onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                                        />
                                    );
                                })}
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
                        {litLights.map((light) => {
                            const lightDesc = descriptorByInstance.get(light.integration_instance_id);
                            return (
                                <LampTile
                                    key={light.id}
                                    light={light}
                                    members={householdMembers}
                                    wifiInfo={
                                        hasWifiCapableLight(light, lightDesc)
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
                                        canConfigureLight(light, lightDesc)
                                            ? () => openEditLight(light)
                                            : undefined
                                    }
                                    onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                                />
                            );
                        })}
                    </div>
                )
            ) : (
                <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                    {lights.map((light) => {
                        const lightDesc = descriptorByInstance.get(light.integration_instance_id);
                        return (
                            <LampTile
                                key={light.id}
                                light={light}
                                members={householdMembers}
                                wifiInfo={
                                    hasWifiCapableLight(light, lightDesc)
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
                                    canConfigureLight(light, lightDesc)
                                        ? () => openEditLight(light)
                                        : undefined
                                }
                                onCommand={(cmd, input) => dispatch(light.id, cmd, input)}
                            />
                        );
                    })}
                </div>
            )}

            {matterModalOpen && (
                <MatterCommissionModal
                    open={matterModalOpen}
                    onOpenChange={setMatterModalOpen}
                    existingRooms={unifiedRooms.map((r) => r.name)}
                    allResources={resources}
                    onOpenLanTools={() => {
                        setMatterModalOpen(false);
                        setEditingWifiBulb(null);
                        setSetupModalTab("discover");
                        setSetupModalOpen(true);
                    }}
                />
            )}

            {setupModalOpen && (
                <LifxSetupModal
                    key={editingWifiBulb?.id ?? setupModalTab}
                    open={setupModalOpen}
                    onOpenChange={(next) => {
                        setSetupModalOpen(next);
                        if (!next) setEditingWifiBulb(null);
                    }}
                    existingRooms={unifiedRooms.map((r) => r.name)}
                    initialBulb={editingWifiBulb}
                    currentRoom={
                        editingWifiBulb
                            ? (unifiedRooms.find((u) =>
                                  u.memberLights.some((m) => m.id === editingWifiBulb.id),
                              )?.name ?? "")
                            : ""
                    }
                    initialTab={setupModalTab}
                />
            )}

            {editingGenericBulb && (
                <HueLightEditModal
                    key={editingGenericBulb.id}
                    light={editingGenericBulb}
                    currentRoom={
                        unifiedRooms.find((u) => u.memberLights.some((m) => m.id === editingGenericBulb.id))
                            ?.name ?? ""
                    }
                    existingRooms={unifiedRooms.map((r) => r.name)}
                    onClose={() => setEditingGenericBulb(null)}
                />
            )}

            {goveeModalOpen && <GoveeSetupModal open={goveeModalOpen} onOpenChange={setGoveeModalOpen} />}

            {presetModalRoom && (
                <RoomPresetModal
                    key={presetModalRoom.id}
                    open={Boolean(presetModalRoom)}
                    roomName={presetModalRoom.name}
                    roomLights={presetModalRoom.memberLights}
                    existingPresets={customPresets}
                    onSave={saveCustomPreset}
                    onDelete={deleteCustomPreset}
                    onApplyAfterSave={(saved) => {
                        const plans = buildRoomPresetCommands(
                            saved,
                            presetModalRoom.memberLights,
                            presetModalRoom.rooms.map((r) => r.id),
                        );
                        for (const plan of plans) {
                            dispatch(plan.resource_id, plan.command_name, plan.input);
                        }
                    }}
                    onClose={() => setPresetModalRoom(null)}
                />
            )}

            <DeviceAssignmentModal resource={assigningLight} onClose={() => setAssigningLight(null)} />
        </div>
    );
}
