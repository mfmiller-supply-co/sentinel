import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate } from "@tanstack/react-router";
import {
    Activity,
    BatteryCharging,
    BookOpen,
    ChevronRight,
    Cpu,
    Flame,
    Home,
    Lightbulb,
    Minus,
    MoonStar,
    Network,
    Pencil,
    Plane,
    Plus,
    Power,
    Radar,
    Sun,
    Thermometer,
    Video,
    Workflow,
} from "lucide-react";
import { api, sentinelQueries, type Resource, type Workspace } from "../api/client";
import { telemetryObsApi } from "../api/telemetryObsApi";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import {
    buildRoomPresetCommands,
    presetOrbBackground,
    useCustomLightPresets,
    type CustomLightPreset,
} from "../lib/lightPresets";
import { toast } from "../store/toastStore";
import { CompactRoomTile, type CompactRoomTileData } from "./CompactRoomTile";
import { HomeAppLauncherCard } from "./HomeAppLauncherCard";
import { HomeRunbookCard } from "./HomeRunbookCard";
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
import { SmoothCameraSnapshot } from "./SmoothCameraSnapshot";

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function isSoundMachineResource(r: Resource): boolean {
    const st = asState(r);
    return hasCap(r, "sound_machine") || asStr(st.appliance_type) === "sound_machine";
}

export interface HomeCommandBentoProps {
    workspace: Workspace;
    workspaces: Workspace[];
    brandConfig?: Record<string, unknown>;
    weatherConfig?: Record<string, unknown>;
    newLanDevicesCount: number;
    sceneBusy: string | null;
    onRunWholeHomeScene: (mode: "morning" | "cozy" | "goodnight" | "away") => void;
    onOpenAddApp: () => void;
    onEnterEditMode: () => void;
    onCreateWorkspace: () => void;
    onSelectWorkspace: (slug: string) => void;
}

/**
 * Calm Architectural Bento (`md+` desktop Home).
 *
 * Collapses the legacy 4-row stacked header + duplicate clock/search/scene strips into:
 * 1. Single unified calm header bar (greeting, date, live weather, health pill, unified scenes + presets)
 * 2. Above-the-fold 12-col command stage: slide-to-dim room tiles, Ecobee arc dials + Hatch Rest, live camera spotlight
 * 3. Live-streaming inline Sentinel Agent bar
 * 4. Slim 1-row App Launch Dock + quiet infrastructure status ribbon
 */
export function HomeCommandBento({
    workspace,
    workspaces,
    brandConfig,
    weatherConfig,
    newLanDevicesCount,
    sceneBusy,
    onRunWholeHomeScene,
    onOpenAddApp,
    onEnterEditMode,
    onCreateWorkspace,
    onSelectWorkspace,
}: HomeCommandBentoProps) {
    const navigate = useNavigate();
    const qc = useQueryClient();

    const [editingLightId, setEditingLightId] = useState<string | null>(null);
    const [showAllRooms, setShowAllRooms] = useState(false);
    const [selectedCamId, setSelectedCamId] = useState<string | null>(null);
    const [queuedAgentPrompt, setQueuedAgentPrompt] = useState<{ id: number; text: string } | null>(null);
    const [familyMode, setFamilyMode] = useState<boolean>(() => {
        try {
            return window.localStorage.getItem("sentinel:family-home-mode") === "1";
        } catch {
            return false;
        }
    });
    const toggleFamilyMode = () => {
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
    const [applyingPresetId, setApplyingPresetId] = useState<string | null>(null);

    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery({
        queryKey: ["automations"],
        queryFn: api.listAutomations,
        staleTime: 30_000,
    });
    const { data: launcherApps = [] } = useQuery(sentinelQueries.launcherApps(false));
    const { data: visionMatches = [] } = useQuery({
        queryKey: ["vision-matches", "home-spotlight"],
        queryFn: () => api.listVisionMatches({ limit: 40 }),
        staleTime: 25_000,
        retry: false,
    });
    const { data: telemetryPulse } = useQuery({
        queryKey: ["telemetry-obs-overview", "1h"],
        queryFn: () => telemetryObsApi.getOverview("1h"),
        enabled: !familyMode,
        staleTime: 30_000,
        refetchInterval: 30_000,
        retry: false,
    });
    const { presets: customPresets } = useCustomLightPresets();

    const hasCustomWeatherCoords =
        typeof weatherConfig?.latitude === "number" &&
        typeof weatherConfig?.longitude === "number" &&
        weatherConfig.latitude !== 40.7128;

    const weather = useLocalWeather(
        hasCustomWeatherCoords
            ? {
                  label: typeof weatherConfig?.label === "string" ? weatherConfig.label : "Home",
                  latitude: Number(weatherConfig?.latitude),
                  longitude: Number(weatherConfig?.longitude),
                  unit: weatherConfig?.unit === "C" ? "C" : "F",
              }
            : undefined,
    );

    const [now, setNow] = useState(() => new Date());
    useEffect(() => {
        const id = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(id);
    }, []);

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
    const thermostats = useMemo(
        () => resources.filter((r) => r.kind === "thermostat").sort((a, b) => a.name.localeCompare(b.name)),
        [resources],
    );
    const cameras = useMemo(
        () =>
            resources
                .filter((r) => r.kind === "camera" || r.kind === "doorbell")
                .sort((a, b) => a.name.localeCompare(b.name)),
        [resources],
    );
    const netDevices = useMemo(
        () => resources.filter((r) => String(r.kind) === "network_device"),
        [resources],
    );
    const primaryHatch = useMemo(() => resources.find(isSoundMachineResource) ?? null, [resources]);

    const visionBadgeByCamera = useMemo(() => buildLatestVisionBadgeByCamera(visionMatches), [visionMatches]);

    // Build unified room tiles (preferring light_group rooms, falling back to individual lights)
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

    const litRoomsCount = useMemo(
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

    const offlineLightsCount = useMemo(
        () => individualLights.filter((l) => !isLightReachable(l)).length,
        [individualLights],
    );

    const healthyCamerasCount = useMemo(
        () => cameras.filter((c) => c.health === "healthy").length,
        [cameras],
    );

    const totalClients = useMemo(
        () =>
            netDevices.reduce((acc, d) => {
                const n = asNum(asState(d).connected_clients);
                return acc + (n ?? 0);
            }, 0),
        [netDevices],
    );

    const totalPoeWatts = useMemo(
        () =>
            netDevices.reduce((acc, d) => {
                const w = asNum(asState(d).poe_watts);
                return acc + (w ?? 0);
            }, 0),
        [netDevices],
    );

    const activeFlows = useMemo(() => automations.filter((a) => a.enabled).length, [automations]);

    // Auto-select the camera with the newest Visual Memory match, falling back to first camera
    const featuredCamera = useMemo(() => {
        if (cameras.length === 0) return null;
        if (selectedCamId) {
            const explicit = cameras.find((c) => c.id === selectedCamId);
            if (explicit) return explicit;
        }
        for (const m of visionMatches) {
            if (m.status === "confirmed" || m.status === "auto_matched") {
                const hit = cameras.find((c) => c.id === m.resource_id);
                if (hit) return hit;
            }
        }
        return cameras[0] ?? null;
    }, [cameras, selectedCamId, visionMatches]);

    const hour = now.getHours();
    const greeting = hour < 12 ? "Good morning" : hour < 17 ? "Good afternoon" : "Good evening";
    const displayName =
        (typeof brandConfig?.name === "string" && brandConfig.name.trim()) || workspace.name || "Home";
    const dateLabel = now.toLocaleDateString([], {
        weekday: "short",
        month: "short",
        day: "numeric",
    });

    const weatherCond = weather.data ? describeWmoCode(weather.data.current.weatherCode) : null;
    const WeatherIcon = weatherCond?.Icon ?? null;

    const handleAllLightsOff = async () => {
        const targets = lightGroups.length > 0 ? lightGroups : individualLights;
        if (targets.length === 0) return;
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
        toast.ok("Turned all lights off");
    };

    const handleApplyCustomPreset = async (preset: CustomLightPreset) => {
        setApplyingPresetId(preset.id);
        try {
            const plans = buildRoomPresetCommands(
                preset,
                individualLights,
                lightGroups.map((g) => g.id),
            );
            if (plans.length === 0) {
                toast.err("No reachable lights found for preset");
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
            toast.ok(`Applied “${preset.name}” across ${plans.length} light${plans.length === 1 ? "" : "s"}`);
        } finally {
            setApplyingPresetId(null);
        }
    };

    const stepThermostat = (thermostat: Resource, delta: -1 | 1) => {
        const st = asState(thermostat);
        const cur =
            asNum(st.target_temp_f) ??
            asNum(st.target_temperature_f) ??
            asNum(st.heat_setpoint_f) ??
            asNum(st.current_temp_f);
        if (cur === null) return;
        const nextTemp = Math.max(55, Math.min(82, Math.round(cur) + delta));
        qc.setQueryData<Resource[]>(["resources"], (old) =>
            old?.map((r) =>
                r.id === thermostat.id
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
            resourceId: thermostat.id,
            command: "climate.set_target_temperature",
            input: { target_temp_f: nextTemp },
        });
    };

    const visibleRooms = showAllRooms ? roomTiles : roomTiles.slice(0, 6);
    const hasMoreRooms = roomTiles.length > 6;
    const anyDegraded =
        cameras.some((c) => c.health !== "healthy") || thermostats.some((t) => t.health !== "healthy");

    return (
        <div className="hidden space-y-4 md:block">
            {/* 1. Single Unified Calm Header Bar */}
            <header className="flex flex-wrap items-center justify-between gap-3 border-b border-[var(--border-subtle)]/80 pb-3.5">
                <div className="min-w-0 space-y-1">
                    <div className="flex flex-wrap items-center gap-2.5">
                        <h1 className="truncate text-[20px] font-semibold tracking-tight text-[var(--text-primary)]">
                            {greeting}
                            {displayName.toLowerCase() !== "home" ? `, ${displayName}` : ""}
                        </h1>

                        {workspaces.length > 1 && (
                            <div className="flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-0.5">
                                {workspaces.map((ws) => (
                                    <button
                                        key={ws.id}
                                        type="button"
                                        onClick={() => onSelectWorkspace(ws.slug)}
                                        className={`h-6 cursor-pointer rounded-full px-2.5 text-[11px] font-semibold transition ${
                                            ws.id === workspace.id
                                                ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {ws.name}
                                    </button>
                                ))}
                                <button
                                    type="button"
                                    onClick={onCreateWorkspace}
                                    title="New workspace"
                                    aria-label="New workspace"
                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:text-[var(--accent)]"
                                >
                                    <Plus className="h-3 w-3" />
                                </button>
                            </div>
                        )}

                        {!familyMode && (
                            <Link
                                to="/overview"
                                className={`inline-flex items-center gap-1.5 rounded-full px-2.5 py-0.5 text-[11px] font-semibold transition hover:opacity-85 ${
                                    anyDegraded
                                        ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                        : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                }`}
                            >
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                        anyDegraded ? "bg-[var(--status-warn)]" : "bg-[var(--status-ok)]"
                                    }`}
                                />
                                {anyDegraded ? "Needs attention" : "All healthy"}
                            </Link>
                        )}

                        {!familyMode && newLanDevicesCount > 0 && (
                            <button
                                type="button"
                                onClick={() => void navigate({ to: "/integrations" })}
                                className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/50 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
                            >
                                <Radar className="h-3 w-3" />
                                {newLanDevicesCount} new on LAN
                            </button>
                        )}

                        {familyMode && (
                            <Link
                                to="/runbook/$slug"
                                params={{ slug: "household-quickstart" }}
                                className="inline-flex items-center gap-1.5 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/60 px-2.5 py-0.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]"
                            >
                                <BookOpen className="h-3 w-3" />
                                Household Guide
                            </Link>
                        )}
                    </div>

                    <div className="flex flex-wrap items-center gap-2 text-[12px] text-[var(--text-muted)]">
                        <span className="font-mono tabular-nums">{dateLabel}</span>
                        {weather.configured && weather.data && WeatherIcon && weatherCond && (
                            <>
                                <span aria-hidden="true">·</span>
                                <Link
                                    to="/weather"
                                    className="inline-flex items-center gap-1 font-medium text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                                >
                                    <WeatherIcon className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span className="font-mono tabular-nums">
                                        {weather.data.current.temperature}°{weather.location.unit}
                                    </span>
                                    <span>{weatherCond.label}</span>
                                </Link>
                            </>
                        )}
                        {roomTiles.length > 0 && (
                            <>
                                <span aria-hidden="true">·</span>
                                <span className="font-mono tabular-nums">
                                    {litRoomsCount}/{roomTiles.length} rooms lit
                                </span>
                            </>
                        )}
                    </div>
                </div>

                {/* Right: Single Unified Scene + Custom Presets Strip + Quiet Customize trigger */}
                <div className="flex flex-wrap items-center gap-1.5">
                    {(thermostats.length > 0 || roomTiles.length > 0) && (
                        <div className="flex flex-wrap items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] p-1">
                            {(
                                [
                                    { id: "morning", label: "Morning", Icon: Sun, tip: "Porch Off · 70°F" },
                                    { id: "cozy", label: "Cozy", Icon: Flame, tip: "Warm 2400K · 45%" },
                                    {
                                        id: "goodnight",
                                        label: "Goodnight",
                                        Icon: MoonStar,
                                        tip: "Lights Off · 66°F",
                                    },
                                    { id: "away", label: "Away", Icon: Plane, tip: "Lights Off · Eco Temp" },
                                ] as const
                            ).map(({ id, label, Icon, tip }) => (
                                <button
                                    key={id}
                                    type="button"
                                    title={tip}
                                    disabled={sceneBusy !== null || applyingPresetId !== null}
                                    onClick={() => onRunWholeHomeScene(id)}
                                    className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                                        sceneBusy === id
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon
                                        className={`h-3.5 w-3.5 ${
                                            sceneBusy === id
                                                ? "text-[var(--accent-fg)]"
                                                : "text-[var(--accent)]"
                                        }`}
                                    />
                                    <span>{label}</span>
                                </button>
                            ))}

                            {customPresets.slice(0, 2).map((preset) => (
                                <button
                                    key={preset.id}
                                    type="button"
                                    title={`Apply custom preset “${preset.name}”`}
                                    disabled={sceneBusy !== null || applyingPresetId !== null}
                                    onClick={() => void handleApplyCustomPreset(preset)}
                                    className={`inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2.5 text-[11.5px] font-semibold transition active:scale-95 disabled:opacity-50 ${
                                        applyingPresetId === preset.id
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span
                                        className="h-3 w-3 shrink-0 rounded-full border border-white/20"
                                        style={{ background: presetOrbBackground(preset.stops) }}
                                    />
                                    <span className="max-w-[110px] truncate">{preset.name}</span>
                                </button>
                            ))}
                        </div>
                    )}

                    <button
                        type="button"
                        onClick={toggleFamilyMode}
                        title={
                            familyMode
                                ? "Switch back to full dashboard view"
                                : "Calm Family View (lights, climate, cameras & guide only)"
                        }
                        aria-pressed={familyMode}
                        className={`inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-medium transition ${
                            familyMode
                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        <Home className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>{familyMode ? "Family View" : "Family"}</span>
                    </button>

                    {!familyMode && (
                        <button
                            type="button"
                            onClick={onEnterEditMode}
                            title="Customize workspace widgets"
                            className="inline-flex h-9 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                        >
                            <Pencil className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>Customize</span>
                        </button>
                    )}
                </div>
            </header>

            {/* 2. Above-the-Fold 12-Col Bento Command Stage */}
            {(roomTiles.length > 0 || thermostats.length > 0 || primaryHatch || cameras.length > 0) && (
                <div className="grid grid-cols-12 items-stretch gap-4">
                    {/* Left (5 cols): Tactile Slide-to-Dim Room Tiles */}
                    {roomTiles.length > 0 && (
                        <section
                            aria-label="Rooms and lights"
                            className={`flex flex-col justify-between gap-2.5 ${
                                cameras.length > 0 && (thermostats.length > 0 || primaryHatch)
                                    ? "col-span-12 lg:col-span-5"
                                    : "col-span-12 lg:col-span-6"
                            }`}
                        >
                            <div className="flex items-center justify-between px-0.5">
                                <Link
                                    to="/lights"
                                    className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.11em] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                >
                                    <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    <span>Rooms · Slide to Dim</span>
                                </Link>
                                <div className="flex items-center gap-2">
                                    {litRoomsCount > 0 && (
                                        <button
                                            type="button"
                                            onClick={() => void handleAllLightsOff()}
                                            className="inline-flex cursor-pointer items-center gap-1 rounded-full bg-[var(--status-warn-bg)] px-2.5 py-0.5 text-[11px] font-semibold text-[var(--status-warn)] transition hover:opacity-85"
                                        >
                                            <Power className="h-3 w-3" />
                                            All Off
                                        </button>
                                    )}
                                    <Link
                                        to="/lights"
                                        className="text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                                    >
                                        All Lights
                                    </Link>
                                </div>
                            </div>

                            <div className="grid flex-1 grid-cols-2 gap-2.5">
                                {visibleRooms.map((tile) => (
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

                            {hasMoreRooms && (
                                <button
                                    type="button"
                                    onClick={() => setShowAllRooms((v) => !v)}
                                    className="flex h-8 w-full cursor-pointer items-center justify-center rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/75 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                >
                                    {showAllRooms
                                        ? "Show fewer rooms"
                                        : `Show ${roomTiles.length - 6} more room${roomTiles.length - 6 === 1 ? "" : "s"}`}
                                </button>
                            )}
                        </section>
                    )}

                    {/* Center (4 cols): Climate · Ecobee + Hatch Rest Stack */}
                    {(thermostats.length > 0 || primaryHatch) && (
                        <section
                            aria-label="Climate and nursery"
                            className={`flex flex-col gap-3 ${
                                cameras.length > 0
                                    ? "col-span-12 md:col-span-6 lg:col-span-4"
                                    : "col-span-12 lg:col-span-6"
                            }`}
                        >
                            {thermostats.length > 0 && (
                                <div className="sentinel-surface-card flex flex-1 flex-col justify-between gap-2.5 rounded-2xl p-3.5">
                                    <div className="flex items-center justify-between">
                                        <Link
                                            to="/climate"
                                            className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.11em] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                        >
                                            <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            <span>Climate</span>
                                        </Link>
                                        <Link
                                            to="/climate"
                                            className="inline-flex items-center gap-0.5 text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                                        >
                                            <span>Details</span>
                                            <ChevronRight className="h-3.5 w-3.5" />
                                        </Link>
                                    </div>

                                    <div className="space-y-2">
                                        {thermostats.map((th) => {
                                            const st = asState(th);
                                            const cur =
                                                asNum(st.current_temp_f) ??
                                                asNum(st.temperature_f) ??
                                                asNum(st.temperature);
                                            const tgt =
                                                asNum(st.target_temp_f) ??
                                                asNum(st.target_temperature_f) ??
                                                asNum(st.heat_setpoint_f) ??
                                                cur;
                                            const hum = asNum(st.humidity_pct) ?? asNum(st.humidity);
                                            const hvacState =
                                                asStr(st.hvac_state) ?? asStr(st.mode) ?? "idle";
                                            return (
                                                <div
                                                    key={th.id}
                                                    className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/65 px-3 py-2"
                                                >
                                                    <Link
                                                        to="/climate"
                                                        className="flex min-w-0 flex-1 items-center gap-2.5"
                                                    >
                                                        <ThermostatMiniArc
                                                            currentTemp={cur}
                                                            targetTemp={tgt}
                                                            hvacState={hvacState}
                                                        />
                                                        <div className="min-w-0">
                                                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                                {th.name}
                                                            </div>
                                                            <div className="truncate font-mono text-[11px] capitalize text-[var(--text-muted)]">
                                                                {hvacState}
                                                                {hum !== null
                                                                    ? ` · ${Math.round(hum)}% RH`
                                                                    : ""}
                                                            </div>
                                                        </div>
                                                    </Link>

                                                    <div className="flex shrink-0 items-center gap-1">
                                                        <button
                                                            type="button"
                                                            aria-label={`Decrease ${th.name} target temperature`}
                                                            onClick={() => stepThermostat(th, -1)}
                                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-info)] transition hover:border-[var(--accent)]/60 active:scale-90"
                                                        >
                                                            <Minus className="h-3.5 w-3.5" />
                                                        </button>
                                                        <span className="w-9 text-center font-mono text-[12.5px] font-bold tabular-nums text-[var(--text-primary)]">
                                                            {tgt !== null ? `${Math.round(tgt)}°` : "—"}
                                                        </span>
                                                        <button
                                                            type="button"
                                                            aria-label={`Increase ${th.name} target temperature`}
                                                            onClick={() => stepThermostat(th, 1)}
                                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--status-warn)] transition hover:border-[var(--accent)]/60 active:scale-90"
                                                        >
                                                            <Plus className="h-3.5 w-3.5" />
                                                        </button>
                                                    </div>
                                                </div>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}

                            {primaryHatch && (
                                <HatchEqualizerCard
                                    resource={primaryHatch}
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
                                    onOpenDetails={() => void navigate({ to: "/appliances" })}
                                />
                            )}
                        </section>
                    )}

                    {/* Right (3 cols): Live Camera Spotlight + Quick Camera Switcher */}
                    {cameras.length > 0 && featuredCamera && (
                        <section
                            aria-label="Live camera spotlight"
                            className="sentinel-surface-card col-span-12 flex flex-col justify-between gap-2.5 rounded-2xl p-3.5 md:col-span-6 lg:col-span-3"
                        >
                            <div className="flex items-center justify-between">
                                <Link
                                    to="/security"
                                    className="inline-flex items-center gap-1.5 text-[11px] font-bold uppercase tracking-[0.11em] text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                >
                                    <Video className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    <span>
                                        Cameras · {healthyCamerasCount}/{cameras.length}
                                    </span>
                                </Link>
                                <Link
                                    to="/security"
                                    className="text-[11.5px] font-semibold text-[var(--accent)] hover:underline"
                                >
                                    Wall
                                </Link>
                            </div>

                            <button
                                type="button"
                                onClick={() =>
                                    void navigate({
                                        to: "/security",
                                        search: { camera: featuredCamera.id, mode: "live" },
                                    })
                                }
                                className="group relative flex-1 cursor-pointer overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-terminal)] text-left"
                            >
                                <SmoothCameraSnapshot
                                    cameraId={featuredCamera.id}
                                    alt={featuredCamera.name}
                                    refreshIntervalMs={10_000}
                                    aspectClassName="aspect-[16/10] h-full w-full"
                                />
                                <div className="pointer-events-none absolute inset-x-0 top-0 flex items-center justify-between gap-1.5 bg-gradient-to-b from-black/75 via-black/30 to-transparent px-2.5 pt-2 pb-5">
                                    <span className="inline-flex items-center gap-1.5 rounded-full bg-black/60 px-2 py-0.5 text-[11px] font-semibold text-white">
                                        <span
                                            className={`h-1.5 w-1.5 rounded-full ${
                                                featuredCamera.health === "healthy"
                                                    ? "bg-[var(--status-ok)]"
                                                    : "bg-[var(--status-err)]"
                                            }`}
                                        />
                                        <span className="truncate">{featuredCamera.name}</span>
                                    </span>
                                    {(() => {
                                        const badge = visionBadgeByCamera.get(featuredCamera.id);
                                        if (!badge) return null;
                                        return (
                                            <span className="truncate rounded-full bg-black/65 px-2 py-0.5 text-[10.5px] font-semibold text-[var(--accent)]">
                                                {badge.subjectName}
                                                {badge.ageLabel ? ` · ${badge.ageLabel}` : ""}
                                            </span>
                                        );
                                    })()}
                                </div>
                                <div className="pointer-events-none absolute right-2 bottom-2 rounded-md bg-black/65 px-2 py-0.5 text-[10.5px] font-semibold text-white/90 transition group-hover:bg-[var(--accent)] group-hover:text-[var(--accent-fg)]">
                                    Watch Live →
                                </div>
                            </button>

                            {cameras.length > 1 && (
                                <div className="grid grid-cols-2 gap-1.5">
                                    {cameras.slice(0, 4).map((cam) => {
                                        const active = cam.id === featuredCamera.id;
                                        return (
                                            <button
                                                key={cam.id}
                                                type="button"
                                                onClick={() => setSelectedCamId(cam.id)}
                                                className={`cursor-pointer truncate rounded-xl border px-2.5 py-1.5 text-left text-[11.5px] font-medium transition ${
                                                    active
                                                        ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)] font-semibold"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/65 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                {cam.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </section>
                    )}
                </div>
            )}

            {/* 3. First-Class Quick Apps & Bookmarks Launcher (with real favicons & health dots) */}
            {!familyMode && <HomeAppLauncherCard apps={launcherApps} onOpenAddApp={onOpenAddApp} />}

            {/* 4. Infrastructure Runbook Quick Widget (live NAS-backed docs + 1-click AI Audit) */}
            {!familyMode && (
                <HomeRunbookCard
                    onAuditWithAi={(prompt) => setQueuedAgentPrompt({ id: Date.now(), text: prompt })}
                />
            )}

            {/* 5. Inline Conversational Sentinel Agentic Loop Bar */}
            <HomeAgentInlineBar queuedPrompt={queuedAgentPrompt} />

            {/* 5. Quiet Infrastructure Status Ribbon (hidden in calm Family View) */}
            {!familyMode && (
                <div className="sentinel-surface-card flex flex-wrap items-center justify-between gap-2 rounded-2xl px-4 py-2.5 text-[12px]">
                    <div className="flex flex-wrap items-center gap-3.5">
                        {netDevices.length > 0 && (
                            <Link
                                to="/network"
                                className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                            >
                                <Network className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                    {totalClients} online
                                </span>
                                {totalPoeWatts > 0 && (
                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                        · {totalPoeWatts.toFixed(0)}W PoE
                                    </span>
                                )}
                            </Link>
                        )}
                        <Link
                            to="/automations"
                            className="inline-flex items-center gap-1.5 text-[var(--text-secondary)] transition hover:text-[var(--accent)]"
                        >
                            <Workflow className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono text-[11.5px] font-semibold tabular-nums text-[var(--text-primary)]">
                                {activeFlows}
                            </span>
                            <span className="text-[11.5px] text-[var(--text-muted)]">automations</span>
                        </Link>
                        {telemetryPulse?.available && (
                            <Link
                                to="/telemetry"
                                className="inline-flex flex-wrap items-center gap-2.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-2.5 py-1 text-[11.5px] text-[var(--text-secondary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--accent)]"
                                title="Open live Telemetry dashboard"
                            >
                                <span className="inline-flex items-center gap-1 font-mono tabular-nums">
                                    <Activity className="h-3 w-3 text-[var(--status-ok)]" />
                                    {telemetryPulse.network.wan_rx_mbps != null
                                        ? `↓${telemetryPulse.network.wan_rx_mbps.toFixed(1)} ↑${(telemetryPulse.network.wan_tx_mbps ?? 0).toFixed(1)} Mbps`
                                        : `${telemetryPulse.scraper_health.up}/${telemetryPulse.scraper_health.total} UP`}
                                </span>
                                {telemetryPulse.hosts.length > 0 && (
                                    <span className="hidden items-center gap-1 font-mono tabular-nums text-[var(--text-muted)] sm:inline-flex">
                                        <Cpu className="h-3 w-3" />
                                        {telemetryPulse.hosts
                                            .slice(0, 2)
                                            .map((h) => `${h.host} ${Math.round(h.cpu_pct ?? 0)}%`)
                                            .join(" · ")}
                                    </span>
                                )}
                                {(() => {
                                    const primaryUps = telemetryPulse.ups_units[0];
                                    if (!primaryUps) return null;
                                    return (
                                        <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--text-muted)]">
                                            <BatteryCharging
                                                className={`h-3 w-3 ${
                                                    primaryUps.on_battery
                                                        ? "text-[var(--status-warn)]"
                                                        : "text-[var(--status-ok)]"
                                                }`}
                                            />
                                            {primaryUps.on_battery ? "On Battery" : "UPS"}{" "}
                                            {primaryUps.battery_charge_pct != null
                                                ? `${Math.round(primaryUps.battery_charge_pct)}%`
                                                : primaryUps.status_label}
                                        </span>
                                    );
                                })()}
                            </Link>
                        )}
                    </div>

                    <div className="flex items-center gap-2.5">
                        {offlineLightsCount > 0 && (
                            <Link
                                to="/lights"
                                className="rounded-full bg-[var(--status-warn-bg)] px-2 py-0.5 font-mono text-[10.5px] font-semibold text-[var(--status-warn)]"
                            >
                                {offlineLightsCount} off-grid
                            </Link>
                        )}
                        <Link
                            to="/system"
                            className="text-[11.5px] font-medium text-[var(--text-muted)] transition hover:text-[var(--accent)]"
                        >
                            System →
                        </Link>
                    </div>
                </div>
            )}

            {/* Per-Room Adjustment Drawer */}
            <LightControlDrawer
                resourceId={editingLightId}
                resources={resources}
                onClose={() => setEditingLightId(null)}
            />
        </div>
    );
}
