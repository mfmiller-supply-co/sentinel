import { useEffect, useMemo, useState } from "react";
import { DragDropProvider, DragOverlay } from "@dnd-kit/react";
import { isSortableOperation } from "@dnd-kit/react/sortable";
import { move } from "@dnd-kit/helpers";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Activity,
    ArrowUpDown,
    ArrowUpRight,
    CalendarClock,
    Check,
    Clock,
    CloudSun,
    Droplets,
    Edit3,
    Flame,
    GripVertical,
    Plus,
    Radio,
    SlidersHorizontal,
    Snowflake,
    Thermometer,
    Trash2,
    TrendingDown,
    TrendingUp,
} from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { DeviceAssignmentModal } from "../components/DeviceAssignmentEditor";
import { ClimateRuntimeTimelineCard } from "../components/ClimateRuntimeTimelineCard";
import { ClimateTelemetryChartCard } from "../components/ClimateTelemetryChartCard";
import { RollingNumber } from "../components/RollingNumber";
import {
    COMFORT_PREF_KEY,
    buildComfortCommandForThermostat,
    getComfortIcon,
    parseComfortSettings,
    resolveThermostatComfortTarget,
    type ComfortSetting,
} from "../climate/comfortSettings";
import { DeviceSchedulePanel } from "../components/DeviceSchedulePanel";
import { Badge, Button, EmptyState, SegmentedControl } from "../components/ui";
import { useResourceOrder } from "../hooks/useCameraOrder";
import { describeWmoCode, useLocalWeather } from "../hooks/useLocalWeather";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";
import {
    CLIMATE_DND_SENSORS,
    CLIMATE_DROP_ANIMATION,
    asBool,
    asNum,
    asState,
    asStr,
    buildClimateActivityFeed,
    formatModeLabel,
    formatRelativeShort,
    moveIdByOffset,
} from "../components/climate/climateHelpers";
import { EcobeeConsoleCard } from "../components/climate/EcobeeConsoleCard";
import { SortableRoomSensorCard } from "../components/climate/SortableRoomSensorCard";
import { ComfortSettingsModal } from "../components/climate/ComfortSettingsModal";

export function ClimatePage() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
        staleTime: 30_000,
    });
    const [assigningSensor, setAssigningSensor] = useState<Resource | null>(null);
    const { data: events = [] } = useQuery({
        queryKey: ["events", "climate"],
        queryFn: () => api.listEvents({ limit: 150 }),
        staleTime: 15_000,
    });
    const { data: weather, location: weatherLoc } = useLocalWeather();
    const weatherCond = describeWmoCode(weather?.current.weatherCode ?? 0);

    const [tab, setTab] = useState<"controls" | "comfort" | "schedules">("controls");
    const [reorderMode, setReorderMode] = useState(false);
    const [activePreset, setActivePreset] = useState<string | null>(null);
    const [scheduleSeed, setScheduleSeed] = useState<{ comfortId: string; nonce: number } | null>(null);
    const [activityFilter, setActivityFilter] = useState<"all" | "person" | "other">("all");
    const [activityThermostatId, setActivityThermostatId] = useState<string>("all");

    const [editingComfort, setEditingComfort] = useState<ComfortSetting | null>(null);

    const comfortPrefQuery = useQuery({
        queryKey: ["preference", COMFORT_PREF_KEY],
        queryFn: () => api.getPreference(COMFORT_PREF_KEY),
        staleTime: 60_000,
    });
    const comfortSettings = useMemo(
        () => parseComfortSettings(comfortPrefQuery.data),
        [comfortPrefQuery.data],
    );

    const saveComfortMut = useMutation({
        mutationFn: (items: ComfortSetting[]) =>
            api.putPreference(COMFORT_PREF_KEY, { schema_version: 1, items }),
        onSuccess: (_res, items) => {
            qc.setQueryData(["preference", COMFORT_PREF_KEY], { schema_version: 1, items });
            setEditingComfort(null);
            toast.ok("Saved comfort settings");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not save comfort settings");
        },
    });

    const rawThermostats = useMemo(
        () => resources.filter((r) => (r.kind as string) === "thermostat"),
        [resources],
    );
    const rawRoomSensors = useMemo(
        () =>
            resources.filter((r) => {
                if ((r.kind as string) !== "sensor") return false;
                const st = asState(r);
                return (
                    (asNum(st.temp_f) ?? asNum(st.current_temp_f)) !== null || asBool(st.occupied) !== null
                );
            }),
        [resources],
    );

    const { ordered: thermostats, saveOrder: saveThermostatOrder } = useResourceOrder(
        "climate_thermostat_order",
        rawThermostats,
    );
    const { ordered: roomSensors, saveOrder: saveSensorOrder } = useResourceOrder(
        "climate_sensor_order",
        rawRoomSensors,
    );

    const resourcesById = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);

    const activityFeed = useMemo(() => {
        const all = buildClimateActivityFeed(events, resourcesById);
        return all.filter((item) => {
            if (activityFilter === "person" && item.sourceKind !== "person") return false;
            if (activityFilter === "other" && item.sourceKind === "person") return false;
            if (activityThermostatId !== "all" && item.resourceId !== activityThermostatId) {
                return false;
            }
            return true;
        });
    }, [events, resourcesById, activityFilter, activityThermostatId]);

    const openEditComfort = (setting: ComfortSetting) => {
        setEditingComfort(setting);
    };

    const openNewComfort = () => {
        const fresh: ComfortSetting = {
            id: `custom-${Date.now()}`,
            name: "",
            icon: "sparkles",
            heatF: 69,
            coolF: 75,
            mode: "keep",
            builtin: false,
        };
        openEditComfort(fresh);
    };

    const handleSaveComfortSetting = (updated: ComfortSetting) => {
        const exists = comfortSettings.some((c) => c.id === updated.id);
        const nextList = exists
            ? comfortSettings.map((c) => (c.id === updated.id ? updated : c))
            : [...comfortSettings, updated];
        saveComfortMut.mutate(nextList);
    };

    const handleDeleteComfort = (setting: ComfortSetting) => {
        if (setting.builtin) return;
        if (!window.confirm(`Delete comfort setting "${setting.name}"?`)) return;
        saveComfortMut.mutate(comfortSettings.filter((c) => c.id !== setting.id));
    };

    const climateScheduleCount = automations.filter(
        (a) =>
            a.triggers.some((t) => t.type === "schedule") &&
            a.actions.some((act) => act.type === "invoke_command" && act.command_name.startsWith("climate.")),
    ).length;

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["resources"] });
            void qc.invalidateQueries({ queryKey: ["events"] });
        },
    });

    const applyComfortSetting = async (setting: ComfortSetting) => {
        setActivePreset(setting.id);
        await Promise.allSettled(
            thermostats.map(async (t) => {
                const payload = buildComfortCommandForThermostat(setting, t);
                await api.executeCommand(payload);
            }),
        );
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["events"] });
        toast.ok(`${setting.name} comfort setting applied`);
        window.setTimeout(() => setActivePreset(null), 1600);
    };

    const allTemps = [...thermostats, ...roomSensors]
        .map((r) => {
            const st = asState(r);
            return asNum(st.temp_f) ?? asNum(st.current_temp_f);
        })
        .filter((v): v is number => v !== null);
    const avgIndoorF = allTemps.length > 0 ? allTemps.reduce((a, b) => a + b, 0) / allTemps.length : null;

    const allHums = thermostats
        .map((r) => asNum(asState(r).humidity_pct))
        .filter((v): v is number => v !== null);
    const avgHumidity =
        allHums.length > 0 ? Math.round(allHums.reduce((a, b) => a + b, 0) / allHums.length) : null;
    const activeHeatingCount = thermostats.filter(
        (t) => (asStr(asState(t).hvac_state) ?? "").toLowerCase() === "heating",
    ).length;
    const activeCoolingCount = thermostats.filter(
        (t) => (asStr(asState(t).hvac_state) ?? "").toLowerCase() === "cooling",
    ).length;

    const canReorder = thermostats.length > 1 || roomSensors.length > 1;

    useEffect(() => {
        if (activityThermostatId !== "all") {
            const therm = thermostats.find((t) => t.id === activityThermostatId);
            if (therm) {
                useAppContextStore.getState().setEntity({
                    kind: "room",
                    id: therm.id,
                    label: therm.name,
                    subtitle: "Climate & HVAC",
                });
                return;
            }
        }
        if (assigningSensor) {
            useAppContextStore.getState().setEntity({
                kind: "room",
                id: assigningSensor.id,
                label: assigningSensor.name,
                subtitle: "Climate & HVAC",
            });
            return;
        }
        useAppContextStore.getState().setEntity(null);
    }, [activityThermostatId, assigningSensor, thermostats]);

    useEffect(() => {
        return () => {
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    return (
        <div className="w-full min-w-0 space-y-5 pb-28 md:pb-10">
            {/* Page Title + Ambient Telemetry Strip */}
            <div className="flex min-w-0 flex-wrap items-center justify-between gap-2.5 md:mb-6">
                <h1 className="hidden text-[24px] font-semibold tracking-tight text-[var(--text-primary)] md:block">
                    Climate
                </h1>
                <div className="no-scrollbar flex max-w-full min-w-0 w-full items-center gap-1.5 overflow-x-auto text-xs sm:w-auto">
                    {avgIndoorF !== null && (
                        <span className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 px-2.5 py-1 font-medium text-[var(--text-secondary)]">
                            <Thermometer className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                <RollingNumber value={avgIndoorF} decimals={1} suffix="°F" />
                            </span>
                            <span className="text-[var(--text-muted)]">indoor</span>
                        </span>
                    )}
                    {activeHeatingCount > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-2.5 py-1 font-semibold text-[var(--accent)]">
                            <Flame className="h-3 w-3 animate-pulse" />
                            Heating{activeHeatingCount > 1 ? ` · ${activeHeatingCount}` : ""}
                        </span>
                    )}
                    {activeCoolingCount > 0 && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--status-info)]/40 bg-[var(--status-info-bg)] px-2.5 py-1 font-semibold text-[var(--status-info)]">
                            <Snowflake className="h-3 w-3 animate-pulse" />
                            Cooling{activeCoolingCount > 1 ? ` · ${activeCoolingCount}` : ""}
                        </span>
                    )}
                    {avgHumidity !== null && (
                        <span className="inline-flex shrink-0 items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 px-2.5 py-1 font-mono text-[var(--text-secondary)]">
                            <Droplets className="h-3 w-3 text-[var(--status-info)]" />
                            <RollingNumber value={avgHumidity} suffix="%" />
                        </span>
                    )}
                    {weather && (
                        <Link
                            to="/weather"
                            className="inline-flex shrink-0 items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)]/80 px-2.5 py-1 text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                            <CloudSun className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                <RollingNumber
                                    value={weather.current.temperature}
                                    suffix={`°${weatherLoc.unit}`}
                                />
                            </span>
                            <span className="text-[var(--text-muted)]">{weatherCond.label}</span>
                            <ArrowUpRight className="h-3 w-3 text-[var(--accent)]" />
                        </Link>
                    )}
                </div>
            </div>

            {/* Full-Width Top Control Bar */}
            <div className="sentinel-surface-card flex w-full flex-col gap-2.5 rounded-2xl p-2 sm:p-2.5 lg:flex-row lg:items-center lg:justify-between">
                {/* Animated Sliding Primary Section Tabs */}
                <SegmentedControl
                    ariaLabel="Climate view"
                    value={tab}
                    onChange={(next) => {
                        setTab(next);
                        if (next !== "controls") setReorderMode(false);
                    }}
                    tone="accent"
                    className="w-full lg:w-auto lg:min-w-[350px]"
                    options={[
                        {
                            value: "controls",
                            label: (
                                <>
                                    <Thermometer className="h-3.5 w-3.5 shrink-0" />
                                    <span>Climate</span>
                                </>
                            ),
                        },
                        {
                            value: "comfort",
                            label: (
                                <>
                                    <SlidersHorizontal className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">Comfort</span>
                                </>
                            ),
                        },
                        {
                            value: "schedules",
                            label: (
                                <>
                                    <Clock className="h-3.5 w-3.5 shrink-0" />
                                    <span className="truncate">
                                        Timers{climateScheduleCount > 0 ? ` (${climateScheduleCount})` : ""}
                                    </span>
                                </>
                            ),
                        },
                    ]}
                />

                {/* Quick Comfort Settings + Reorder Toggle (full-width responsive) */}
                {thermostats.length > 0 && tab === "controls" && (
                    <div className="flex w-full flex-wrap items-center gap-2 lg:flex-1 lg:justify-end">
                        <div className="flex flex-wrap items-center gap-1 rounded-xl bg-[var(--bg-canvas)]/70 p-1">
                            {comfortSettings.slice(0, 4).map((p) => {
                                const Icon = getComfortIcon(p.icon);
                                const firstThermostat = thermostats[0];
                                const primaryMode = (
                                    (firstThermostat ? asStr(asState(firstThermostat).mode) : null) ?? "heat"
                                ).toLowerCase();
                                const hasOverrides = p.overrides && Object.keys(p.overrides).length > 0;
                                const badgeTemp = hasOverrides
                                    ? ""
                                    : p.mode === "cool" || (p.mode === "keep" && primaryMode === "cool")
                                      ? ` ${p.coolF}°`
                                      : p.mode === "auto" || (p.mode === "keep" && primaryMode === "auto")
                                        ? ` ${p.heatF}–${p.coolF}°`
                                        : ` ${p.heatF}°`;
                                return (
                                    <button
                                        key={p.id}
                                        type="button"
                                        onClick={() => void applyComfortSetting(p)}
                                        className={`inline-flex min-h-[36px] shrink-0 cursor-pointer items-center justify-center gap-1.5 whitespace-nowrap rounded-lg px-3 text-xs font-semibold transition active:scale-95 ${
                                            activePreset === p.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                                : "text-[var(--text-secondary)] hover:bg-[var(--bg-subtle)]/70 hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        <Icon className="h-3.5 w-3.5 shrink-0" />
                                        <span>
                                            {p.name}
                                            {badgeTemp}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>

                        {canReorder && (
                            <button
                                type="button"
                                onClick={() => setReorderMode((v) => !v)}
                                className={`inline-flex min-h-[38px] shrink-0 cursor-pointer items-center gap-1.5 rounded-xl border px-3 text-xs font-semibold transition ${
                                    reorderMode
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                {reorderMode ? (
                                    <>
                                        <Check className="h-3.5 w-3.5" />
                                        Done
                                    </>
                                ) : (
                                    <>
                                        <ArrowUpDown className="h-3.5 w-3.5" />
                                        Reorder
                                    </>
                                )}
                            </button>
                        )}
                    </div>
                )}

                {tab === "comfort" && (
                    <div className="flex w-full justify-end lg:w-auto">
                        <Button
                            variant="primary"
                            size="sm"
                            className="w-full lg:w-auto"
                            onClick={openNewComfort}
                        >
                            <Plus className="h-3.5 w-3.5" />
                            New Comfort Setting
                        </Button>
                    </div>
                )}
            </div>

            {thermostats.length === 0 ? (
                <EmptyState
                    title="No thermostats paired yet"
                    description="Pair your thermostat locally via HomeKit or cloud credentials in Integrations."
                    action={
                        <Link to="/integrations">
                            <Button variant="primary">Pair Thermostat →</Button>
                        </Link>
                    }
                />
            ) : tab === "schedules" ? (
                <DeviceSchedulePanel
                    key={scheduleSeed ? `${scheduleSeed.comfortId}-${scheduleSeed.nonce}` : "default"}
                    domain="climate"
                    targets={thermostats}
                    initialComfortId={scheduleSeed?.comfortId}
                    defaultOpen={Boolean(scheduleSeed)}
                />
            ) : tab === "comfort" ? (
                <div className="space-y-4">
                    <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
                        {comfortSettings.map((setting) => {
                            const Icon = getComfortIcon(setting.icon);
                            const isApplying = activePreset === setting.id;
                            const hasOverrides =
                                setting.overrides && Object.keys(setting.overrides).length > 0;
                            return (
                                <div
                                    key={setting.id}
                                    className="sentinel-surface-card flex flex-col justify-between gap-4 rounded-2xl p-4"
                                >
                                    <div className="space-y-3">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="flex items-center gap-2.5">
                                                <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                                    <Icon className="h-5 w-5" />
                                                </span>
                                                <div>
                                                    <div className="text-[15px] font-semibold text-[var(--text-primary)]">
                                                        {setting.name}
                                                    </div>
                                                    <div className="text-[11.5px] text-[var(--text-muted)]">
                                                        Mode:{" "}
                                                        {setting.mode === "keep"
                                                            ? "Keep current"
                                                            : formatModeLabel(setting.mode)}
                                                    </div>
                                                </div>
                                            </div>
                                            {setting.builtin && <Badge tone="neutral">Default</Badge>}
                                        </div>

                                        <div className="grid grid-cols-2 gap-2">
                                            <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/50 px-3 py-2">
                                                <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                                    <Flame className="h-3 w-3" />
                                                    Heat to
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                                    {setting.heatF}°F
                                                </div>
                                            </div>
                                            <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/50 px-3 py-2">
                                                <div className="flex items-center gap-1 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                                                    <Snowflake className="h-3 w-3" />
                                                    Cool to
                                                </div>
                                                <div className="mt-0.5 font-mono text-lg font-bold text-[var(--text-primary)]">
                                                    {setting.coolF}°F
                                                </div>
                                            </div>
                                        </div>

                                        {/* Per-zone custom target badges */}
                                        {hasOverrides && thermostats.length > 0 && (
                                            <div className="space-y-1 rounded-xl border border-[var(--border-subtle)]/60 bg-[var(--bg-canvas)]/50 px-3 py-2 text-[11.5px]">
                                                <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                                    Per-Zone Targets
                                                </div>
                                                {thermostats.map((t) => {
                                                    const r = resolveThermostatComfortTarget(setting, t.id);
                                                    return (
                                                        <div
                                                            key={t.id}
                                                            className="flex items-center justify-between gap-2"
                                                        >
                                                            <span className="truncate text-[var(--text-secondary)]">
                                                                {t.name}
                                                            </span>
                                                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                                {r.heatF}° / {r.coolF}°
                                                                {r.isCustom ? " ★" : ""}
                                                            </span>
                                                        </div>
                                                    );
                                                })}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex flex-wrap items-center gap-1.5 border-t border-[var(--border-subtle)]/60 pt-3">
                                        <Button
                                            variant="primary"
                                            size="sm"
                                            className="flex-1"
                                            onClick={() => void applyComfortSetting(setting)}
                                        >
                                            {isApplying ? (
                                                <Check className="h-3.5 w-3.5" />
                                            ) : (
                                                <Icon className="h-3.5 w-3.5" />
                                            )}
                                            {isApplying ? "Applied!" : "Apply"}
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            title="Schedule this comfort setting"
                                            onClick={() => {
                                                setScheduleSeed({
                                                    comfortId: setting.id,
                                                    nonce: Date.now(),
                                                });
                                                setTab("schedules");
                                            }}
                                        >
                                            <CalendarClock className="h-3.5 w-3.5" />
                                            Schedule
                                        </Button>
                                        <Button
                                            variant="secondary"
                                            size="sm"
                                            aria-label={`Edit ${setting.name}`}
                                            onClick={() => openEditComfort(setting)}
                                        >
                                            <Edit3 className="h-3.5 w-3.5" />
                                        </Button>
                                        {!setting.builtin && (
                                            <Button
                                                variant="ghost"
                                                size="sm"
                                                aria-label={`Delete ${setting.name}`}
                                                onClick={() => handleDeleteComfort(setting)}
                                                className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                            >
                                                <Trash2 className="h-3.5 w-3.5" />
                                            </Button>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                </div>
            ) : (
                <>
                    {/* Reorder helper banner */}
                    {reorderMode && (
                        <div className="flex items-center justify-between gap-3 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)] px-4 py-2.5 text-xs text-[var(--accent)]">
                            <span className="font-medium">
                                Drag the grip handles or tap arrows to reorder your thermostats and room
                                sensors. Saved per account.
                            </span>
                            <button
                                type="button"
                                onClick={() => setReorderMode(false)}
                                className="shrink-0 cursor-pointer rounded-full bg-[var(--accent)] px-3 py-1 font-semibold text-[var(--accent-fg)]"
                            >
                                Done
                            </button>
                        </div>
                    )}

                    {/* Thermostats Grid (Sortable) */}
                    <DragDropProvider
                        sensors={CLIMATE_DND_SENSORS}
                        onDragEnd={(event) => {
                            if (event.canceled || !isSortableOperation(event.operation)) return;
                            const currentIds = thermostats.map((t) => t.id);
                            const nextIds = move(currentIds, event);
                            const changed =
                                nextIds.length === currentIds.length &&
                                nextIds.some((id, idx) => id !== currentIds[idx]);
                            if (changed) {
                                saveThermostatOrder(nextIds);
                                toast.ok("Thermostat order saved");
                            }
                        }}
                    >
                        <div className="grid gap-5 md:grid-cols-2">
                            {thermostats.map((t, idx) => (
                                <EcobeeConsoleCard
                                    key={t.id}
                                    thermostat={t}
                                    index={idx}
                                    totalCount={thermostats.length}
                                    reorderMode={reorderMode}
                                    onMoveOrder={(delta) => {
                                        const nextIds = moveIdByOffset(
                                            thermostats.map((x) => x.id),
                                            idx,
                                            delta,
                                        );
                                        saveThermostatOrder(nextIds);
                                    }}
                                    isPending={cmdMut.isPending}
                                    onCommand={(command_name, input) =>
                                        cmdMut.mutate({ command_name, resource_id: t.id, input })
                                    }
                                />
                            ))}
                        </div>
                        <DragOverlay dropAnimation={CLIMATE_DROP_ANIMATION}>
                            {(source) => {
                                const dragged = thermostats.find((t) => t.id === String(source.id));
                                if (!dragged) return null;
                                return (
                                    <div className="sentinel-surface-card pointer-events-none flex items-center gap-2.5 rounded-2xl px-4 py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                        <GripVertical className="h-4 w-4 text-[var(--accent)]" />
                                        {dragged.name}
                                    </div>
                                );
                            }}
                        </DragOverlay>
                    </DragDropProvider>

                    {/* Room SmartSensors Grid (Sortable) */}
                    {roomSensors.length > 0 && (
                        <div className="space-y-2.5">
                            <div className="flex items-center justify-between px-0.5">
                                <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                                    Room Sensors
                                </h2>
                                {reorderMode && (
                                    <span className="text-[11.5px] text-[var(--accent)]">
                                        Drag or tap arrows to reorder rooms
                                    </span>
                                )}
                            </div>
                            <DragDropProvider
                                sensors={CLIMATE_DND_SENSORS}
                                onDragEnd={(event) => {
                                    if (event.canceled || !isSortableOperation(event.operation)) {
                                        return;
                                    }
                                    const currentIds = roomSensors.map((s) => s.id);
                                    const nextIds = move(currentIds, event);
                                    const changed =
                                        nextIds.length === currentIds.length &&
                                        nextIds.some((id, idx) => id !== currentIds[idx]);
                                    if (changed) {
                                        saveSensorOrder(nextIds);
                                        toast.ok("Room order saved");
                                    }
                                }}
                            >
                                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                                    {roomSensors.map((s, idx) => (
                                        <SortableRoomSensorCard
                                            key={s.id}
                                            sensor={s}
                                            index={idx}
                                            totalCount={roomSensors.length}
                                            avgIndoorF={avgIndoorF}
                                            reorderMode={reorderMode}
                                            members={householdMembers}
                                            onAssign={() => setAssigningSensor(s)}
                                            onMoveOrder={(delta) => {
                                                const nextIds = moveIdByOffset(
                                                    roomSensors.map((x) => x.id),
                                                    idx,
                                                    delta,
                                                );
                                                saveSensorOrder(nextIds);
                                            }}
                                        />
                                    ))}
                                </div>
                                <DragOverlay dropAnimation={CLIMATE_DROP_ANIMATION}>
                                    {(source) => {
                                        const dragged = roomSensors.find((s) => s.id === String(source.id));
                                        if (!dragged) return null;
                                        return (
                                            <div className="sentinel-surface-card pointer-events-none flex items-center gap-2 rounded-2xl px-4 py-3 text-sm font-semibold text-[var(--text-primary)] shadow-[var(--shadow-md)] ring-2 ring-[var(--accent)]">
                                                <GripVertical className="h-4 w-4 text-[var(--accent)]" />
                                                {dragged.name}
                                            </div>
                                        );
                                    }}
                                </DragOverlay>
                            </DragDropProvider>
                        </div>
                    )}

                    {/* Live 24h / 3d / 7d HVAC Runtime Timeline */}
                    <ClimateRuntimeTimelineCard orderedThermostatIds={thermostats.map((t) => t.id)} />

                    {/* Compact Outdoor Weather & Full-Screen Radar Launcher */}
                    <section className="sentinel-surface-card flex flex-wrap items-center justify-between gap-3 rounded-2xl px-4 py-3.5">
                        <div className="flex items-center gap-3">
                            <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Radio className="h-5 w-5" />
                            </span>
                            <div>
                                <div className="text-sm font-bold text-[var(--text-primary)]">
                                    Outdoor Weather &amp; Live Radar
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    {weather
                                        ? `${weatherLoc.label} · ${weather.current.temperature}°${weatherLoc.unit} ${weatherCond.label} · NOAA NEXRAD + HRRR Forecast`
                                        : "Full-screen NOAA NEXRAD Doppler radar, +12h HRRR forecast & overlays"}
                                </div>
                            </div>
                        </div>
                        <div className="flex items-center gap-2">
                            <Link
                                to="/weather"
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-3 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)]"
                            >
                                Weather
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                            <Link
                                to="/radar"
                                className="inline-flex min-h-[36px] items-center gap-1.5 rounded-xl bg-[var(--accent)] px-3 text-xs font-bold text-[var(--accent-fg)] shadow-sm transition hover:opacity-95"
                            >
                                Open Radar
                                <ArrowUpRight className="h-3.5 w-3.5" />
                            </Link>
                        </div>
                    </section>

                    {/* Interactive Multi-Zone Temperature & Humidity Chart with HVAC Overlay */}
                    <ClimateTelemetryChartCard orderedThermostatIds={thermostats.map((t) => t.id)} />

                    {/* Climate Activity Feed ("Who changed the temps") */}
                    <section className="space-y-2.5 pt-1">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 px-0.5">
                                <Activity className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <h2 className="text-[13px] font-semibold text-[var(--text-muted)]">
                                    Climate Activity
                                </h2>
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                                <div className="inline-flex rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 p-0.5 text-[11.5px]">
                                    {(
                                        [
                                            { id: "all", label: "All" },
                                            { id: "person", label: "People" },
                                            { id: "other", label: "Schedules & Wall" },
                                        ] as const
                                    ).map((opt) => (
                                        <button
                                            key={opt.id}
                                            type="button"
                                            onClick={() => setActivityFilter(opt.id)}
                                            className={`cursor-pointer rounded-full px-2.5 py-1 font-semibold transition ${
                                                activityFilter === opt.id
                                                    ? "sentinel-nav-pill-active"
                                                    : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {opt.label}
                                        </button>
                                    ))}
                                </div>
                                {thermostats.length > 1 && (
                                    <select
                                        value={activityThermostatId}
                                        onChange={(e) => setActivityThermostatId(e.target.value)}
                                        aria-label="Filter activity by thermostat"
                                        className="rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)]"
                                    >
                                        <option value="all">All Zones</option>
                                        {thermostats.map((t) => (
                                            <option key={t.id} value={t.id}>
                                                {t.name}
                                            </option>
                                        ))}
                                    </select>
                                )}
                            </div>
                        </div>

                        {activityFeed.length === 0 ? (
                            <div className="sentinel-surface-card rounded-2xl px-4 py-6 text-center text-[13px] text-[var(--text-muted)]">
                                No temperature or mode changes logged yet. Any adjustment made by household
                                members, schedules, or on the wall thermostat appears here.
                            </div>
                        ) : (
                            <div className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/65 overflow-hidden rounded-2xl">
                                {activityFeed.slice(0, 25).map((item) => {
                                    const initial = item.actor.slice(0, 1).toUpperCase();
                                    return (
                                        <div
                                            key={item.id}
                                            className="flex items-center justify-between gap-3 px-4 py-3 text-[13.5px] sm:py-2.5 sm:text-[13px]"
                                        >
                                            <div className="flex min-w-0 items-center gap-2.5">
                                                <span
                                                    className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-xs font-bold ${
                                                        item.sourceKind === "person"
                                                            ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                                    }`}
                                                >
                                                    {item.sourceKind === "person" ? (
                                                        initial
                                                    ) : item.sourceKind === "schedule" ? (
                                                        <Clock className="h-3.5 w-3.5" />
                                                    ) : (
                                                        <Thermometer className="h-3.5 w-3.5" />
                                                    )}
                                                </span>
                                                <div className="min-w-0">
                                                    <div className="flex flex-wrap items-center gap-1.5">
                                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                                            {item.title}
                                                        </span>
                                                        {item.deltaLabel && (
                                                            <span
                                                                className={`inline-flex items-center gap-0.5 rounded-full px-1.5 py-0.5 font-mono text-[10.5px] font-bold ${
                                                                    item.direction === "up"
                                                                        ? "bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                                                }`}
                                                            >
                                                                {item.direction === "up" ? (
                                                                    <TrendingUp className="h-2.5 w-2.5" />
                                                                ) : (
                                                                    <TrendingDown className="h-2.5 w-2.5" />
                                                                )}
                                                                {item.deltaLabel}
                                                            </span>
                                                        )}
                                                    </div>
                                                    <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                        {item.detail}
                                                    </div>
                                                </div>
                                            </div>
                                            <div className="shrink-0 text-right font-mono text-[11px] text-[var(--text-muted)]">
                                                <div>{formatRelativeShort(item.timestamp)}</div>
                                                <div className="text-[10px] opacity-75">
                                                    {new Date(item.timestamp).toLocaleTimeString([], {
                                                        hour: "numeric",
                                                        minute: "2-digit",
                                                    })}
                                                </div>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        )}
                    </section>
                </>
            )}

            <ComfortSettingsModal
                editingComfort={editingComfort}
                thermostats={thermostats}
                isSaving={saveComfortMut.isPending}
                onClose={() => setEditingComfort(null)}
                onSave={handleSaveComfortSetting}
            />

            <DeviceAssignmentModal resource={assigningSensor} onClose={() => setAssigningSensor(null)} />
        </div>
    );
}
