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
import { LifxSetupModal } from "../components/LifxSetupModal";
import { Badge, Button, EmptyState, IosSwitch, SegmentedControl } from "../components/ui";

function isLifxLight(light: Resource): boolean {
    const meta = (light.metadata ?? {}) as Record<string, unknown>;
    return light.manufacturer?.toLowerCase() === "lifx" || typeof meta.lifx_serial === "string";
}
import { useResourceOrder } from "../hooks/useCameraOrder";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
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

function LampTile({
    light,
    members = [],
    onCommand,
    onConfigure,
    onAssign,
    nested = false,
}: {
    light: Resource;
    members?: HouseholdMemberSummary[];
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
            className={`flex flex-col justify-between gap-3 rounded-2xl border p-3.5 transition-all ${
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
            <div className="flex items-start justify-between gap-2">
                <Link
                    to="/resources/$resourceId"
                    params={{ resourceId: light.id }}
                    className="group/link flex min-w-0 flex-1 items-center gap-2.5 rounded-xl focus:outline-none"
                >
                    <div
                        className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition"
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
                        {reachable ? <Lamp className="h-5 w-5" /> : <WifiOff className="h-4.5 w-4.5" />}
                    </div>
                    <div className="min-w-0">
                        <div className="flex items-center gap-1">
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)] transition-colors group-hover/link:text-[var(--accent)]">
                                {light.name}
                            </span>
                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60 transition-transform group-hover/link:translate-x-0.5 group-hover/link:text-[var(--accent)] group-hover/link:opacity-100" />
                            {!reachable && <Badge tone="warn">No Power</Badge>}
                        </div>
                        <div className="truncate text-[11px] text-[var(--text-muted)]">
                            {!reachable
                                ? "Switched off or unreachable"
                                : `${light.model ?? "Smart Light"}${colorTempK !== null && effectiveOn ? ` · ${Math.round(colorTempK)}K` : ""}`}
                        </div>
                        <div className="mt-1">
                            <AssignedMembersPills resource={light} members={members} />
                        </div>
                    </div>
                </Link>

                <div className="flex shrink-0 items-center gap-1.5">
                    {onAssign && (
                        <button
                            type="button"
                            onClick={onAssign}
                            title="Assign light to a family member"
                            aria-label={`Assign ${light.name} to a family member`}
                            className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border transition ${
                                readAssignedUserIds(light).length > 0
                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <UserCheck className="h-3.5 w-3.5" />
                        </button>
                    )}
                    {onConfigure && (
                        <button
                            type="button"
                            onClick={onConfigure}
                            title="Rename bulb, assign room, or view Matter QR"
                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                            <Pencil className="h-3.5 w-3.5" />
                        </button>
                    )}
                    {(supportsColor || supportsCT) && reachable && (
                        <button
                            type="button"
                            onClick={() => setExpandedColor((v) => !v)}
                            title="Color & white temperature controls"
                            className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border transition ${
                                expandedColor
                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Palette className="h-4 w-4" />
                        </button>
                    )}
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
    room,
    index,
    reorderMode,
    memberLights,
    householdMembers,
    onCommand,
    onConfigureLight,
    onAssignLight,
}: {
    room: Resource;
    index: number;
    reorderMode: boolean;
    memberLights: Resource[];
    householdMembers: HouseholdMemberSummary[];
    onCommand: (resourceId: string, cmd: string, input: Record<string, unknown>) => void;
    onConfigureLight: (light: Resource) => void;
    onAssignLight: (light: Resource) => void;
}) {
    const { ref, handleRef, isDragging } = useSortable({
        id: room.id,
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
    const litMemberCount = memberLights.filter(
        (l) => isLightReachable(l) && asBool(asState(l).on) === true,
    ).length;
    const offlineMemberCount = memberLights.filter((l) => !isLightReachable(l)).length;
    const allMembersOffline = memberLights.length > 0 && offlineMemberCount === memberLights.length;

    // Derive authoritative room power from member lamps when present so the Room switch
    // and its "X of Y lights on" counter are always 100% in sync.
    const serverOn = memberLights.length > 0 ? litMemberCount > 0 : (asBool(st.on) ?? false);
    const serverBrightness = asNum(st.brightness) ?? (serverOn ? 100 : 0);
    const scenes = Array.isArray(st.scenes) ? (st.scenes as HueScene[]) : [];
    const activeScene = typeof st.active_scene === "string" ? st.active_scene : null;
    const supportsCT = hasCap(room, "color_temp_control");

    const serverBriRounded = Math.round(serverBrightness);
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2500);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBriRounded, 2500);
    const [selectedScene, setOptScene] = useOptimisticValue<string | null>(activeScene, 2500);
    const [showLamps, setShowLamps] = useState(true);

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
            className={`group flex flex-col gap-4 rounded-[22px] border p-5 shadow-[var(--shadow-sm)] transition-[opacity,box-shadow,border-color] duration-150 ${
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
            <div className="flex items-start justify-between gap-3">
                <div className="flex min-w-0 items-center gap-3">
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
                        className={`group/room flex min-w-0 flex-1 items-center gap-3 focus:outline-none ${
                            reorderMode ? "pointer-events-none" : ""
                        }`}
                    >
                        <div
                            className="flex h-12 w-12 shrink-0 items-center justify-center rounded-2xl border transition"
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
                            <Lightbulb className="h-6 w-6" />
                        </div>
                        <div className="min-w-0">
                            <div className="flex items-center gap-1.5">
                                <h2 className="truncate text-[18px] font-semibold text-[var(--text-primary)] transition-colors group-hover/room:text-[var(--accent)]">
                                    {room.name}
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
                            <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                                {memberLights.length > 0
                                    ? `${litMemberCount} of ${memberLights.length} lights on`
                                    : (room.model ?? "Light Room")}
                                {offlineMemberCount > 0 ? (
                                    <span className="text-amber-400"> · {offlineMemberCount} offline</span>
                                ) : null}
                                {scenes.length > 0 ? ` · ${scenes.length} scenes` : ""}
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
                    <div className="flex shrink-0 items-center gap-2">
                        <button
                            type="button"
                            onClick={() => onAssignLight(room)}
                            title={`Assign ${room.name} to family members`}
                            aria-label={`Assign ${room.name} to family members`}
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
                            ariaLabel={`Toggle ${room.name}`}
                            onChange={(next) => {
                                if (allMembersOffline) return;
                                setOptOn(next);
                                if (next && brightness === 0) setOptBri(100);
                                onCommand(room.id, "switch.set_state", { on: next });
                            }}
                        />
                    </div>
                )}
            </div>

            {!reorderMode && (
                <>
                    {/* Room Master Brightness Bar + 1-Tap Steps */}
                    {!allMembersOffline && (
                        <div className="space-y-2">
                            <LuminousBrightnessBar
                                value={brightness}
                                isOn={effectiveRoomOn}
                                label={room.name}
                                rgb={rgb}
                                onCommit={(next) => {
                                    setOptBri(next);
                                    setOptOn(next > 0);
                                    onCommand(room.id, "light.set_brightness", { brightness: next });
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
                                            onCommand(room.id, "light.set_brightness", { brightness: pct });
                                        }}
                                        className={`min-h-[32px] cursor-pointer rounded-xl border font-mono text-[11px] font-semibold transition active:scale-95 ${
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

                    {/* Color Temp Quick Row (only when room bulbs actually support it!) */}
                    {!allMembersOffline && supportsCT && (
                        <div className="grid grid-cols-4 gap-1.5">
                            {COLOR_TEMP_PRESETS.map((ct) => (
                                <button
                                    key={ct.k}
                                    type="button"
                                    onClick={() => {
                                        setOptOn(true);
                                        onCommand(room.id, "light.set_color_temp", { color_temp_k: ct.k });
                                    }}
                                    className="flex min-h-[36px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-2 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <span
                                        className="h-2.5 w-2.5 shrink-0 rounded-full"
                                        style={{ backgroundColor: ct.swatch }}
                                    />
                                    {ct.label}
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Room Scene Gallery with real palette swatches */}
                    {!allMembersOffline && scenes.length > 0 && (
                        <div className="space-y-2 border-t border-[var(--border-subtle)] pt-3">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                Scenes
                            </div>
                            <div className="flex flex-wrap gap-2">
                                {scenes.map((sc) => {
                                    const active = selectedScene === sc.id;
                                    const palette = Array.isArray(sc.colors) ? sc.colors.slice(0, 3) : [];
                                    return (
                                        <button
                                            key={sc.id}
                                            type="button"
                                            onClick={() => {
                                                setOptOn(true);
                                                setOptScene(sc.id);
                                                onCommand(room.id, "scene.activate", { scene_id: sc.id });
                                            }}
                                            className={`inline-flex min-h-[38px] cursor-pointer items-center gap-2 rounded-full border px-3.5 text-xs font-semibold transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {palette.length > 0 ? (
                                                <span className="flex -space-x-1">
                                                    {palette.map((hex, i) => (
                                                        <span
                                                            key={`${sc.id}-${i}`}
                                                            className="h-3 w-3 rounded-full border border-black/30"
                                                            style={{ backgroundColor: hex }}
                                                        />
                                                    ))}
                                                </span>
                                            ) : (
                                                <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                            )}
                                            {sc.name}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Nested Member Lamps */}
                    {memberLights.length > 0 && (
                        <div className="space-y-2.5 border-t border-[var(--border-subtle)] pt-3">
                            <button
                                type="button"
                                onClick={() => setShowLamps((v) => !v)}
                                className="flex w-full cursor-pointer items-center justify-between text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                            >
                                <span>
                                    Lights in {room.name} ({memberLights.length})
                                </span>
                                {showLamps ? (
                                    <ChevronUp className="h-3.5 w-3.5" />
                                ) : (
                                    <ChevronDown className="h-3.5 w-3.5" />
                                )}
                            </button>
                            {showLamps && (
                                <div className="grid gap-2.5 sm:grid-cols-2">
                                    {memberLights.map((light) => (
                                        <LampTile
                                            key={light.id}
                                            light={light}
                                            members={householdMembers}
                                            nested
                                            onAssign={() => onAssignLight(light)}
                                            onConfigure={
                                                isLifxLight(light) ? () => onConfigureLight(light) : undefined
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
    const [reorderMode, setReorderMode] = useState(false);
    const [masterBusy, setMasterBusy] = useState(false);
    const [lifxModalOpen, setLifxModalOpen] = useState(
        () => new URLSearchParams(window.location.search).get("setup") === "lifx",
    );
    const [lifxModalTab, setLifxModalTab] = useState<"scan" | "discover">("scan");
    const [editingLifxBulb, setEditingLifxBulb] = useState<Resource | null>(null);

    const openAddLifx = (tab: "scan" | "discover" = "scan") => {
        setEditingLifxBulb(null);
        setLifxModalTab(tab);
        setLifxModalOpen(true);
    };

    const openEditLifx = (light: Resource) => {
        setEditingLifxBulb(light);
        setLifxModalOpen(true);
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

    // Group individual lights under their owning Hue Room via metadata.member_light_external_ids
    const { membersByRoomId, unassignedLights } = useMemo(() => {
        const assignedExt = new Set<string>();
        const byRoom = new Map<string, Resource[]>();
        for (const room of rooms) {
            const meta = (room.metadata ?? {}) as Record<string, unknown>;
            const extIds = Array.isArray(meta.member_light_external_ids)
                ? (meta.member_light_external_ids as string[])
                : [];
            const members = lights.filter((l) => extIds.includes(l.external_id));
            members.forEach((m) => assignedExt.add(m.external_id));
            byRoom.set(room.id, members);
        }
        const unassigned = lights.filter((l) => !assignedExt.has(l.external_id));
        return { membersByRoomId: byRoom, unassignedLights: unassigned };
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
        const reachableRooms = rooms.filter((room) => {
            const members = membersByRoomId.get(room.id) ?? [];
            return members.length === 0 || members.some((m) => isLightReachable(m));
        });
        const reachableUnassigned = unassignedLights.filter((l) => isLightReachable(l));
        const reachableLights = lights.filter((l) => isLightReachable(l));
        const targets = rooms.length > 0 ? [...reachableRooms, ...reachableUnassigned] : reachableLights;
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

    return (
        <div className="w-full space-y-4 sm:space-y-5">
            {/* Calm, Human Header */}
            <div className="flex flex-wrap items-center justify-between gap-3">
                <div>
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

                {/* Quick Whole-Home Light Actions + LIFX QR Setup (single-row horizontal scroll on mobile) */}
                <div className="no-scrollbar -mx-4 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-4 sm:mx-0 sm:px-0">
                    <button
                        type="button"
                        onClick={() => openAddLifx("scan")}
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

                    {viewMode === "rooms" && rooms.length > 1 && (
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
                            const currentIds = rooms.map((r) => r.id);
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
                        <div className="grid gap-5 lg:grid-cols-2">
                            {rooms.map((room, index) => (
                                <RoomContainerCard
                                    key={room.id}
                                    room={room}
                                    index={index}
                                    reorderMode={reorderMode}
                                    memberLights={membersByRoomId.get(room.id) ?? []}
                                    householdMembers={householdMembers}
                                    onCommand={dispatch}
                                    onConfigureLight={openEditLifx}
                                    onAssignLight={setAssigningLight}
                                />
                            ))}
                        </div>
                        <DragOverlay dropAnimation={LIGHT_DROP_ANIMATION}>
                            {(source) => {
                                const dragged = rooms.find((r) => r.id === String(source.id));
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

                    {unassignedLights.length > 0 && (
                        <div className="space-y-3">
                            <h2 className="text-[13px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                Other Lights
                            </h2>
                            <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                                {unassignedLights.map((light) => (
                                    <LampTile
                                        key={light.id}
                                        light={light}
                                        members={householdMembers}
                                        onAssign={() => setAssigningLight(light)}
                                        onConfigure={
                                            isLifxLight(light) ? () => openEditLifx(light) : undefined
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
                                onAssign={() => setAssigningLight(light)}
                                onConfigure={isLifxLight(light) ? () => openEditLifx(light) : undefined}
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
                            onAssign={() => setAssigningLight(light)}
                            onConfigure={isLifxLight(light) ? () => openEditLifx(light) : undefined}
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
                    existingRooms={rooms.map((r) => r.name)}
                    initialBulb={editingLifxBulb}
                    initialTab={lifxModalTab}
                />
            )}

            <DeviceAssignmentModal resource={assigningLight} onClose={() => setAssigningLight(null)} />
        </div>
    );
}
