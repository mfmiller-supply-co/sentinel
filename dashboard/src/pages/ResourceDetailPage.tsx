import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ArrowRightLeft,
    ChevronDown,
    ChevronRight,
    Droplets,
    Fan,
    Lamp,
    Lightbulb,
    MessageSquare,
    Minus,
    Pencil,
    PlugZap,
    Plus,
    Sparkles,
    Star,
    Thermometer,
    Volume2,
    WashingMachine,
    Wifi,
    WifiOff,
    Zap,
} from "lucide-react";
import {
    api,
    sentinelQueries,
    SentinelApiError,
    type IntegrationDescriptor,
    type Resource,
    type TrustState,
} from "../api/client";
import { ClimateOrbDial } from "../components/ClimateOrbDial";
import { DeviceAssignmentSection } from "../components/DeviceAssignmentEditor";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import { HatchControlPanel } from "../components/HatchControlPanel";
import {
    DoorbellMessageSheet,
    formatLcdSummary,
    readDoorbellLcd,
    resourceSupportsMessages,
} from "../components/DoorbellMessageSheet";
import {
    COLOR_SWATCHES,
    COLOR_TEMP_PRESETS,
    ColorWheelPad,
    KelvinTempBar,
    LuminousBrightnessBar,
    QUICK_BRIGHTNESS,
    applyOptimisticLightCommand,
    asBool,
    asNum,
    hasCap,
    isLightReachable,
    resolveLightRgb,
    resolveLightRoomName,
    rgbToHsv,
    supportsCommand,
    type HueScene,
} from "../components/LightControls";
import { HueLightEditModal } from "../components/HueLightEditModal";
import { LifxSetupModal } from "../components/LifxSetupModal";
import { RoomPresetModal } from "../components/RoomPresetModal";
import {
    BackLink,
    Badge,
    Button,
    IosSwitch,
    ModalDialog,
    Section,
    SegmentedControl,
    formatAppleHomeMode,
    healthTone,
} from "../components/ui";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { buildLanClientWifiMap, resolveBulbWifiInfo, type BulbWifiInfo } from "../lib/lightNetwork";
import {
    buildRoomPresetCommands,
    presetOrbBackground,
    useCustomLightPresets,
    type CustomLightPreset,
} from "../lib/lightPresets";
import { readFavorites, recordRecentResource, toggleFavoriteResource } from "../navigation/registry";
import { hapticTap } from "../pwa/nativeCapabilities";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";

function hasWifiSetupSupport(r: Resource, descriptor?: IntegrationDescriptor | null): boolean {
    if ((r.kind as string) !== "light" && (r.kind as string) !== "floodlight") return false;
    if (
        descriptor?.setup_flows?.some((fl) => fl.flow_type === "wifi_migrate" || fl.flow_type === "qr_code")
    ) {
        return true;
    }
    const st = typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
    const meta = (r.metadata ?? {}) as Record<string, unknown>;
    return (
        typeof st.ip === "string" ||
        typeof meta.serial === "string" ||
        typeof meta.mac === "string" ||
        typeof meta.wifi_ssid === "string"
    );
}

function canEditLightResource(r: Resource, descriptor?: IntegrationDescriptor | null): boolean {
    if ((r.kind as string) !== "light" && (r.kind as string) !== "floodlight") return false;
    return (
        supportsCommand(r, "light.set_label", descriptor) ||
        supportsCommand(r, "light.set_room", descriptor) ||
        supportsCommand(r, "light.identify", descriptor)
    );
}

const TRUST_STATES: TrustState[] = [
    "discovered",
    "identified",
    "enrolled",
    "authorized",
    "restricted",
    "quarantined",
    "revoked",
];

export interface ResolvedBackLink {
    to: string;
    params?: Record<string, string>;
    search?: Record<string, unknown>;
    label: string;
}

function isZoneLightGroup(group: Resource): boolean {
    const meta = (group.metadata ?? {}) as Record<string, unknown>;
    const st = (typeof group.state === "object" && group.state !== null ? group.state : {}) as Record<
        string,
        unknown
    >;
    return meta.hue_group_kind === "zone" || st.group_kind === "zone";
}

export function resolveLightBackLink(resource: Resource, allResources: Resource[]): ResolvedBackLink {
    const kind = resource.kind as string;
    if (kind === "light" || kind === "floodlight") {
        const meta = (resource.metadata ?? {}) as Record<string, unknown>;
        const roomCleared = meta.sentinel_room_cleared === true;
        const explicitRoomName = roomCleared ? "" : resolveLightRoomName(resource).trim();
        const lightGroups = allResources.filter((r) => (r.kind as string) === "light_group");

        // Sort non-zone rooms before zones so real rooms always win over overlapping zones.
        const orderedGroups = [...lightGroups].sort(
            (a, b) => Number(isZoneLightGroup(a)) - Number(isZoneLightGroup(b)),
        );

        // 1. Prefer an explicit room name match (handles cross-provider rooms like LIFX/Matter/Govee in a Hue room)
        if (explicitRoomName) {
            const targetKey = explicitRoomName.toLowerCase();
            const byName = orderedGroups.find((g) => g.name.trim().toLowerCase() === targetKey);
            if (byName) {
                return {
                    to: "/resources/$resourceId",
                    params: { resourceId: byName.id },
                    label: byName.name,
                };
            }
        }

        // 2. Fallback to LightGroup membership by member_light_external_ids
        if (!roomCleared) {
            const byMember = orderedGroups.find((g) => {
                if (g.integration_instance_id !== resource.integration_instance_id) return false;
                const gMeta = (g.metadata ?? {}) as Record<string, unknown>;
                const extIds = Array.isArray(gMeta.member_light_external_ids)
                    ? (gMeta.member_light_external_ids as string[])
                    : [];
                return extIds.includes(resource.external_id);
            });
            if (byMember) {
                return {
                    to: "/resources/$resourceId",
                    params: { resourceId: byMember.id },
                    label: byMember.name,
                };
            }
        }

        // 3. Virtual room (assigned room name with no provider LightGroup yet) -> filter /lights to that room
        if (explicitRoomName) {
            return {
                to: "/lights",
                search: { room: explicitRoomName.toLowerCase() },
                label: explicitRoomName,
            };
        }

        return { to: "/lights", label: "Lights" };
    }
    return backLinkForKind(kind);
}

function backLinkForKind(kind: string): ResolvedBackLink {
    if (kind === "light" || kind === "floodlight" || kind === "light_group") {
        return { to: "/lights", label: "Lights" };
    }
    if (kind === "thermostat" || kind === "sensor") {
        return { to: "/climate", label: "Climate" };
    }
    if (kind === "outlet" || kind === "switch" || kind === "appliance") {
        return { to: "/appliances", label: "Devices" };
    }
    if (kind === "camera" || kind === "doorbell") {
        return { to: "/security", label: "Cameras" };
    }
    return { to: "/resources", label: "Resources" };
}

function scheduleDomainForKind(resource: Resource): "lights" | "climate" | "plugs" | "doorbells" | null {
    const kind = resource.kind as string;
    if (kind === "light" || kind === "floodlight" || kind === "light_group") return "lights";
    if (kind === "thermostat") return "climate";
    if (kind === "outlet" || kind === "switch") return "plugs";
    if (kind === "doorbell") return "doorbells";
    if (kind === "appliance" && hasCap(resource, "switchable")) return "plugs";
    return null;
}

function LightHeroControl({
    resource,
    stateObj,
    currentRoom = "",
    wifiInfo = null,
    supportsWifiConfig = false,
    canEdit = false,
    blinking = false,
    onEdit,
    onOpenWifi,
    onBlink,
    customPresets = [],
    onApplyCustomPreset,
    onOpenSavePreset,
    onCommand,
}: {
    resource: Resource;
    stateObj: Record<string, unknown>;
    currentRoom?: string;
    wifiInfo?: BulbWifiInfo | null;
    supportsWifiConfig?: boolean;
    canEdit?: boolean;
    blinking?: boolean;
    onEdit?: () => void;
    onOpenWifi?: () => void;
    onBlink?: () => void;
    customPresets?: CustomLightPreset[];
    onApplyCustomPreset?: (preset: CustomLightPreset) => void;
    onOpenSavePreset?: () => void;
    onCommand: (command_name: string, input: Record<string, unknown>) => void;
}) {
    const isGroup = (resource.kind as string) === "light_group";
    const reachable = isGroup || isLightReachable(resource);
    const serverOn = asBool(stateObj.on) ?? false;
    const serverBri = asNum(stateObj.brightness) ?? (serverOn ? 100 : 0);
    const serverBriRounded = Math.round(serverBri);
    const colorTempK = asNum(stateObj.color_temp_k);
    const scenes = Array.isArray(stateObj.scenes) ? (stateObj.scenes as HueScene[]) : [];
    const activeScene = typeof stateObj.active_scene === "string" ? stateObj.active_scene : null;
    const supportsDim = isGroup || hasCap(resource, "dimmable");
    const supportsCT = hasCap(resource, "color_temp_control");
    const supportsColor = hasCap(resource, "color_control");

    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2200);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBriRounded, 2200);
    const [selectedScene, setOptScene] = useOptimisticValue<string | null>(activeScene, 2200);

    const studioTabs = useMemo<Array<{ value: "color" | "white" | "scenes"; label: string }>>(() => {
        const list: Array<{ value: "color" | "white" | "scenes"; label: string }> = [];
        if (supportsColor) list.push({ value: "color", label: "Color" });
        if (supportsCT) list.push({ value: "white", label: "White" });
        const totalPresets = scenes.length + (isGroup ? customPresets.length : 0);
        if (totalPresets > 0 || (isGroup && onOpenSavePreset)) {
            list.push({
                value: "scenes",
                label: totalPresets > 0 ? `Presets (${totalPresets})` : "Presets",
            });
        }
        return list;
    }, [customPresets.length, isGroup, onOpenSavePreset, scenes.length, supportsCT, supportsColor]);

    const defaultTab: "color" | "white" | "scenes" =
        (scenes.length > 0 || customPresets.length > 0) && isGroup
            ? "scenes"
            : supportsColor && stateObj.color_mode === "hs"
              ? "color"
              : supportsCT
                ? "white"
                : supportsColor
                  ? "color"
                  : "scenes";
    const [studioTab, setStudioTab] = useState<"color" | "white" | "scenes">(defaultTab);
    const activeTab = studioTabs.some((t) => t.value === studioTab)
        ? studioTab
        : (studioTabs[0]?.value ?? "white");

    const rgb = resolveLightRgb({ ...resource, state: stateObj });
    const [r, g, b] = rgb;
    const [derivedHue, derivedSat] = rgbToHsv(r, g, b);
    const currentHue = asNum(stateObj.hue) ?? derivedHue;
    const currentSat = asNum(stateObj.saturation) ?? derivedSat;
    const effectiveOn = reachable && isOn;
    const glowOpacity = effectiveOn ? Math.max(0.14, (brightness / 100) * 0.34) : 0;

    const handlePowerToggle = (next: boolean) => {
        if (!reachable) return;
        hapticTap("light");
        setOptOn(next);
        if (next && brightness === 0) setOptBri(100);
        onCommand("switch.set_state", { on: next });
    };

    return (
        <section
            className="space-y-5 overflow-hidden rounded-[26px] border p-5 shadow-[var(--shadow-sm)] transition-all duration-300 sm:p-6"
            style={{
                borderColor: !reachable
                    ? "color-mix(in srgb, var(--status-warn) 42%, transparent)"
                    : effectiveOn
                      ? `rgba(${r},${g},${b},0.5)`
                      : "var(--border-subtle)",
                background: effectiveOn
                    ? `radial-gradient(ellipse at 20% 0%, rgba(${r},${g},${b},${glowOpacity.toFixed(2)}), transparent 65%), var(--bg-surface)`
                    : "var(--bg-surface)",
            }}
        >
            {/* Illuminated Hero Row: Interactive Power Orb + Status + Switch */}
            <div className="flex items-center justify-between gap-4">
                <div className="flex min-w-0 items-center gap-4">
                    <button
                        type="button"
                        disabled={!reachable}
                        onClick={() => handlePowerToggle(!effectiveOn)}
                        aria-label={effectiveOn ? `Turn off ${resource.name}` : `Turn on ${resource.name}`}
                        className="flex h-16 w-16 shrink-0 cursor-pointer items-center justify-center rounded-[22px] border transition active:scale-95 disabled:cursor-default"
                        style={
                            !reachable
                                ? {
                                      borderColor: "color-mix(in srgb, var(--status-warn) 42%, transparent)",
                                      backgroundColor: "var(--status-warn-bg)",
                                      color: "var(--status-warn)",
                                  }
                                : effectiveOn
                                  ? {
                                        borderColor: `rgba(${r},${g},${b},0.65)`,
                                        backgroundColor: `rgba(${r},${g},${b},0.24)`,
                                        color: `rgb(${r},${g},${b})`,
                                        boxShadow: `0 0 36px rgba(${r},${g},${b},0.42)`,
                                    }
                                  : {
                                        borderColor: "var(--border-subtle)",
                                        backgroundColor: "var(--bg-subtle)",
                                        color: "var(--text-muted)",
                                    }
                        }
                    >
                        {!reachable ? (
                            <WifiOff className="h-7 w-7" />
                        ) : isGroup ? (
                            <Lightbulb className="h-8 w-8" />
                        ) : (
                            <Lamp className="h-8 w-8" />
                        )}
                    </button>
                    <div className="min-w-0">
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[28px] leading-none font-bold tracking-tight tabular-nums text-[var(--text-primary)]">
                                {!reachable ? "Offline" : effectiveOn ? `${brightness || 100}%` : "Off"}
                            </span>
                            {colorTempK !== null && effectiveOn && stateObj.color_mode !== "hs" && (
                                <Badge tone="neutral">{Math.round(colorTempK)}K</Badge>
                            )}
                            {!reachable && <Badge tone="warn">No Power</Badge>}
                        </div>
                        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-xs text-[var(--text-muted)]">
                            <span className="truncate">
                                {[resource.manufacturer, resource.model ?? (isGroup ? "Room" : "Light")]
                                    .filter(Boolean)
                                    .join(" · ")}
                            </span>
                            {!isGroup && <Badge tone="neutral">{currentRoom || "No Room"}</Badge>}
                            {wifiInfo && (
                                <span
                                    title={`Wi-Fi: ${wifiInfo.displayLabel}${wifiInfo.vlan ? ` (VLAN ${wifiInfo.vlan})` : ""}${wifiInfo.ip ? ` · ${wifiInfo.ip}` : ""}`}
                                    className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-[10.5px] font-semibold ${
                                        wifiInfo.isIot
                                            ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 text-[var(--text-secondary)]"
                                    }`}
                                >
                                    <Wifi className="h-2.5 w-2.5 shrink-0" />
                                    {wifiInfo.displayLabel}
                                </span>
                            )}
                        </div>
                    </div>
                </div>

                <IosSwitch
                    checked={effectiveOn}
                    disabled={!reachable}
                    ariaLabel={`Toggle ${resource.name}`}
                    onChange={handlePowerToggle}
                />
            </div>

            {/* Tactile Brightness Slider + Quick Steps */}
            {supportsDim && reachable && (
                <div className="space-y-2.5">
                    <LuminousBrightnessBar
                        value={brightness}
                        isOn={effectiveOn}
                        label={resource.name}
                        rgb={rgb}
                        onCommit={(next) => {
                            setOptBri(next);
                            setOptOn(next > 0);
                            onCommand("light.set_brightness", { brightness: next });
                        }}
                    />
                    <div className="grid grid-cols-4 gap-2">
                        {QUICK_BRIGHTNESS.map((pct) => (
                            <button
                                key={pct}
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setOptBri(pct);
                                    setOptOn(true);
                                    onCommand("light.set_brightness", { brightness: pct });
                                }}
                                className={`min-h-[34px] cursor-pointer rounded-full border font-mono text-xs font-semibold transition active:scale-95 ${
                                    effectiveOn && Math.abs((brightness || 100) - pct) <= 4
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

            {/* Segmented Lighting Studio: Color Canvas | White Kelvin | Scene Cards */}
            {reachable && studioTabs.length > 0 && (
                <div className="space-y-4 border-t border-[var(--border-subtle)]/70 pt-4">
                    {studioTabs.length > 1 && (
                        <SegmentedControl<"color" | "white" | "scenes">
                            ariaLabel="Light studio mode"
                            value={activeTab}
                            onChange={setStudioTab}
                            tone="accent"
                            className="w-full"
                            options={studioTabs}
                        />
                    )}

                    {activeTab === "color" && supportsColor && (
                        <div className="space-y-4">
                            <ColorWheelPad
                                currentHue={currentHue}
                                currentSat={currentSat}
                                label={resource.name}
                                onCommit={(hue, saturation) => {
                                    setOptOn(true);
                                    onCommand("light.set_color", { hue, saturation });
                                }}
                            />
                            <div className="grid grid-cols-4 gap-2 sm:grid-cols-8">
                                {COLOR_SWATCHES.map((sw) => (
                                    <button
                                        key={sw.name}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setOptOn(true);
                                            onCommand("light.set_color", {
                                                hue: sw.hue,
                                                saturation: sw.sat,
                                            });
                                        }}
                                        className="group/sw flex cursor-pointer flex-col items-center gap-1.5 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 px-2 py-2.5 text-[10.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        <span
                                            className="h-6 w-6 rounded-full border border-white/25 shadow-sm transition-transform group-hover/sw:scale-110"
                                            style={{ backgroundColor: sw.hex }}
                                        />
                                        <span className="max-w-full truncate">{sw.name}</span>
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {activeTab === "white" && supportsCT && (
                        <div className="space-y-3.5">
                            <KelvinTempBar
                                currentK={colorTempK}
                                label={resource.name}
                                onCommitK={(k) => {
                                    setOptOn(true);
                                    onCommand("light.set_color_temp", { color_temp_k: k });
                                }}
                            />
                            <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                                {COLOR_TEMP_PRESETS.map((ct) => {
                                    const active =
                                        effectiveOn &&
                                        colorTempK !== null &&
                                        Math.abs(colorTempK - ct.k) <= 250;
                                    return (
                                        <button
                                            key={ct.k}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setOptOn(true);
                                                onCommand("light.set_color_temp", { color_temp_k: ct.k });
                                            }}
                                            className={`flex min-h-[54px] cursor-pointer items-center gap-2.5 rounded-2xl border px-3 py-2 text-left transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)]/35 text-[var(--text-primary)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <span
                                                className="h-6 w-6 shrink-0 rounded-full border border-black/15 shadow-sm"
                                                style={{ backgroundColor: ct.swatch }}
                                            />
                                            <div className="min-w-0">
                                                <div className="truncate text-xs font-semibold">
                                                    {ct.label}
                                                </div>
                                                <div className="font-mono text-[10px] text-[var(--text-muted)]">
                                                    {ct.k}K
                                                </div>
                                            </div>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {activeTab === "scenes" &&
                        (scenes.length > 0 ||
                            (isGroup && (customPresets.length > 0 || onOpenSavePreset))) && (
                            <div className="space-y-3">
                                {isGroup && onOpenSavePreset && (
                                    <div className="flex items-center justify-between gap-2">
                                        <span className="text-xs font-medium text-[var(--text-muted)]">
                                            Tap a preset to apply across {resource.name}
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                onOpenSavePreset();
                                            }}
                                            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/30 px-3 text-xs font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]/50 active:scale-95"
                                        >
                                            <Plus className="h-3.5 w-3.5" />
                                            Save Preset
                                        </button>
                                    </div>
                                )}
                                <div className="grid grid-cols-2 gap-2.5 sm:grid-cols-3">
                                    {isGroup &&
                                        customPresets.map((preset) => {
                                            const presetKey = `custom:${preset.id}`;
                                            const active = selectedScene === presetKey;
                                            return (
                                                <button
                                                    key={presetKey}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        setOptOn(true);
                                                        setOptBri(preset.brightness);
                                                        setOptScene(presetKey);
                                                        onApplyCustomPreset?.(preset);
                                                    }}
                                                    className={`flex min-h-[64px] cursor-pointer flex-col justify-between gap-2 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                                                        active
                                                            ? "border-[var(--accent)] ring-1 ring-[var(--accent)] bg-[var(--accent-soft)]/25"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 hover:border-[var(--border-strong)]"
                                                    }`}
                                                >
                                                    <div className="flex items-center justify-between gap-2">
                                                        <span
                                                            className="h-5 w-5 rounded-full border border-white/25 shadow-xs"
                                                            style={{
                                                                background: presetOrbBackground(preset.stops),
                                                            }}
                                                        />
                                                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--text-muted)]">
                                                            {preset.brightness}%
                                                        </span>
                                                    </div>
                                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                        {preset.name}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    {scenes.map((sc) => {
                                        const active = selectedScene === sc.id;
                                        const palette = Array.isArray(sc.colors) ? sc.colors.slice(0, 3) : [];
                                        const grad =
                                            palette.length >= 2
                                                ? `linear-gradient(135deg, ${palette[0]}40 0%, ${palette[1]}28 100%)`
                                                : palette[0]
                                                  ? `radial-gradient(circle at 20% 20%, ${palette[0]}38, transparent 70%)`
                                                  : undefined;
                                        return (
                                            <button
                                                key={sc.id}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    setOptOn(true);
                                                    setOptScene(sc.id);
                                                    onCommand("scene.activate", { scene_id: sc.id });
                                                }}
                                                style={{ backgroundImage: grad }}
                                                className={`flex min-h-[64px] cursor-pointer flex-col justify-between gap-2 rounded-2xl border p-3 text-left transition active:scale-[0.98] ${
                                                    active
                                                        ? "border-[var(--accent)] ring-1 ring-[var(--accent)] bg-[var(--accent-soft)]/25"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 hover:border-[var(--border-strong)]"
                                                }`}
                                            >
                                                <div className="flex items-center justify-between gap-2">
                                                    {palette.length > 0 ? (
                                                        <span className="flex -space-x-1">
                                                            {palette.map((hex, i) => (
                                                                <span
                                                                    key={`${sc.id}-${i}`}
                                                                    className="h-4 w-4 rounded-full border border-white/25 shadow-xs"
                                                                    style={{ backgroundColor: hex }}
                                                                />
                                                            ))}
                                                        </span>
                                                    ) : (
                                                        <Sparkles className="h-4 w-4 text-[var(--accent)]" />
                                                    )}
                                                    {active && (
                                                        <span className="rounded-full bg-[var(--accent)] px-1.5 py-0.5 text-[9.5px] font-bold uppercase text-[var(--accent-fg)]">
                                                            Active
                                                        </span>
                                                    )}
                                                </div>
                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                    {sc.name}
                                                </span>
                                            </button>
                                        );
                                    })}
                                </div>
                            </div>
                        )}
                </div>
            )}

            {/* Quick Bulb Management Strip */}
            {!isGroup && canEdit && (
                <div className="flex flex-wrap items-center gap-2 border-t border-[var(--border-subtle)]/70 pt-3.5">
                    {onEdit && (
                        <Button size="sm" variant="secondary" onClick={onEdit} className="min-h-[36px]">
                            <Pencil className="h-3.5 w-3.5" />
                            Edit Name &amp; Room
                        </Button>
                    )}
                    {onBlink && (
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={blinking || !reachable}
                            onClick={onBlink}
                            className="min-h-[36px]"
                        >
                            <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                            {blinking ? "Blinking…" : "Blink Bulb"}
                        </Button>
                    )}
                    {supportsWifiConfig && onOpenWifi && (
                        <Button size="sm" variant="secondary" onClick={onOpenWifi} className="min-h-[36px]">
                            <ArrowRightLeft className="h-3.5 w-3.5 text-[var(--accent)]" />
                            {wifiInfo?.isIot ? "Wi-Fi Settings" : "Move to IoT Wi-Fi"}
                        </Button>
                    )}
                </div>
            )}
        </section>
    );
}

function PlugHeroControl({
    resource,
    stateObj,
    onCommand,
}: {
    resource: Resource;
    stateObj: Record<string, unknown>;
    onCommand: (command_name: string, input: Record<string, unknown>) => void;
}) {
    const serverOn = asBool(stateObj.on) ?? false;
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2200);
    const watts = asNum(stateObj.power_w) ?? asNum(stateObj.power_watts);
    const volts = asNum(stateObj.voltage_v);

    return (
        <section className="flex flex-wrap items-center justify-between gap-4 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sm)] sm:p-6">
            <div className="flex items-center gap-3.5">
                <div
                    className={`flex h-14 w-14 items-center justify-center rounded-2xl border ${
                        isOn
                            ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                    }`}
                >
                    <PlugZap className="h-7 w-7" />
                </div>
                <div>
                    <div className="flex flex-wrap items-center gap-2">
                        <span className="font-mono text-[22px] font-semibold text-[var(--text-primary)]">
                            {isOn ? "On" : "Off"}
                        </span>
                        {watts !== null && (
                            <Badge tone="accent">
                                <Zap className="h-3 w-3" />
                                {watts.toFixed(1)} W
                            </Badge>
                        )}
                        {volts !== null && <Badge tone="neutral">{volts.toFixed(0)} V</Badge>}
                    </div>
                    <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                        {[resource.manufacturer, resource.model ?? "Smart Plug"].filter(Boolean).join(" · ")}
                    </p>
                </div>
            </div>

            <IosSwitch
                checked={isOn}
                ariaLabel={`Toggle ${resource.name}`}
                onChange={(next) => {
                    setOptOn(next);
                    onCommand("switch.set_state", { on: next });
                }}
            />
        </section>
    );
}

function ThermostatHeroControl({
    name,
    stateObj,
    onCommand,
}: {
    name: string;
    stateObj: Record<string, unknown>;
    onCommand: (command_name: string, input: Record<string, unknown>) => void;
}) {
    const curF = asNum(stateObj.temp_f) ?? asNum(stateObj.current_temp_f);
    const serverTarget = Math.round(asNum(stateObj.target_temp_f) ?? 70);
    const heatSetpointF = Math.round(asNum(stateObj.heat_setpoint_f) ?? 68);
    const coolSetpointF = Math.round(asNum(stateObj.cool_setpoint_f) ?? 74);
    const mode = typeof stateObj.mode === "string" ? stateObj.mode.toLowerCase() : "heat";
    const hvacState = typeof stateObj.hvac_state === "string" ? stateObj.hvac_state.toLowerCase() : "idle";
    const humidity = asNum(stateObj.humidity_pct);
    const [targetF, setOptTarget] = useOptimisticValue<number>(serverTarget, 3000);

    const commit = (next: number) => {
        setOptTarget(next);
        onCommand("climate.set_target_temperature", { target_temp_f: next });
    };

    const step = (delta: number) => {
        commit(Math.max(50, Math.min(88, targetF + delta)));
    };

    return (
        <section className="sentinel-surface-card space-y-5 overflow-hidden rounded-[26px] p-5 sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2 text-xs text-[var(--text-muted)]">
                    <Thermometer className="h-4 w-4 text-[var(--accent)]" />
                    <span className="font-medium capitalize text-[var(--text-secondary)]">{mode} mode</span>
                    {humidity !== null && <span>· {Math.round(humidity)}% RH</span>}
                </div>
                {hvacState !== "idle" && (
                    <Badge tone={hvacState === "heating" ? "accent" : "info"}>{hvacState}</Badge>
                )}
            </div>

            <ClimateOrbDial
                name={name}
                currentTempF={curF}
                targetTempF={targetF}
                heatSetpointF={heatSetpointF}
                coolSetpointF={coolSetpointF}
                mode={mode}
                hvacState={hvacState}
                onCommitTarget={commit}
                onStepTarget={step}
            />

            <SegmentedControl<"heat" | "cool" | "auto" | "off">
                value={
                    mode === "heat" || mode === "cool" || mode === "auto" || mode === "off" ? mode : "heat"
                }
                onChange={(m) => onCommand("climate.set_mode", { mode: m })}
                size="md"
                tone="accent"
                ariaLabel="Thermostat mode"
                className="w-full"
                options={[
                    { value: "heat", label: "Heat" },
                    { value: "cool", label: "Cool" },
                    { value: "auto", label: "Auto" },
                    { value: "off", label: "Off" },
                ]}
            />
        </section>
    );
}

function ApplianceHeroControl({
    resource,
    stateObj,
    onCommand,
}: {
    resource: Resource;
    stateObj: Record<string, unknown>;
    onCommand: (command_name: string, input: Record<string, unknown>) => void;
}) {
    const appType = typeof stateObj.appliance_type === "string" ? stateObj.appliance_type : "appliance";
    const isFanLike = appType === "air_purifier" || appType === "fan";
    const isHumidifierLike = appType === "dehumidifier" || appType === "humidifier";
    const isSoundMachine = hasCap(resource, "sound_machine") || appType === "sound_machine";
    const serverOn = asBool(stateObj.on) ?? stateObj.operation_state === "running";
    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2200);
    const fanPct = asNum(stateObj.percentage);
    const presetMode = typeof stateObj.preset_mode === "string" ? stateObj.preset_mode : null;
    const presetModes = Array.isArray(stateObj.preset_modes)
        ? stateObj.preset_modes.filter((m): m is string => typeof m === "string")
        : [];
    const targetHum = asNum(stateObj.target_humidity);
    const currentHum = asNum(stateObj.current_humidity);
    const minHum = asNum(stateObj.min_humidity) ?? 30;
    const maxHum = asNum(stateObj.max_humidity) ?? 80;
    const humMode = typeof stateObj.mode === "string" ? stateObj.mode : null;
    const availableModes = Array.isArray(stateObj.available_modes)
        ? stateObj.available_modes.filter((m): m is string => typeof m === "string")
        : [];

    return (
        <section className="space-y-4 rounded-[24px] border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-5 shadow-[var(--shadow-sm)] sm:p-6">
            <div className="flex flex-wrap items-center justify-between gap-4">
                <div className="flex items-center gap-3.5">
                    <div
                        className={`flex h-14 w-14 items-center justify-center rounded-2xl border ${
                            isOn
                                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        {isSoundMachine ? (
                            <Volume2 className="h-7 w-7" />
                        ) : isFanLike ? (
                            <Fan className="h-7 w-7" />
                        ) : isHumidifierLike ? (
                            <Droplets className="h-7 w-7" />
                        ) : (
                            <WashingMachine className="h-7 w-7" />
                        )}
                    </div>
                    <div>
                        <div className="flex flex-wrap items-center gap-2">
                            <span className="font-mono text-[22px] font-semibold text-[var(--text-primary)]">
                                {isOn ? "On" : "Off"}
                            </span>
                            {isFanLike && fanPct !== null && isOn && (
                                <Badge tone="accent">{Math.round(fanPct)}% speed</Badge>
                            )}
                            {isHumidifierLike && currentHum !== null && (
                                <Badge tone="info">{Math.round(currentHum)}% RH</Badge>
                            )}
                        </div>
                        <p className="mt-0.5 text-xs text-[var(--text-muted)]">
                            {[resource.manufacturer, resource.model ?? appType].filter(Boolean).join(" · ")}
                        </p>
                    </div>
                </div>

                {hasCap(resource, "switchable") && (
                    <IosSwitch
                        checked={isOn}
                        ariaLabel={`Toggle ${resource.name}`}
                        onChange={(next) => {
                            setOptOn(next);
                            onCommand("switch.set_state", { on: next });
                        }}
                    />
                )}
            </div>

            {isSoundMachine && (
                <div className="border-t border-[var(--border-subtle)] pt-2">
                    <HatchControlPanel state={stateObj} onCommand={onCommand} defaultTab="routines" />
                </div>
            )}

            {isFanLike && (
                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="grid grid-cols-4 gap-2">
                        {[25, 50, 75, 100].map((pct) => (
                            <button
                                key={pct}
                                type="button"
                                onClick={() =>
                                    onCommand("appliance.control", {
                                        action: "set_percentage",
                                        percentage: pct,
                                    })
                                }
                                className={`min-h-[38px] cursor-pointer rounded-xl border font-mono text-xs font-semibold transition active:scale-95 ${
                                    isOn && fanPct !== null && Math.abs(fanPct - pct) <= 10
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {pct}%
                            </button>
                        ))}
                    </div>
                    {presetModes.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {presetModes.map((pm) => (
                                <button
                                    key={pm}
                                    type="button"
                                    onClick={() =>
                                        onCommand("appliance.control", {
                                            action: "set_preset_mode",
                                            mode: pm,
                                        })
                                    }
                                    className={`min-h-[36px] cursor-pointer rounded-full border px-3.5 text-xs font-semibold capitalize transition ${
                                        presetMode === pm
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    {pm}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}

            {isHumidifierLike && targetHum !== null && (
                <div className="space-y-3 border-t border-[var(--border-subtle)] pt-4">
                    <div className="flex items-center justify-between rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-4 py-3">
                        <span className="text-xs font-medium text-[var(--text-secondary)]">
                            Target Humidity
                        </span>
                        <div className="inline-flex items-center gap-2">
                            <button
                                type="button"
                                aria-label="Decrease target humidity"
                                onClick={() =>
                                    onCommand("appliance.control", {
                                        action: "set_humidity",
                                        humidity: Math.max(minHum, Math.round(targetHum) - 5),
                                    })
                                }
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <Minus className="h-4 w-4" />
                            </button>
                            <span className="min-w-[52px] text-center font-mono text-base font-semibold text-[var(--accent)]">
                                {Math.round(targetHum)}%
                            </span>
                            <button
                                type="button"
                                aria-label="Increase target humidity"
                                onClick={() =>
                                    onCommand("appliance.control", {
                                        action: "set_humidity",
                                        humidity: Math.min(maxHum, Math.round(targetHum) + 5),
                                    })
                                }
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                <Plus className="h-4 w-4" />
                            </button>
                        </div>
                    </div>
                    {availableModes.length > 0 && (
                        <div className="flex flex-wrap gap-2">
                            {availableModes.map((m) => (
                                <button
                                    key={m}
                                    type="button"
                                    onClick={() =>
                                        onCommand("appliance.control", { action: "set_mode", mode: m })
                                    }
                                    className={`min-h-[36px] cursor-pointer rounded-full border px-3.5 text-xs font-semibold capitalize transition ${
                                        humMode === m
                                            ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                    }`}
                                >
                                    {m}
                                </button>
                            ))}
                        </div>
                    )}
                </div>
            )}
        </section>
    );
}

export function ResourceDetailPage({ resourceId }: { resourceId: string }) {
    const qc = useQueryClient();
    const [favorites, setFavorites] = useState<string[]>(() => readFavorites());
    const [showDiagnostics, setShowDiagnostics] = useState(false);
    const [editWifiTarget, setEditWifiTarget] = useState<{
        bulb: Resource;
        expandWifi: boolean;
    } | null>(null);
    const [editGenericTarget, setEditGenericTarget] = useState<Resource | null>(null);
    const [blinkingBulb, setBlinkingBulb] = useState(false);
    const [doorbellSheet, setDoorbellSheet] = useState<{
        open: boolean;
        tab: "screen" | "voice" | "timers";
    }>({ open: false, tab: "screen" });
    const [confirmPending, setConfirmPending] = useState<{
        command_name: string;
        input: Record<string, unknown>;
        token: string;
        reason: string;
    } | null>(null);

    const { data: resource, isLoading } = useQuery({
        queryKey: ["resource", resourceId],
        queryFn: () => api.getResource(resourceId),
    });
    const { data: allResources = [] } = useQuery(sentinelQueries.resources());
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
    const wifiMap = useMemo(
        () => buildLanClientWifiMap(lanClientsResp?.clients ?? [], allResources),
        [lanClientsResp, allResources],
    );
    const existingLightRooms = useMemo(() => {
        const seen = new Set<string>();
        const names: string[] = [];
        for (const r of allResources) {
            if ((r.kind as string) !== "light_group") continue;
            const n = r.name.trim();
            if (!n || seen.has(n.toLowerCase())) continue;
            seen.add(n.toLowerCase());
            names.push(n);
        }
        return names;
    }, [allResources]);

    const resolveRoomForLight = (light: Resource): string => {
        return resolveLightRoomName(light, allResources);
    };
    const { data: liveStates = [] } = useQuery({ queryKey: ["live-state"], queryFn: api.listLiveState });
    const { data: events = [] } = useQuery({
        queryKey: ["events", resourceId],
        queryFn: () => api.listEvents({ resource_id: resourceId, limit: 25 }),
    });
    const { data: commands = [] } = useQuery({ queryKey: ["commands"], queryFn: api.listCommands });
    const [presetModalOpen, setPresetModalOpen] = useState(false);
    const {
        presets: customPresets,
        savePreset: saveCustomPreset,
        deletePreset: deleteCustomPreset,
    } = useCustomLightPresets();

    useEffect(() => {
        if (resource) {
            recordRecentResource(resource.id, resource.name);
            useAppContextStore.getState().setEntity({
                kind: "device",
                id: resource.id,
                label: resource.name,
                subtitle: String(resource.kind),
            });
        } else {
            useAppContextStore.getState().setEntity(null);
        }
    }, [resource]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    const execMutation = useMutation({
        mutationFn: (payload: {
            command_name: string;
            input: Record<string, unknown>;
            resource_id?: string;
            confirmation_token?: string;
        }) =>
            api.executeCommand({
                command_name: payload.command_name,
                resource_id: payload.resource_id ?? resourceId,
                input: payload.input,
                confirmation_token: payload.confirmation_token,
            }),
        onMutate: async (payload) => {
            const targetId = payload.resource_id ?? resourceId;
            await qc.cancelQueries({ queryKey: ["resources"] });
            await qc.cancelQueries({ queryKey: ["resource", resourceId] });
            await qc.cancelQueries({ queryKey: ["live-state"] });

            const prevResources = qc.getQueryData<Resource[]>(["resources"]);
            const prevResource = qc.getQueryData<Resource>(["resource", resourceId]);
            const prevLive = qc.getQueryData<
                Array<{ resource_id: string; observed_state: Record<string, unknown> }>
            >(["live-state"]);

            const nextResources = applyOptimisticLightCommand(prevResources, {
                command_name: payload.command_name,
                resource_id: targetId,
                input: payload.input,
            });
            if (nextResources) {
                qc.setQueryData<Resource[]>(["resources"], nextResources);
            }
            const updatedTarget =
                nextResources?.find((r) => r.id === targetId) ??
                (targetId === resourceId && prevResource
                    ? applyOptimisticLightCommand([prevResource], {
                          command_name: payload.command_name,
                          resource_id: targetId,
                          input: payload.input,
                      })?.[0]
                    : undefined);

            if (targetId === resourceId && updatedTarget) {
                qc.setQueryData<Resource>(["resource", resourceId], updatedTarget);
            }
            if (updatedTarget && prevLive) {
                qc.setQueryData(
                    ["live-state"],
                    prevLive.map((ls) =>
                        ls.resource_id === targetId
                            ? {
                                  ...ls,
                                  observed_state: {
                                      ...(typeof ls.observed_state === "object" && ls.observed_state
                                          ? ls.observed_state
                                          : {}),
                                      ...(typeof updatedTarget.state === "object" && updatedTarget.state
                                          ? (updatedTarget.state as Record<string, unknown>)
                                          : {}),
                                  },
                              }
                            : ls,
                    ),
                );
            }
            return { prevResources, prevResource, prevLive };
        },
        onSuccess: () => {
            setConfirmPending(null);
            void qc.invalidateQueries({ queryKey: ["resource", resourceId] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["live-state"] });
        },
        onError: (err, vars, ctx) => {
            if (ctx?.prevResources) qc.setQueryData(["resources"], ctx.prevResources);
            if (ctx?.prevResource) qc.setQueryData(["resource", resourceId], ctx.prevResource);
            if (ctx?.prevLive) qc.setQueryData(["live-state"], ctx.prevLive);
            if (
                err instanceof SentinelApiError &&
                err.code === "confirmation_required" &&
                err.confirmationToken
            ) {
                setConfirmPending({
                    command_name: vars.command_name,
                    input: vars.input,
                    token: err.confirmationToken,
                    reason: err.reason ?? err.message,
                });
            } else {
                toast.err(err instanceof Error ? err.message : "Command failed");
            }
        },
    });

    const trustMutation = useMutation({
        mutationFn: (trust: TrustState) => api.updateResourceTrust(resourceId, trust),
        onSuccess: (_data, trust) => {
            toast.ok(`Trust updated to ${trust}`);
            void qc.invalidateQueries({ queryKey: ["resource", resourceId] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["security-posture"] });
        },
    });

    if (isLoading || !resource) {
        return <div className="py-10 text-center text-xs text-[var(--text-muted)]">Loading device...</div>;
    }

    const kind = resource.kind as string;
    const back = resolveLightBackLink(resource, allResources);
    const scheduleDomain = scheduleDomainForKind(resource);
    const isLightKind = kind === "light" || kind === "floodlight" || kind === "light_group";
    const roomMemberLights: Resource[] =
        kind === "light_group"
            ? (() => {
                  const nameKey = resource.name.trim().toLowerCase();
                  const siblingGroups = allResources.filter(
                      (r) => (r.kind as string) === "light_group" && r.name.trim().toLowerCase() === nameKey,
                  );
                  const groupsToCheck = siblingGroups.length > 0 ? siblingGroups : [resource];
                  const seenMemberIds = new Set<string>();
                  const members: Resource[] = [];
                  for (const grp of groupsToCheck) {
                      const meta = (grp.metadata ?? {}) as Record<string, unknown>;
                      const extIds = Array.isArray(meta.member_light_external_ids)
                          ? (meta.member_light_external_ids as string[])
                          : [];
                      for (const r of allResources) {
                          if (seenMemberIds.has(r.id)) continue;
                          if ((r.kind as string) !== "light" && (r.kind as string) !== "floodlight") continue;
                          if (r.integration_instance_id !== grp.integration_instance_id) continue;
                          if (!extIds.includes(r.external_id)) continue;
                          seenMemberIds.add(r.id);
                          members.push(r);
                      }
                  }
                  // Include cross-provider lights (LIFX, Matter, Govee) whose room label matches this room
                  for (const r of allResources) {
                      if (seenMemberIds.has(r.id)) continue;
                      if ((r.kind as string) !== "light" && (r.kind as string) !== "floodlight") continue;
                      const rMeta = (r.metadata ?? {}) as Record<string, unknown>;
                      if (rMeta.sentinel_room_cleared === true) continue;
                      if (resolveLightRoomName(r).trim().toLowerCase() === nameKey) {
                          seenMemberIds.add(r.id);
                          members.push(r);
                      }
                  }
                  return members;
              })()
            : [];
    const applyCustomPresetToRoom = (preset: CustomLightPreset) => {
        const nameKey = resource.name.trim().toLowerCase();
        const siblingGroupIds = allResources
            .filter((r) => (r.kind as string) === "light_group" && r.name.trim().toLowerCase() === nameKey)
            .map((r) => r.id);
        const plans = buildRoomPresetCommands(
            preset,
            roomMemberLights,
            siblingGroupIds.length > 0 ? siblingGroupIds : [resource.id],
        );
        for (const plan of plans) {
            execMutation.mutate({
                resource_id: plan.resource_id,
                command_name: plan.command_name,
                input: plan.input,
            });
        }
        toast.ok(`Applied "${preset.name}" to ${resource.name}`);
    };
    const isPlugKind = kind === "outlet" || kind === "switch";
    const isThermostatKind = kind === "thermostat";
    const isApplianceKind = kind === "appliance";
    const isDoorbellMsgKind = resourceSupportsMessages(resource);
    const hasHeroControl =
        isLightKind || isPlugKind || isThermostatKind || isApplianceKind || isDoorbellMsgKind;

    const live = liveStates.find((s) => s.resource_id === resource.id);
    const isFav = favorites.includes(resource.id);
    const ah = formatAppleHomeMode(resource.apple_home_mode);
    const applicableCommands = commands.filter(
        (c) =>
            c.required_capability && resource.capabilities.some((cap) => cap.kind === c.required_capability),
    );
    const stateObj = (live?.observed_state ?? resource.state) as Record<string, unknown>;
    const dispatch = (command_name: string, input: Record<string, unknown>) =>
        execMutation.mutate({ command_name, input });

    const resourceDescriptor = descriptorByInstance.get(resource.integration_instance_id);
    const hasWifiMgmt = hasWifiSetupSupport(resource, resourceDescriptor);
    const hasWifiFlows = Boolean(
        resourceDescriptor?.setup_flows?.some(
            (fl) => fl.flow_type === "wifi_migrate" || fl.flow_type === "qr_code",
        ),
    );
    const canEditBulb = canEditLightResource(resource, resourceDescriptor);
    const currentBulbRoom = canEditBulb ? resolveRoomForLight(resource) : "";
    const bulbWifiInfo = hasWifiMgmt
        ? resolveBulbWifiInfo(
              {
                  metadata: (resource.metadata ?? {}) as Record<string, unknown>,
                  state: stateObj,
              },
              wifiMap,
          )
        : null;

    const openBulbEditor = (target: Resource, expandWifi = false) => {
        const desc = descriptorByInstance.get(target.integration_instance_id);
        const supportsFlowModal = Boolean(
            desc?.setup_flows?.some((fl) => fl.flow_type === "wifi_migrate" || fl.flow_type === "qr_code"),
        );
        if (expandWifi || (hasWifiSetupSupport(target, desc) && supportsFlowModal)) {
            setEditWifiTarget({ bulb: target, expandWifi });
        } else if (canEditLightResource(target, desc)) {
            setEditGenericTarget(target);
        }
    };

    const handleBlinkCurrentBulb = async () => {
        setBlinkingBulb(true);
        hapticTap("light");
        try {
            await api.executeCommand({
                resource_id: resource.id,
                command_name: "light.identify",
                input: {},
            });
            toast.ok(`Blinked "${resource.name}"`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not blink bulb");
        } finally {
            setBlinkingBulb(false);
        }
    };

    const diagnosticsExpanded = !hasHeroControl || showDiagnostics;

    return (
        <div className="w-full space-y-5 pb-6">
            {/* Clean Back Navigation & Header */}
            <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 space-y-2">
                    <BackLink to={back.to} params={back.params} search={back.search} label={back.label} />
                    <h1 className="hidden truncate text-[24px] font-bold tracking-tight text-[var(--text-primary)] md:block">
                        {resource.name}
                    </h1>
                    <h2 className="truncate text-[20px] font-bold tracking-tight text-[var(--text-primary)] md:hidden">
                        {resource.name}
                    </h2>
                </div>

                <div className="flex shrink-0 items-center gap-2 pt-5">
                    {resource.health !== "healthy" && (
                        <Badge tone={healthTone(resource.health)}>{resource.health}</Badge>
                    )}
                    {canEditBulb && (
                        <button
                            type="button"
                            onClick={() => openBulbEditor(resource, false)}
                            aria-label={`Edit ${resource.name}`}
                            className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--bg-subtle)] px-3.5 text-[13px] font-medium text-[var(--text-primary)] transition hover:bg-[var(--bg-hover)] active:scale-[0.97]"
                        >
                            <Pencil className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Edit
                        </button>
                    )}
                    <button
                        type="button"
                        onClick={() => setFavorites(toggleFavoriteResource(resource.id))}
                        aria-label={isFav ? "Unpin device" : "Pin device"}
                        className={`inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full px-3.5 text-[13px] font-medium transition active:scale-[0.97] ${
                            isFav
                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Star
                            className={`h-3.5 w-3.5 ${isFav ? "fill-[var(--accent)] text-[var(--accent)]" : ""}`}
                        />
                        {isFav ? "Pinned" : "Pin"}
                    </button>
                </div>
            </div>

            {/* First-Class Tactile Controls for Lights, Plugs & Thermostats */}
            {isLightKind && (
                <LightHeroControl
                    key={resource.id}
                    resource={resource}
                    stateObj={stateObj}
                    currentRoom={currentBulbRoom}
                    wifiInfo={bulbWifiInfo}
                    supportsWifiConfig={hasWifiFlows && hasWifiMgmt}
                    canEdit={canEditBulb}
                    blinking={blinkingBulb}
                    onEdit={() => openBulbEditor(resource, false)}
                    onOpenWifi={() => openBulbEditor(resource, true)}
                    onBlink={() => void handleBlinkCurrentBulb()}
                    customPresets={kind === "light_group" ? customPresets : []}
                    onApplyCustomPreset={kind === "light_group" ? applyCustomPresetToRoom : undefined}
                    onOpenSavePreset={kind === "light_group" ? () => setPresetModalOpen(true) : undefined}
                    onCommand={(cmd, input) => {
                        if (kind === "light_group") {
                            const nameKey = resource.name.trim().toLowerCase();
                            const siblings = allResources.filter(
                                (r) =>
                                    (r.kind as string) === "light_group" &&
                                    r.name.trim().toLowerCase() === nameKey,
                            );
                            const targets = siblings.length > 0 ? siblings : [resource];
                            for (const t of targets) {
                                execMutation.mutate({
                                    resource_id: t.id,
                                    command_name: cmd,
                                    input,
                                });
                            }
                        } else {
                            dispatch(cmd, input);
                        }
                    }}
                />
            )}
            {kind === "light_group" &&
                roomMemberLights.length > 0 &&
                (() => {
                    const members = roomMemberLights;
                    return (
                        <Section title={`Lights in ${resource.name} (${members.length})`}>
                            <div className="grid gap-2.5 sm:grid-cols-2">
                                {members.map((m) => {
                                    const mst = (
                                        typeof m.state === "object" && m.state !== null ? m.state : {}
                                    ) as Record<string, unknown>;
                                    const mOn = asBool(mst.on) ?? false;
                                    const mBri = Math.round(asNum(mst.brightness) ?? (mOn ? 100 : 0));
                                    const mReachable = isLightReachable(m);
                                    const mEffectiveOn = mReachable && mOn;
                                    const mDesc = descriptorByInstance.get(m.integration_instance_id);
                                    const mWifi = hasWifiSetupSupport(m, mDesc)
                                        ? resolveBulbWifiInfo(
                                              {
                                                  metadata: (m.metadata ?? {}) as Record<string, unknown>,
                                                  state: mst,
                                              },
                                              wifiMap,
                                          )
                                        : null;
                                    const mCanEdit = canEditLightResource(m, mDesc);
                                    const [mr, mg, mb] = resolveLightRgb(m);
                                    const mGlow = mEffectiveOn ? Math.max(0.08, (mBri / 100) * 0.22) : 0;
                                    return (
                                        <div
                                            key={m.id}
                                            style={{
                                                borderColor: !mReachable
                                                    ? "color-mix(in srgb, var(--status-warn) 38%, transparent)"
                                                    : mEffectiveOn
                                                      ? `rgba(${mr},${mg},${mb},0.46)`
                                                      : "var(--border-subtle)",
                                                background: mEffectiveOn
                                                    ? `radial-gradient(ellipse at 12% 0%, rgba(${mr},${mg},${mb},${mGlow.toFixed(2)}), transparent 72%), var(--bg-canvas)`
                                                    : "var(--bg-canvas)",
                                            }}
                                            className={`flex flex-col gap-2.5 rounded-2xl border px-3.5 py-3 transition ${
                                                !mReachable ? "border-dashed opacity-75" : ""
                                            }`}
                                        >
                                            <div className="flex items-center justify-between gap-2.5">
                                                <Link
                                                    to="/resources/$resourceId"
                                                    params={{ resourceId: m.id }}
                                                    className="group flex min-w-0 flex-1 items-center gap-2.5"
                                                >
                                                    <span
                                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                                                        style={
                                                            mEffectiveOn
                                                                ? {
                                                                      borderColor: `rgba(${mr},${mg},${mb},0.55)`,
                                                                      backgroundColor: `rgba(${mr},${mg},${mb},0.2)`,
                                                                      color: `rgb(${mr},${mg},${mb})`,
                                                                      boxShadow: `0 0 16px rgba(${mr},${mg},${mb},0.28)`,
                                                                  }
                                                                : {
                                                                      borderColor: "var(--border-subtle)",
                                                                      backgroundColor: "var(--bg-subtle)",
                                                                      color: "var(--text-muted)",
                                                                  }
                                                        }
                                                    >
                                                        {mReachable ? (
                                                            <Lamp className="h-4.5 w-4.5" />
                                                        ) : (
                                                            <WifiOff className="h-4 w-4 text-[var(--status-warn)]" />
                                                        )}
                                                    </span>
                                                    <div className="min-w-0">
                                                        <div className="flex items-center gap-1.5">
                                                            <span className="truncate text-[13.5px] font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                                {m.name}
                                                            </span>
                                                            {!mReachable && (
                                                                <Badge tone="warn">No Power</Badge>
                                                            )}
                                                        </div>
                                                        <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                                                            <span>
                                                                {!mReachable
                                                                    ? "Off at switch"
                                                                    : mEffectiveOn
                                                                      ? `On · ${mBri}%`
                                                                      : "Off"}
                                                            </span>
                                                            {mWifi && (
                                                                <span
                                                                    className={`inline-flex items-center gap-1 rounded-full px-1.5 py-0.5 text-[10px] font-semibold ${
                                                                        mWifi.isIot
                                                                            ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                                                    }`}
                                                                >
                                                                    <Wifi className="h-2.5 w-2.5" />
                                                                    {mWifi.displayLabel}
                                                                </span>
                                                            )}
                                                        </div>
                                                    </div>
                                                </Link>
                                                <div className="flex shrink-0 items-center gap-2">
                                                    {mCanEdit && (
                                                        <button
                                                            type="button"
                                                            onClick={() => openBulbEditor(m, false)}
                                                            aria-label={`Edit ${m.name}`}
                                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                                        >
                                                            <Pencil className="h-3.5 w-3.5" />
                                                        </button>
                                                    )}
                                                    <IosSwitch
                                                        size="sm"
                                                        checked={mEffectiveOn}
                                                        disabled={!mReachable}
                                                        ariaLabel={`Toggle ${m.name}`}
                                                        onChange={(next) => {
                                                            if (!mReachable) return;
                                                            execMutation.mutate({
                                                                resource_id: m.id,
                                                                command_name: "switch.set_state",
                                                                input: { on: next },
                                                            });
                                                        }}
                                                    />
                                                </div>
                                            </div>
                                            {mReachable && hasCap(m, "dimmable") && (
                                                <LuminousBrightnessBar
                                                    value={mBri}
                                                    isOn={mEffectiveOn}
                                                    label={m.name}
                                                    rgb={[mr, mg, mb]}
                                                    compact
                                                    onCommit={(next) =>
                                                        execMutation.mutate({
                                                            resource_id: m.id,
                                                            command_name: "light.set_brightness",
                                                            input: { brightness: next },
                                                        })
                                                    }
                                                />
                                            )}
                                        </div>
                                    );
                                })}
                            </div>
                        </Section>
                    );
                })()}
            {isPlugKind && <PlugHeroControl resource={resource} stateObj={stateObj} onCommand={dispatch} />}
            {isApplianceKind && (
                <ApplianceHeroControl resource={resource} stateObj={stateObj} onCommand={dispatch} />
            )}
            {isThermostatKind && (
                <ThermostatHeroControl name={resource.name} stateObj={stateObj} onCommand={dispatch} />
            )}
            {isDoorbellMsgKind && (
                <section className="sentinel-surface-card space-y-4 rounded-[24px] p-5 sm:p-6">
                    <div className="flex flex-wrap items-center justify-between gap-3 rounded-2xl bg-black/90 px-4 py-3.5 text-white ring-1 ring-white/10">
                        <div className="min-w-0">
                            <div className="text-[11px] font-medium text-white/55">Doorbell Screen</div>
                            <div className="mt-0.5 truncate font-mono text-[17px] font-semibold">
                                {formatLcdSummary(readDoorbellLcd({ ...resource, state: stateObj })) ??
                                    "Welcome"}
                            </div>
                        </div>
                        <div className="flex shrink-0 items-center gap-2">
                            <button
                                type="button"
                                onClick={() => setDoorbellSheet({ open: true, tab: "screen" })}
                                className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-[13px] font-semibold text-[var(--accent-fg)] transition active:scale-95"
                            >
                                <MessageSquare className="h-3.5 w-3.5" />
                                Screen
                            </button>
                            <button
                                type="button"
                                onClick={() => setDoorbellSheet({ open: true, tab: "voice" })}
                                className="inline-flex min-h-[38px] cursor-pointer items-center gap-1.5 rounded-full bg-white/14 px-3.5 text-[13px] font-semibold text-white transition hover:bg-white/22 active:scale-95"
                            >
                                <Volume2 className="h-3.5 w-3.5" />
                                Speak
                            </button>
                        </div>
                    </div>
                </section>
            )}

            {/* Dedicated Schedules for This Device (Time, Sunrise & Sunset) */}
            {scheduleDomain && (
                <DeviceSchedulePanel
                    domain={scheduleDomain}
                    targets={[resource]}
                    defaultTargetId={resource.id}
                    singleTarget
                />
            )}

            {isDoorbellMsgKind && (
                <DoorbellMessageSheet
                    open={doorbellSheet.open}
                    onOpenChange={(open) => setDoorbellSheet((prev) => ({ ...prev, open }))}
                    doorbells={[{ ...resource, state: stateObj }]}
                    initialTargetId={resource.id}
                    initialTab={doorbellSheet.tab}
                />
            )}

            {/* Household Member Ownership & AI Aliases */}
            <DeviceAssignmentSection resource={resource} />

            {/* Recent Activity */}
            {events.length > 0 && (
                <Section title="Recent Activity">
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {events.slice(0, 10).map((ev) => (
                            <div key={ev.id} className="flex items-center justify-between py-2 text-xs">
                                <span className="font-mono text-[var(--text-primary)]">
                                    {ev.event_type.replaceAll(".", " · ")}
                                </span>
                                <span className="text-[var(--text-muted)]">
                                    {new Date(ev.timestamp).toLocaleString([], {
                                        month: "short",
                                        day: "numeric",
                                        hour: "numeric",
                                        minute: "2-digit",
                                    })}
                                </span>
                            </div>
                        ))}
                    </div>
                </Section>
            )}

            {/* Diagnostics, Raw State & Trust Policy (collapsible on rich device pages) */}
            <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-surface)]">
                {hasHeroControl && (
                    <button
                        type="button"
                        onClick={() => setShowDiagnostics((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between px-4 py-3.5 text-[13px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                    >
                        <span className="flex items-center gap-2">
                            <span>Device Info &amp; Diagnostics</span>
                            <Badge tone={ah.tone}>{ah.label}</Badge>
                        </span>
                        {diagnosticsExpanded ? (
                            <ChevronDown className="h-4 w-4" />
                        ) : (
                            <ChevronRight className="h-4 w-4" />
                        )}
                    </button>
                )}

                {diagnosticsExpanded && (
                    <div
                        className={`grid gap-5 p-4 lg:grid-cols-2 ${
                            hasHeroControl ? "border-t border-[var(--border-subtle)]" : ""
                        }`}
                    >
                        <div className="space-y-2">
                            <div className="text-xs font-semibold text-[var(--text-secondary)]">
                                Observed Live State
                            </div>
                            <pre className="overflow-x-auto rounded-[var(--radius-sm)] bg-[var(--bg-subtle)] p-3 font-mono text-xs text-[var(--text-primary)]">
                                {JSON.stringify(
                                    {
                                        observed_state: stateObj,
                                        desired_state: live?.desired_state ?? null,
                                        state_version: live?.state_version ?? 0,
                                        firmware_version: resource.firmware_version ?? null,
                                        last_confirmed_at: live?.last_confirmed_at ?? resource.last_seen_at,
                                    },
                                    null,
                                    2,
                                )}
                            </pre>
                        </div>

                        <div className="space-y-4">
                            {applicableCommands.length > 0 && (
                                <div className="space-y-2">
                                    <div className="text-xs font-semibold text-[var(--text-secondary)]">
                                        Commands
                                    </div>
                                    <div className="flex flex-wrap gap-2">
                                        {applicableCommands.map((cmd) => {
                                            const defaultInput: Record<string, unknown> =
                                                cmd.name === "switch.set_state"
                                                    ? { on: !stateObj.on }
                                                    : cmd.name === "light.set_brightness"
                                                      ? { brightness: stateObj.brightness === 100 ? 40 : 100 }
                                                      : cmd.name === "camera.set_status_led"
                                                        ? { enabled: !stateObj.status_led }
                                                        : cmd.name === "camera.set_privacy"
                                                          ? { enabled: !stateObj.privacy_mode }
                                                          : cmd.name === "camera.set_hdr"
                                                            ? { mode: "auto" }
                                                            : {};
                                            return (
                                                <Button
                                                    key={cmd.name}
                                                    size="sm"
                                                    variant={
                                                        cmd.requires_confirmation ? "danger" : "secondary"
                                                    }
                                                    disabled={execMutation.isPending}
                                                    onClick={() => dispatch(cmd.name, defaultInput)}
                                                >
                                                    {cmd.title}
                                                    {cmd.requires_confirmation ? " *" : ""}
                                                </Button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            <div className="space-y-1.5 border-t border-[var(--border-subtle)] pt-3">
                                <label className="block text-xs font-medium text-[var(--text-secondary)]">
                                    Trust Policy
                                </label>
                                <div className="flex flex-wrap items-center gap-2">
                                    <select
                                        value={resource.trust_state}
                                        onChange={(e) => trustMutation.mutate(e.target.value as TrustState)}
                                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-xs text-[var(--text-primary)]"
                                    >
                                        {TRUST_STATES.map((t) => (
                                            <option key={t} value={t}>
                                                {t}
                                            </option>
                                        ))}
                                    </select>
                                    <span className="text-[11px] text-[var(--text-muted)]">
                                        Quarantined or revoked devices block control commands.
                                    </span>
                                </div>
                            </div>
                        </div>
                    </div>
                )}
            </div>

            {editWifiTarget && (
                <LifxSetupModal
                    key={`${editWifiTarget.bulb.id}-${editWifiTarget.expandWifi ? "wifi" : "edit"}`}
                    open
                    onOpenChange={(open) => {
                        if (!open) setEditWifiTarget(null);
                    }}
                    existingRooms={existingLightRooms}
                    initialBulb={editWifiTarget.bulb}
                    currentRoom={resolveRoomForLight(editWifiTarget.bulb)}
                    initialExpandWifi={editWifiTarget.expandWifi}
                />
            )}

            {editGenericTarget && (
                <HueLightEditModal
                    key={editGenericTarget.id}
                    light={editGenericTarget}
                    currentRoom={resolveRoomForLight(editGenericTarget)}
                    existingRooms={existingLightRooms}
                    onClose={() => setEditGenericTarget(null)}
                />
            )}

            {presetModalOpen && kind === "light_group" && (
                <RoomPresetModal
                    key={resource.id}
                    open={presetModalOpen}
                    roomName={resource.name}
                    roomLights={roomMemberLights}
                    existingPresets={customPresets}
                    onSave={saveCustomPreset}
                    onDelete={deleteCustomPreset}
                    onApplyAfterSave={(saved) => applyCustomPresetToRoom(saved)}
                    onClose={() => setPresetModalOpen(false)}
                />
            )}

            <ModalDialog
                open={confirmPending !== null}
                onOpenChange={(open) => {
                    if (!open) setConfirmPending(null);
                }}
                title="Privileged Command Confirmation"
                description={confirmPending?.reason}
            >
                <div className="flex justify-end gap-2">
                    <Button variant="ghost" onClick={() => setConfirmPending(null)}>
                        Cancel
                    </Button>
                    <Button
                        variant="danger"
                        disabled={execMutation.isPending}
                        onClick={() => {
                            if (confirmPending) {
                                execMutation.mutate({
                                    command_name: confirmPending.command_name,
                                    input: confirmPending.input,
                                    confirmation_token: confirmPending.token,
                                });
                            }
                        }}
                    >
                        Confirm Execution
                    </Button>
                </div>
            </ModalDialog>
        </div>
    );
}
