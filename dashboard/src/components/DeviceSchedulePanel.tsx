import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Clock, Play, Plus, Sunrise, Sunset, Trash2 } from "lucide-react";
import {
    COMFORT_PREF_KEY,
    buildComfortCommandForThermostat,
    getComfortIcon,
    parseComfortSettings,
    resolveThermostatComfortTarget,
} from "../climate/comfortSettings";
import { api, sentinelQueries, type AutomationDefinition, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { useLocalWeather } from "../hooks/useLocalWeather";
import {
    buildSolarScheduleExpr,
    computeSolarTime,
    formatSolarClock,
    formatSolarLabel,
    type SolarEventKind,
} from "../utils/solar";
import { generateUuid } from "../utils/uuid";
import { Button, IosSwitch, ModalDialog } from "./ui";

const SOLAR_OFFSETS = [-30, -15, 0, 15, 30, 60] as const;

const DAYS = [
    { key: "mon", short: "M", label: "Mon" },
    { key: "tue", short: "T", label: "Tue" },
    { key: "wed", short: "W", label: "Wed" },
    { key: "thu", short: "T", label: "Thu" },
    { key: "fri", short: "F", label: "Fri" },
    { key: "sat", short: "S", label: "Sat" },
    { key: "sun", short: "S", label: "Sun" },
] as const;

const ALL_DAYS = DAYS.map((d) => d.key);

const TIME_PRESETS = [
    { label: "6:30 AM", hhmm: "06:30" },
    { label: "5:30 PM", hhmm: "17:30" },
    { label: "8:00 PM", hhmm: "20:00" },
    { label: "10:30 PM", hhmm: "22:30" },
] as const;

interface HueScene {
    id: string;
    name: string;
}

function format12Hour(hhmm: string): string {
    const [hStr, mStr] = hhmm.split(":");
    const h = Number(hStr ?? 0);
    const m = Number(mStr ?? 0);
    if (!Number.isFinite(h) || !Number.isFinite(m)) return hhmm;
    const suffix = h >= 12 ? "PM" : "AM";
    const h12 = h % 12 === 0 ? 12 : h % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${suffix}`;
}

function formatDaysLabel(daysPart: string | undefined): string {
    if (!daysPart) return "Every day";
    const ds = daysPart.split(",").filter(Boolean);
    if (ds.length === 0 || ds.length === 7) return "Every day";
    if (ds.length === 5 && ["mon", "tue", "wed", "thu", "fri"].every((d) => ds.includes(d))) {
        return "Weekdays";
    }
    if (ds.length === 2 && ds.includes("sat") && ds.includes("sun")) {
        return "Weekends";
    }
    return ds.map((d) => d.slice(0, 1).toUpperCase() + d.slice(1, 3)).join(", ");
}

type ParsedDisplaySchedule =
    | { kind: "clock"; hhmm: string; daysLabel: string }
    | { kind: "solar"; event: SolarEventKind; offsetMinutes: number; daysLabel: string };

function parseScheduleExpr(expr: string): ParsedDisplaySchedule | null {
    const trimmed = expr.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("sunrise") || lower.startsWith("sunset")) {
        const [mainPart = lower, daysPart] = lower.split("@");
        const event: SolarEventKind = mainPart.startsWith("sunrise") ? "sunrise" : "sunset";
        const rest = mainPart.slice(event.length).replace(/m$/, "").trim();
        const offsetMinutes =
            rest.length > 0 && Number.isFinite(Number(rest))
                ? Math.max(-180, Math.min(180, Math.round(Number(rest))))
                : 0;
        return { kind: "solar", event, offsetMinutes, daysLabel: formatDaysLabel(daysPart) };
    }
    if (trimmed.startsWith("local:")) {
        const rest = trimmed.slice(6);
        const [hhmm, daysPart] = rest.split("@");
        if (!hhmm) return null;
        return { kind: "clock", hhmm, daysLabel: formatDaysLabel(daysPart) };
    }
    if (trimmed.startsWith("daily:")) {
        return { kind: "clock", hhmm: trimmed.slice(6), daysLabel: "Daily (UTC)" };
    }
    return null;
}

function summarizeSingleClimateAction(
    action: Extract<AutomationDefinition["actions"][number], { type: "invoke_command" }>,
    resourcesById: Map<string, Resource>,
): string {
    const res = action.resource_id ? resourcesById.get(action.resource_id) : undefined;
    const targetName = res?.name ?? "Thermostat";
    const input = (action.input ?? {}) as Record<string, unknown>;
    switch (action.command_name) {
        case "climate.set_target_temperature": {
            const modeStr = typeof input.mode === "string" ? input.mode.toLowerCase() : null;
            if (
                modeStr === "auto" ||
                (input.target_temp_f === undefined &&
                    input.heat_setpoint_f !== undefined &&
                    input.cool_setpoint_f !== undefined)
            ) {
                return `${targetName} → ${String(input.heat_setpoint_f ?? 68)}°–${String(input.cool_setpoint_f ?? 74)}°F`;
            }
            const tVal = input.target_temp_f ?? input.heat_setpoint_f ?? 70;
            return `${targetName} → ${String(tVal)}°F${modeStr ? ` (${modeStr})` : ""}`;
        }
        case "climate.set_mode":
            return `${targetName} → ${String(input.mode ?? "heat")}`;
        case "climate.set_comfort_mode":
            return `${targetName} → ${String(input.comfort_mode ?? "home")}`;
        case "climate.resume_schedule":
            return `${targetName} → Resume Schedule`;
        default:
            return `${targetName} → ${action.command_name}`;
    }
}

function summarizeAction(def: AutomationDefinition, resourcesById: Map<string, Resource>): string {
    const invokeActions = def.actions.filter(
        (a): a is Extract<AutomationDefinition["actions"][number], { type: "invoke_command" }> =>
            a.type === "invoke_command",
    );
    const first = invokeActions[0];
    if (!first) return "Custom action";

    if (invokeActions.length > 1 && invokeActions.every((a) => a.command_name.startsWith("climate."))) {
        return invokeActions.map((a) => summarizeSingleClimateAction(a, resourcesById)).join(" · ");
    }

    if (first.command_name.startsWith("climate.")) {
        return summarizeSingleClimateAction(first, resourcesById);
    }

    const res = first.resource_id ? resourcesById.get(first.resource_id) : undefined;
    const targetName = res?.name ?? "Device";
    const input = (first.input ?? {}) as Record<string, unknown>;
    switch (first.command_name) {
        case "switch.set_state":
            return `${targetName} → ${input.on ? "Turn On" : "Turn Off"}`;
        case "light.set_brightness":
            return `${targetName} → ${String(input.brightness ?? 100)}%`;
        case "scene.activate": {
            const st = (res?.state ?? {}) as Record<string, unknown>;
            const scenes = Array.isArray(st.scenes) ? (st.scenes as HueScene[]) : [];
            const sc = scenes.find((s) => s.id === input.scene_id);
            return `${targetName} → Scene "${sc?.name ?? String(input.scene_id ?? "")}"`;
        }
        case "camera.set_lcd_message": {
            const mt = String(input.message_type ?? "CUSTOM_MESSAGE").toUpperCase();
            if (mt === "RESET") return `${targetName} → Reset to Welcome`;
            if (mt === "DO_NOT_DISTURB") return `${targetName} → Do Not Disturb`;
            if (mt === "LEAVE_PACKAGE_AT_DOOR") return `${targetName} → Leave Package`;
            return `${targetName} → "${String(input.text ?? "Welcome")}"`;
        }
        default:
            return `${targetName} → ${first.command_name}`;
    }
}

export function DeviceSchedulePanel({
    domain,
    targets,
    defaultTargetId,
    singleTarget = false,
    initialComfortId,
    defaultOpen = false,
}: {
    domain: "lights" | "climate" | "plugs" | "doorbells";
    targets: Resource[];
    defaultTargetId?: string;
    singleTarget?: boolean;
    initialComfortId?: string;
    defaultOpen?: boolean;
}) {
    const qc = useQueryClient();
    const { data: automations = [] } = useQuery(sentinelQueries.automations());
    const { data: comfortPref } = useQuery({
        queryKey: ["preference", COMFORT_PREF_KEY],
        queryFn: () => api.getPreference(COMFORT_PREF_KEY),
        enabled: domain === "climate",
        staleTime: 60_000,
    });
    const comfortSettings = parseComfortSettings(comfortPref);
    const { location: weatherLocation, configured: hasHomeLocation } = useLocalWeather();
    const [today] = useState(() => new Date());
    const [sheetOpen, setSheetOpen] = useState(defaultOpen);

    const [targetId, setTargetId] = useState<string>(defaultTargetId ?? targets[0]?.id ?? "");
    const [triggerMode, setTriggerMode] = useState<"clock" | "sunrise" | "sunset">("clock");
    const [time, setTime] = useState<string>(
        domain === "climate" ? "22:30" : domain === "doorbells" ? "21:00" : "18:00",
    );
    const [solarOffset, setSolarOffset] = useState<number>(0);
    const [selectedDays, setSelectedDays] = useState<string[]>([...ALL_DAYS]);
    const [lightAction, setLightAction] = useState<"on" | "off" | "scene">("on");
    const [plugAction, setPlugAction] = useState<"on" | "off">("on");
    const [doorbellPreset, setDoorbellPreset] = useState<
        "DO_NOT_DISTURB" | "LEAVE_PACKAGE_AT_DOOR" | "RESET" | "CUSTOM_MESSAGE"
    >("DO_NOT_DISTURB");
    const [doorbellCustomText, setDoorbellCustomText] = useState<string>("");
    const [brightness, setBrightness] = useState<number>(100);
    const [sceneId, setSceneId] = useState<string>("");
    const [climateAction, setClimateAction] = useState<"comfort" | "temp" | "mode">(
        domain === "climate" && (Boolean(initialComfortId) || !singleTarget) ? "comfort" : "temp",
    );
    const [selectedComfortId, setSelectedComfortId] = useState<string>(initialComfortId ?? "sleep");
    const [comfortScope, setComfortScope] = useState<"all" | "single">(singleTarget ? "single" : "all");
    const [targetTempF, setTargetTempF] = useState<number>(68);
    const [climateMode, setClimateMode] = useState<string>("heat");
    const [customName, setCustomName] = useState<string>("");
    const [error, setError] = useState<string | null>(null);

    const effectiveComfort =
        comfortSettings.find((c) => c.id === selectedComfortId) ?? comfortSettings[0] ?? null;

    const effectiveTargetId = targets.some((t) => t.id === targetId) ? targetId : (targets[0]?.id ?? "");
    const selectedTarget = targets.find((t) => t.id === effectiveTargetId);
    const targetScenes: HueScene[] = (() => {
        const st = (selectedTarget?.state ?? {}) as Record<string, unknown>;
        return Array.isArray(st.scenes) ? (st.scenes as HueScene[]) : [];
    })();
    const effectiveSceneId = targetScenes.some((s) => s.id === sceneId)
        ? sceneId
        : (targetScenes[0]?.id ?? "");

    const resourcesById = new Map(targets.map((t) => [t.id, t]));
    const targetIdSet = new Set(targets.map((t) => t.id));

    const domainSchedules = automations.filter((def) => {
        const hasSchedule = def.triggers.some((t) => t.type === "schedule");
        if (!hasSchedule) return false;
        return def.actions.some((a) => {
            if (a.type !== "invoke_command") return false;
            if (singleTarget) {
                return Boolean(a.resource_id && targetIdSet.has(a.resource_id));
            }
            if (a.resource_id && targetIdSet.has(a.resource_id)) return true;
            if (domain === "lights") {
                return a.command_name.startsWith("light.") || a.command_name === "scene.activate";
            }
            if (domain === "climate") {
                return a.command_name.startsWith("climate.");
            }
            if (domain === "doorbells") {
                return a.command_name === "camera.set_lcd_message";
            }
            return false;
        });
    });

    const saveMut = useMutation({
        mutationFn: api.saveAutomation,
        onSuccess: (saved) => {
            setError(null);
            setCustomName("");
            setSheetOpen(false);
            toast.ok(`Saved "${saved.name}"`);
            void qc.invalidateQueries({ queryKey: ["automations"] });
        },
        onError: (err) => {
            const msg = err instanceof Error ? err.message : "Failed to save timer";
            setError(msg);
            toast.err(msg);
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteAutomation,
        onSuccess: () => {
            toast.info("Schedule removed");
            void qc.invalidateQueries({ queryKey: ["automations"] });
        },
    });

    const runNowMut = useMutation({
        mutationFn: (id: string) =>
            api.executeCommand({
                command_name: "automation.trigger",
                input: { automation_id: id },
            }),
        onSuccess: () => {
            toast.ok("Schedule triggered");
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to run schedule");
        },
    });

    const toggleDay = (dayKey: string) => {
        setSelectedDays((prev) =>
            prev.includes(dayKey)
                ? prev.length > 1
                    ? prev.filter((d) => d !== dayKey)
                    : prev
                : [...prev, dayKey],
        );
    };

    const handleCreate = (e: FormEvent) => {
        e.preventDefault();
        if (!selectedTarget) {
            setError("Select a device first.");
            return;
        }
        const daySuffix =
            selectedDays.length === 7 || selectedDays.length === 0 ? "" : `@${selectedDays.join(",")}`;
        const isSolar = triggerMode === "sunrise" || triggerMode === "sunset";
        const expression = isSolar
            ? buildSolarScheduleExpr(triggerMode, solarOffset, selectedDays)
            : `local:${time}${daySuffix}`;
        const timeText = isSolar ? formatSolarLabel(triggerMode, solarOffset) : format12Hour(time);

        if (isSolar && hasHomeLocation) {
            // Keep backend solar engine synced with the household's configured location
            void api.putPreference("home_location", weatherLocation).catch(() => {});
        }

        let actions: AutomationDefinition["actions"] = [];
        let autoLabel = `${selectedTarget.name} · ${timeText}`;

        if (domain === "climate" && climateAction === "comfort" && effectiveComfort) {
            const targetList = singleTarget || comfortScope === "single" ? [selectedTarget] : targets;
            actions = targetList.map((t) => ({
                type: "invoke_command" as const,
                ...buildComfortCommandForThermostat(effectiveComfort, t),
            }));
            autoLabel =
                targetList.length > 1
                    ? `${effectiveComfort.name} Comfort · ${timeText}`
                    : `${selectedTarget.name} · ${effectiveComfort.name} · ${timeText}`;
        } else {
            let command_name = "switch.set_state";
            let input: Record<string, unknown> = { on: true };

            if (domain === "lights") {
                if (lightAction === "off") {
                    command_name = "switch.set_state";
                    input = { on: false };
                    autoLabel = `${selectedTarget.name} Off · ${timeText}`;
                } else if (lightAction === "scene" && effectiveSceneId) {
                    const sc = targetScenes.find((s) => s.id === effectiveSceneId);
                    command_name = "scene.activate";
                    input = { scene_id: effectiveSceneId };
                    autoLabel = `${selectedTarget.name} ${sc?.name ?? "Scene"} · ${timeText}`;
                } else if (
                    (selectedTarget.kind as string) === "light_group" ||
                    selectedTarget.capabilities.some((c) => (c.kind as string) === "dimmable")
                ) {
                    command_name = "light.set_brightness";
                    input = { brightness };
                    autoLabel = `${selectedTarget.name} ${brightness}% · ${timeText}`;
                } else {
                    command_name = "switch.set_state";
                    input = { on: true };
                    autoLabel = `${selectedTarget.name} On · ${timeText}`;
                }
            } else if (domain === "plugs") {
                command_name = "switch.set_state";
                input = { on: plugAction === "on" };
                autoLabel = `${selectedTarget.name} ${plugAction === "on" ? "On" : "Off"} · ${timeText}`;
            } else if (domain === "doorbells") {
                command_name = "camera.set_lcd_message";
                if (doorbellPreset === "CUSTOM_MESSAGE") {
                    const msg = doorbellCustomText.trim().slice(0, 30);
                    if (!msg) {
                        setError("Enter a screen message (up to 30 characters).");
                        return;
                    }
                    input = { message_type: "CUSTOM_MESSAGE", text: msg, duration_minutes: 0 };
                    autoLabel = `${selectedTarget.name} "${msg}" · ${timeText}`;
                } else {
                    input = { message_type: doorbellPreset, duration_minutes: 0 };
                    const presetText =
                        doorbellPreset === "DO_NOT_DISTURB"
                            ? "Do Not Disturb"
                            : doorbellPreset === "LEAVE_PACKAGE_AT_DOOR"
                              ? "Leave Package"
                              : "Welcome";
                    autoLabel = `${selectedTarget.name} ${presetText} · ${timeText}`;
                }
            } else if (climateAction === "mode") {
                command_name = "climate.set_mode";
                input = { mode: climateMode };
                autoLabel = `${selectedTarget.name} ${climateMode} · ${timeText}`;
            } else {
                command_name = "climate.set_target_temperature";
                input = { target_temp_f: targetTempF };
                autoLabel = `${selectedTarget.name} ${targetTempF}°F · ${timeText}`;
            }

            actions = [
                {
                    type: "invoke_command",
                    command_name,
                    resource_id: selectedTarget.id,
                    input,
                },
            ];
        }

        const domainLabel =
            domain === "lights"
                ? "Lights"
                : domain === "plugs"
                  ? "Plugs"
                  : domain === "doorbells"
                    ? "Doorbells"
                    : "Climate";
        const now = new Date().toISOString();
        const def: AutomationDefinition = {
            id: generateUuid(),
            name: customName.trim() || autoLabel,
            description: `Scheduled via ${domainLabel} page (${expression})`,
            enabled: true,
            triggers: [{ type: "schedule", expression }],
            conditions: [],
            actions,
            policy: {
                max_concurrency: 1,
                cooldown_seconds: 5,
                debounce_seconds: 0,
                max_chain_depth: 3,
                on_failure: "stop",
            },
            created_at: now,
            updated_at: now,
        };
        saveMut.mutate(def);
    };

    const toggleEnabled = (def: AutomationDefinition) => {
        saveMut.mutate({
            ...def,
            enabled: !def.enabled,
            updated_at: new Date().toISOString(),
        });
    };

    const sheetTitle = singleTarget && selectedTarget ? `Timer for ${selectedTarget.name}` : "New Timer";

    return (
        <>
            <section className="sentinel-surface-card space-y-3.5 rounded-[22px] p-4 sm:p-5">
                <div className="flex items-center justify-between gap-3">
                    <div className="flex items-center gap-2">
                        <h3 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                            Timers
                        </h3>
                        {domainSchedules.length > 0 && (
                            <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[11px] font-semibold text-[var(--text-muted)]">
                                {domainSchedules.length}
                            </span>
                        )}
                    </div>
                    <button
                        type="button"
                        onClick={() => {
                            setError(null);
                            setSheetOpen(true);
                        }}
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-[0.97]"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        Add Timer
                    </button>
                </div>

                {domainSchedules.length === 0 ? (
                    <div className="flex flex-col items-center justify-center rounded-2xl bg-[var(--bg-subtle)]/40 px-5 py-8 text-center">
                        <Clock className="h-6 w-6 text-[var(--text-muted)] opacity-60" />
                        <div className="mt-2 text-[14px] font-semibold text-[var(--text-primary)]">
                            No timers yet
                        </div>
                        <p className="mt-1 max-w-xs text-[12.5px] text-[var(--text-muted)]">
                            {domain === "lights"
                                ? "Turn lights on at sunset, off at bedtime, or trigger a scene automatically."
                                : domain === "plugs"
                                  ? "Power on or shut off automatically on your schedule."
                                  : domain === "doorbells"
                                    ? "Show Do Not Disturb at night, Welcome in the morning, or a custom message on schedule."
                                    : "Adjust temperature automatically for morning, sleep, or away."}
                        </p>
                    </div>
                ) : (
                    <div className="divide-y divide-[var(--border-subtle)]/60">
                        {domainSchedules.map((def) => {
                            const schedTrig = def.triggers.find((t) => t.type === "schedule");
                            const parsed =
                                schedTrig && schedTrig.type === "schedule"
                                    ? parseScheduleExpr(schedTrig.expression)
                                    : null;
                            return (
                                <div
                                    key={def.id}
                                    className={`flex items-center justify-between gap-3 py-3.5 first:pt-1 last:pb-1 transition ${
                                        def.enabled ? "" : "opacity-55"
                                    }`}
                                >
                                    <div className="min-w-0 flex-1">
                                        <div className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
                                            <span className="inline-flex items-center gap-1 font-mono text-[18px] font-semibold tracking-tight tabular-nums text-[var(--text-primary)]">
                                                {parsed?.kind === "solar" ? (
                                                    <>
                                                        {parsed.event === "sunrise" ? (
                                                            <Sunrise className="h-4 w-4 text-[var(--accent)]" />
                                                        ) : (
                                                            <Sunset className="h-4 w-4 text-[var(--accent)]" />
                                                        )}
                                                        <span>
                                                            {formatSolarLabel(
                                                                parsed.event,
                                                                parsed.offsetMinutes,
                                                            )}
                                                        </span>
                                                    </>
                                                ) : parsed?.kind === "clock" ? (
                                                    format12Hour(parsed.hhmm)
                                                ) : (
                                                    "Scheduled"
                                                )}
                                            </span>
                                            <span className="text-[12px] font-medium text-[var(--text-muted)]">
                                                {parsed?.kind === "solar"
                                                    ? `~${formatSolarClock(
                                                          computeSolarTime(
                                                              today,
                                                              weatherLocation.latitude,
                                                              weatherLocation.longitude,
                                                              parsed.event,
                                                              parsed.offsetMinutes,
                                                          ),
                                                      )} · ${parsed.daysLabel}`
                                                    : (parsed?.daysLabel ?? "Active")}
                                            </span>
                                        </div>
                                        <div className="mt-0.5 truncate text-[13px] font-medium text-[var(--text-secondary)]">
                                            {singleTarget ? summarizeAction(def, resourcesById) : def.name}
                                        </div>
                                        {!singleTarget && domain === "climate" && (
                                            <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                                {summarizeAction(def, resourcesById)}
                                            </div>
                                        )}
                                    </div>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <button
                                            type="button"
                                            onClick={() => runNowMut.mutate(def.id)}
                                            title="Run now"
                                            aria-label={`Test ${def.name}`}
                                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                                        >
                                            <Play className="h-3.5 w-3.5" />
                                        </button>
                                        <button
                                            type="button"
                                            onClick={() => deleteMut.mutate(def.id)}
                                            aria-label={`Delete ${def.name}`}
                                            className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-subtle)] text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] active:scale-95"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                        <div className="pl-1">
                                            <IosSwitch
                                                size="sm"
                                                checked={def.enabled}
                                                ariaLabel={`Toggle ${def.name}`}
                                                onChange={() => toggleEnabled(def)}
                                            />
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </section>

            {/* Add Timer Slide-Up Sheet */}
            <ModalDialog
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                title={sheetTitle}
                size="sm"
                footer={
                    <>
                        <Button variant="ghost" size="sm" onClick={() => setSheetOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            form="sentinel-timer-form"
                            variant="primary"
                            size="sm"
                            disabled={saveMut.isPending}
                        >
                            {saveMut.isPending ? "Saving…" : "Save Timer"}
                        </Button>
                    </>
                }
            >
                <form id="sentinel-timer-form" onSubmit={handleCreate} className="space-y-4">
                    {/* Target (hidden when locked to a single device page or applying Comfort Setting to all zones) */}
                    {!singleTarget &&
                        !(domain === "climate" && climateAction === "comfort" && comfortScope === "all") && (
                            <div>
                                <label className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                    {domain === "lights"
                                        ? "Room or Light"
                                        : domain === "plugs"
                                          ? "Device"
                                          : domain === "doorbells"
                                            ? "Doorbell"
                                            : "Thermostat"}
                                </label>
                                <select
                                    value={effectiveTargetId}
                                    onChange={(e) => setTargetId(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px] font-medium text-[var(--text-primary)]"
                                >
                                    {targets.map((t) => (
                                        <option key={t.id} value={t.id}>
                                            {t.name}
                                            {(t.kind as string) === "light_group" ? " (Room)" : ""}
                                        </option>
                                    ))}
                                </select>
                            </div>
                        )}

                    {/* Trigger: Time vs Sunrise vs Sunset */}
                    <div className="space-y-3">
                        <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1">
                            {(
                                [
                                    { id: "clock", label: "Time", Icon: Clock },
                                    { id: "sunrise", label: "Sunrise", Icon: Sunrise },
                                    { id: "sunset", label: "Sunset", Icon: Sunset },
                                ] as const
                            ).map(({ id, label, Icon }) => (
                                <button
                                    key={id}
                                    type="button"
                                    onClick={() => setTriggerMode(id)}
                                    className={`inline-flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl text-[13px] font-semibold transition ${
                                        triggerMode === id
                                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                            : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <Icon className="h-3.5 w-3.5" />
                                    {label}
                                </button>
                            ))}
                        </div>

                        {triggerMode === "clock" ? (
                            <>
                                <input
                                    type="time"
                                    value={time}
                                    onChange={(e) => setTime(e.target.value)}
                                    required
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-3 font-mono text-[18px] font-semibold text-[var(--text-primary)]"
                                />
                                <div className="flex flex-wrap gap-1.5">
                                    {TIME_PRESETS.map((p) => (
                                        <button
                                            key={p.hhmm}
                                            type="button"
                                            onClick={() => setTime(p.hhmm)}
                                            className={`cursor-pointer rounded-full px-3 py-1.5 text-[12px] font-medium transition ${
                                                time === p.hhmm
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {p.label}
                                        </button>
                                    ))}
                                </div>
                            </>
                        ) : (
                            <div className="space-y-2.5 rounded-2xl bg-[var(--bg-subtle)]/65 p-3.5">
                                <div className="flex items-center justify-between gap-2 text-[13px]">
                                    <span className="font-medium text-[var(--text-primary)]">
                                        {formatSolarLabel(triggerMode, solarOffset)}
                                    </span>
                                    <span className="font-mono font-semibold text-[var(--accent)]">
                                        ~
                                        {formatSolarClock(
                                            computeSolarTime(
                                                today,
                                                weatherLocation.latitude,
                                                weatherLocation.longitude,
                                                triggerMode,
                                                solarOffset,
                                            ),
                                        )}{" "}
                                        today
                                    </span>
                                </div>
                                <div className="flex flex-wrap gap-1.5">
                                    {SOLAR_OFFSETS.map((mins) => (
                                        <button
                                            key={mins}
                                            type="button"
                                            onClick={() => setSolarOffset(mins)}
                                            className={`cursor-pointer rounded-full px-3 py-1.5 text-[12px] font-medium transition ${
                                                solarOffset === mins
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-surface)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {mins === 0
                                                ? "Exact"
                                                : mins > 0
                                                  ? `+${mins}m`
                                                  : `−${Math.abs(mins)}m`}
                                        </button>
                                    ))}
                                </div>
                            </div>
                        )}
                    </div>

                    {/* Repeat Days */}
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                            <span className="font-medium text-[var(--text-secondary)]">Repeat</span>
                            <div className="flex gap-2.5 text-[12px] text-[var(--text-muted)]">
                                <button
                                    type="button"
                                    onClick={() => setSelectedDays([...ALL_DAYS])}
                                    className="cursor-pointer hover:text-[var(--accent)]"
                                >
                                    Every day
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setSelectedDays(["mon", "tue", "wed", "thu", "fri"])}
                                    className="cursor-pointer hover:text-[var(--accent)]"
                                >
                                    Weekdays
                                </button>
                            </div>
                        </div>
                        <div className="grid grid-cols-7 gap-1.5">
                            {DAYS.map((d) => {
                                const active = selectedDays.includes(d.key);
                                return (
                                    <button
                                        key={d.key}
                                        type="button"
                                        title={d.label}
                                        onClick={() => toggleDay(d.key)}
                                        className={`flex h-10 cursor-pointer items-center justify-center rounded-full text-[13px] font-semibold transition active:scale-95 ${
                                            active
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {d.short}
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Action */}
                    {domain === "lights" ? (
                        <div className="space-y-3">
                            <label className="block text-xs font-medium text-[var(--text-secondary)]">
                                Action
                            </label>
                            <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1">
                                {(
                                    [
                                        { id: "on", label: "Turn On" },
                                        { id: "off", label: "Turn Off" },
                                        {
                                            id: "scene",
                                            label: "Scene",
                                            disabled: targetScenes.length === 0,
                                        },
                                    ] as Array<{
                                        id: "on" | "off" | "scene";
                                        label: string;
                                        disabled?: boolean;
                                    }>
                                ).map((act) => (
                                    <button
                                        key={act.id}
                                        type="button"
                                        disabled={act.disabled}
                                        onClick={() => setLightAction(act.id)}
                                        className={`min-h-[38px] cursor-pointer rounded-xl text-[13px] font-semibold transition disabled:cursor-not-allowed disabled:opacity-35 ${
                                            lightAction === act.id
                                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                                : "text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {act.label}
                                    </button>
                                ))}
                            </div>

                            {lightAction === "on" && (
                                <div className="space-y-1.5">
                                    <div className="flex justify-between text-xs text-[var(--text-muted)]">
                                        <span>Brightness</span>
                                        <span className="font-mono font-semibold text-[var(--text-primary)]">
                                            {brightness}%
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        min={10}
                                        max={100}
                                        step={5}
                                        value={brightness}
                                        onChange={(e) => setBrightness(Number(e.target.value))}
                                        className="w-full accent-[var(--accent)]"
                                    />
                                </div>
                            )}

                            {lightAction === "scene" && targetScenes.length > 0 && (
                                <select
                                    value={effectiveSceneId}
                                    onChange={(e) => setSceneId(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px] text-[var(--text-primary)]"
                                >
                                    {targetScenes.map((sc) => (
                                        <option key={sc.id} value={sc.id}>
                                            {sc.name}
                                        </option>
                                    ))}
                                </select>
                            )}
                        </div>
                    ) : domain === "plugs" ? (
                        <div className="space-y-2">
                            <label className="block text-xs font-medium text-[var(--text-secondary)]">
                                Action
                            </label>
                            <div className="grid grid-cols-2 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1">
                                {(
                                    [
                                        { id: "on", label: "Turn On" },
                                        { id: "off", label: "Turn Off" },
                                    ] as const
                                ).map((act) => (
                                    <button
                                        key={act.id}
                                        type="button"
                                        onClick={() => setPlugAction(act.id)}
                                        className={`min-h-[38px] cursor-pointer rounded-xl text-[13px] font-semibold transition ${
                                            plugAction === act.id
                                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                                : "text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {act.label}
                                    </button>
                                ))}
                            </div>
                        </div>
                    ) : domain === "doorbells" ? (
                        <div className="space-y-2.5">
                            <label className="block text-xs font-medium text-[var(--text-secondary)]">
                                Screen Message
                            </label>
                            <div className="grid grid-cols-2 gap-1.5">
                                {(
                                    [
                                        { id: "DO_NOT_DISTURB", label: "Do Not Disturb" },
                                        { id: "LEAVE_PACKAGE_AT_DOOR", label: "Leave Package" },
                                        { id: "RESET", label: "Reset to Welcome" },
                                        { id: "CUSTOM_MESSAGE", label: "Custom Text" },
                                    ] as const
                                ).map((opt) => (
                                    <button
                                        key={opt.id}
                                        type="button"
                                        onClick={() => setDoorbellPreset(opt.id)}
                                        className={`min-h-[38px] cursor-pointer rounded-xl px-2.5 text-[12.5px] font-semibold transition ${
                                            doorbellPreset === opt.id
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {opt.label}
                                    </button>
                                ))}
                            </div>
                            {doorbellPreset === "CUSTOM_MESSAGE" && (
                                <input
                                    type="text"
                                    maxLength={30}
                                    value={doorbellCustomText}
                                    onChange={(e) => setDoorbellCustomText(e.target.value)}
                                    placeholder="Up to 30 characters…"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px] text-[var(--text-primary)]"
                                />
                            )}
                        </div>
                    ) : (
                        <div className="space-y-3">
                            <div className="grid grid-cols-3 gap-1 rounded-2xl bg-[var(--bg-subtle)] p-1">
                                <button
                                    type="button"
                                    onClick={() => setClimateAction("comfort")}
                                    className={`min-h-[38px] cursor-pointer rounded-xl text-[12.5px] font-semibold transition ${
                                        climateAction === "comfort"
                                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                            : "text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Comfort
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setClimateAction("temp")}
                                    className={`min-h-[38px] cursor-pointer rounded-xl text-[12.5px] font-semibold transition ${
                                        climateAction === "temp"
                                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                            : "text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Temp
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setClimateAction("mode")}
                                    className={`min-h-[38px] cursor-pointer rounded-xl text-[12.5px] font-semibold transition ${
                                        climateAction === "mode"
                                            ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                            : "text-[var(--text-secondary)]"
                                    }`}
                                >
                                    Mode
                                </button>
                            </div>
                            {climateAction === "comfort" ? (
                                <div className="space-y-2.5">
                                    <div className="grid grid-cols-2 gap-1.5 sm:grid-cols-3">
                                        {comfortSettings.map((setting) => {
                                            const Icon = getComfortIcon(setting.icon);
                                            const active = effectiveComfort?.id === setting.id;
                                            return (
                                                <button
                                                    key={setting.id}
                                                    type="button"
                                                    onClick={() => setSelectedComfortId(setting.id)}
                                                    className={`flex min-h-[40px] cursor-pointer items-center justify-center gap-1.5 rounded-xl border px-2.5 text-[12.5px] font-semibold transition ${
                                                        active
                                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                    }`}
                                                >
                                                    <Icon className="h-3.5 w-3.5 shrink-0" />
                                                    <span className="truncate">{setting.name}</span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    {!singleTarget && targets.length > 1 && (
                                        <div className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-subtle)]/55 px-3 py-2 text-xs">
                                            <span className="font-medium text-[var(--text-secondary)]">
                                                Apply to
                                            </span>
                                            <div className="inline-flex rounded-lg bg-[var(--bg-canvas)] p-0.5">
                                                <button
                                                    type="button"
                                                    onClick={() => setComfortScope("all")}
                                                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                                                        comfortScope === "all"
                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                            : "text-[var(--text-muted)]"
                                                    }`}
                                                >
                                                    All ({targets.length})
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => setComfortScope("single")}
                                                    className={`cursor-pointer rounded-md px-2.5 py-1 text-[11.5px] font-semibold transition ${
                                                        comfortScope === "single"
                                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                            : "text-[var(--text-muted)]"
                                                    }`}
                                                >
                                                    One zone
                                                </button>
                                            </div>
                                        </div>
                                    )}
                                    {effectiveComfort && (
                                        <div className="rounded-xl border border-[var(--border-subtle)]/70 bg-[var(--bg-subtle)]/35 px-3 py-2 text-[11.5px] text-[var(--text-muted)]">
                                            {(singleTarget || comfortScope === "single"
                                                ? selectedTarget
                                                    ? [selectedTarget]
                                                    : []
                                                : targets
                                            ).map((t) => {
                                                const r = resolveThermostatComfortTarget(
                                                    effectiveComfort,
                                                    t.id,
                                                );
                                                return (
                                                    <div
                                                        key={t.id}
                                                        className="flex items-center justify-between gap-2 py-0.5"
                                                    >
                                                        <span className="truncate font-medium text-[var(--text-secondary)]">
                                                            {t.name}
                                                        </span>
                                                        <span className="font-mono text-[var(--text-primary)]">
                                                            Heat {r.heatF}° · Cool {r.coolF}°
                                                            {r.mode !== "keep" ? ` · ${r.mode}` : ""}
                                                        </span>
                                                    </div>
                                                );
                                            })}
                                        </div>
                                    )}
                                </div>
                            ) : climateAction === "temp" ? (
                                <div className="flex items-center justify-between rounded-2xl bg-[var(--bg-subtle)]/70 px-4 py-3">
                                    <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                        Target
                                    </span>
                                    <div className="flex items-center gap-2.5">
                                        <button
                                            type="button"
                                            onClick={() => setTargetTempF((v) => Math.max(55, v - 1))}
                                            className="h-9 w-9 cursor-pointer rounded-full bg-[var(--bg-surface)] text-base font-bold shadow-sm"
                                        >
                                            −
                                        </button>
                                        <span className="min-w-[50px] text-center font-mono text-[16px] font-bold text-[var(--accent)]">
                                            {targetTempF}°F
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() => setTargetTempF((v) => Math.min(82, v + 1))}
                                            className="h-9 w-9 cursor-pointer rounded-full bg-[var(--bg-surface)] text-base font-bold shadow-sm"
                                        >
                                            +
                                        </button>
                                    </div>
                                </div>
                            ) : (
                                <select
                                    value={climateMode}
                                    onChange={(e) => setClimateMode(e.target.value)}
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px] capitalize text-[var(--text-primary)]"
                                >
                                    <option value="heat">Heat</option>
                                    <option value="cool">Cool</option>
                                    <option value="auto">Auto</option>
                                    <option value="off">Off</option>
                                </select>
                            )}
                        </div>
                    )}

                    <div>
                        <label className="mb-1 block text-xs text-[var(--text-muted)]">
                            Label (optional)
                        </label>
                        <input
                            value={customName}
                            onChange={(e) => setCustomName(e.target.value)}
                            placeholder={
                                domain === "lights"
                                    ? "e.g. Porch at Sunset"
                                    : domain === "plugs"
                                      ? "e.g. Morning Coffee"
                                      : domain === "doorbells"
                                        ? "e.g. Night Do Not Disturb"
                                        : "e.g. Sleep 66°"
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2.5 text-[14px] text-[var(--text-primary)]"
                        />
                    </div>

                    {error && (
                        <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {error}
                        </div>
                    )}
                </form>
            </ModalDialog>
        </>
    );
}
