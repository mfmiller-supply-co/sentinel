import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    ArrowDown,
    ArrowUp,
    Bell,
    Camera,
    Check,
    ChevronRight,
    Lightbulb,
    Minus,
    Moon,
    PlugZap,
    Plus,
    Radio,
    Search,
    SlidersHorizontal,
    Sparkles,
    SunDim,
    Thermometer,
    Volume2,
    WashingMachine,
    X,
} from "lucide-react";
import { api, sentinelQueries, type Resource, type WidgetInstance } from "../api/client";
import {
    applyOptimisticLightCommand,
    isLightGroupReachable,
    isLightReachable,
} from "../components/LightControls";
import { Badge, Button, IosSwitch, ModalDialog } from "../components/ui";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { toast } from "../store/toastStore";

type DeviceCategoryFilter = "all" | "lights" | "sound" | "climate" | "outlets" | "security";

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function isSoundMachine(r: Resource): boolean {
    const st = asState(r);
    return (
        asStr(st.appliance_type) === "sound_machine" || (r.manufacturer ?? "").toLowerCase().includes("hatch")
    );
}

function isLightKind(kind: string): boolean {
    return kind === "light" || kind === "light_group" || kind === "floodlight";
}

function isSwitchableResource(r: Resource): boolean {
    if (isLightKind(r.kind) || r.kind === "outlet" || r.kind === "switch" || isSoundMachine(r)) {
        return true;
    }
    return r.capabilities.some((c) => c.kind === "switchable");
}

function isDimmableResource(r: Resource): boolean {
    if (r.kind === "light" || r.kind === "light_group" || r.kind === "floodlight") {
        return true;
    }
    return r.capabilities.some((c) => c.kind === "dimmable");
}

function deviceCategory(r: Resource): DeviceCategoryFilter {
    if (isLightKind(r.kind)) return "lights";
    if (r.kind === "appliance") return "sound";
    if (r.kind === "thermostat" || r.kind === "sensor") return "climate";
    if (r.kind === "outlet" || r.kind === "switch") return "outlets";
    return "security";
}

function deviceKindBadge(r: Resource): string {
    if (isSoundMachine(r)) return "Sound Machine";
    switch (r.kind) {
        case "light_group":
            return "Room";
        case "light":
            return "Light";
        case "floodlight":
            return "Floodlight";
        case "thermostat":
            return "Thermostat";
        case "sensor":
            return "Sensor";
        case "outlet":
            return "Smart Plug";
        case "switch":
            return "Switch";
        case "camera":
            return "Camera";
        case "doorbell":
            return "Doorbell";
        case "chime":
            return "Chime";
        case "appliance":
            return "Appliance";
        default:
            return r.kind.replaceAll("_", " ");
    }
}

function deviceIcon(r: Resource) {
    if (isSoundMachine(r)) return Moon;
    switch (r.kind) {
        case "light":
        case "light_group":
        case "floodlight":
            return Lightbulb;
        case "thermostat":
        case "sensor":
            return Thermometer;
        case "outlet":
        case "switch":
            return PlugZap;
        case "camera":
            return Camera;
        case "doorbell":
        case "chime":
            return Bell;
        case "appliance":
            return WashingMachine;
        default:
            return Radio;
    }
}

function cieXyToRgb(x: number, y: number): [number, number, number] {
    const ySafe = Math.max(0.001, y);
    const bigY = 1.0;
    const bigX = (bigY / ySafe) * x;
    const bigZ = (bigY / ySafe) * Math.max(0, 1 - x - ySafe);
    const rLin = bigX * 1.656492 - bigY * 0.354851 - bigZ * 0.255038;
    const gLin = -bigX * 0.707196 + bigY * 1.655397 + bigZ * 0.036152;
    const bLin = bigX * 0.051713 - bigY * 0.121364 + bigZ * 1.01153;
    const maxC = Math.max(1, rLin, gLin, bLin);
    const gamma = (c: number) => {
        const v = Math.max(0, Math.min(1, c / maxC));
        const g = v <= 0.0031308 ? 12.92 * v : 1.055 * Math.pow(v, 1 / 2.4) - 0.055;
        return Math.round(Math.max(0, Math.min(1, g)) * 255);
    };
    return [gamma(rLin), gamma(gLin), gamma(bLin)];
}

function kelvinToRgb(k: number): [number, number, number] {
    if (k <= 2300) return [255, 148, 66];
    if (k <= 2900) return [255, 186, 108];
    if (k <= 3800) return [255, 218, 168];
    if (k <= 4800) return [255, 240, 218];
    return [210, 234, 255];
}

function resolveTileRgb(r: Resource, allLights: Resource[]): [number, number, number] {
    const fromSingle = (item: Resource): [number, number, number] | null => {
        const st = asState(item);
        const rgb = st.rgb;
        if (
            Array.isArray(rgb) &&
            rgb.length >= 3 &&
            typeof rgb[0] === "number" &&
            typeof rgb[1] === "number" &&
            typeof rgb[2] === "number"
        ) {
            return [
                Math.max(0, Math.min(255, Math.round(rgb[0]))),
                Math.max(0, Math.min(255, Math.round(rgb[1]))),
                Math.max(0, Math.min(255, Math.round(rgb[2]))),
            ];
        }
        const mode = asStr(st.color_mode);
        const k = asNum(st.color_temp_k);
        if (mode === "ct" && k !== null) return kelvinToRgb(k);
        const xy = st.xy as { x?: unknown; y?: unknown } | undefined;
        if (xy && typeof xy.x === "number" && typeof xy.y === "number") {
            return cieXyToRgb(xy.x, xy.y);
        }
        if (k !== null) return kelvinToRgb(k);
        return null;
    };

    const direct = fromSingle(r);
    if (direct) return direct;

    if (r.kind === "light_group") {
        const meta = (r.metadata ?? {}) as Record<string, unknown>;
        const extIds = Array.isArray(meta.member_light_external_ids)
            ? (meta.member_light_external_ids as string[])
            : [];
        if (extIds.length > 0) {
            const members = allLights.filter((l) => extIds.includes(l.external_id));
            const lit =
                members.find((m) => asBool(asState(m).on) === true && fromSingle(m) !== null) ??
                members.find((m) => fromSingle(m) !== null);
            if (lit) {
                const c = fromSingle(lit);
                if (c) return c;
            }
        }
    }
    return [250, 189, 47];
}

function InlineDimmerBar({
    value,
    isOn,
    label,
    rgb,
    onCommit,
}: {
    value: number;
    isOn: boolean;
    label: string;
    rgb: [number, number, number];
    onCommit: (next: number) => void;
}) {
    const ref = useRef<HTMLDivElement | null>(null);
    const rectRef = useRef<{ left: number; width: number } | null>(null);
    const [dragPct, setDragPct] = useState<number | null>(null);

    const effective = isOn ? (value > 0 ? Math.min(100, Math.round(value)) : 100) : 0;
    const [optShown, setOptShown] = useOptimisticValue<number>(effective, 2200);
    const shown = dragPct ?? optShown;
    const [r, g, b] = rgb;
    const fillBg = `linear-gradient(90deg, rgba(${r},${g},${b},0.28) 0%, rgba(${r},${g},${b},0.72) 100%)`;

    const calc = (clientX: number) => {
        const rect = rectRef.current;
        if (!rect || rect.width <= 0) return shown;
        return Math.max(0, Math.min(100, Math.round(((clientX - rect.left) / rect.width) * 100)));
    };

    const onDown = (e: ReactPointerEvent<HTMLDivElement>) => {
        e.stopPropagation();
        const el = ref.current;
        if (el) {
            const rect = el.getBoundingClientRect();
            rectRef.current = { left: rect.left, width: rect.width };
        }
        e.currentTarget.setPointerCapture(e.pointerId);
        setDragPct(calc(e.clientX));
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (dragPct === null) return;
        const pct = calc(e.clientX);
        if (pct !== dragPct) setDragPct(pct);
    };

    const onUp = () => {
        if (dragPct === null) return;
        const v = dragPct;
        setDragPct(null);
        rectRef.current = null;
        setOptShown(v);
        onCommit(v);
    };

    return (
        <div
            ref={ref}
            onPointerDown={onDown}
            onPointerMove={onMove}
            onPointerUp={onUp}
            onPointerCancel={onUp}
            role="slider"
            aria-label={`${label} brightness`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={shown}
            style={{ touchAction: "none" }}
            className="relative h-8 w-full cursor-pointer select-none overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90"
        >
            <div
                className={`h-full w-full origin-left will-change-transform ${
                    dragPct !== null ? "" : "transition-transform duration-150 ease-out"
                }`}
                style={{
                    transform: `scaleX(${shown / 100})`,
                    background: shown > 0 ? fillBg : "transparent",
                }}
            />
            <div className="pointer-events-none absolute inset-0 flex items-center justify-between px-2.5 text-[11px] font-semibold">
                <span className="inline-flex items-center gap-1 text-[var(--text-secondary)]">
                    <SunDim
                        className="h-3.5 w-3.5"
                        style={{ color: shown > 0 ? `rgb(${r},${g},${b})` : "var(--text-muted)" }}
                    />
                    Brightness
                </span>
                <span className="font-mono tabular-nums text-[var(--text-primary)]">
                    {shown > 0 ? `${shown}%` : "Off"}
                </span>
            </div>
        </div>
    );
}

export function readQuickControlIds(config: Record<string, unknown>): string[] {
    if (!Array.isArray(config.device_ids)) return [];
    return config.device_ids.filter((v): v is string => typeof v === "string" && v.length > 0);
}

export function QuickControlsWidget({
    widget,
    onUpdateConfig,
}: {
    widget: WidgetInstance;
    onUpdateConfig?: (nextConfig: Record<string, unknown>) => void;
}) {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const [pickerOpen, setPickerOpen] = useState(false);
    const [searchQuery, setSearchQuery] = useState("");
    const [catFilter, setCatFilter] = useState<DeviceCategoryFilter>("all");
    const [optTemps, setOptTemps] = useState<Record<string, { val: number; base: number }>>({});

    const pinnedIds = useMemo(() => readQuickControlIds(widget.config), [widget.config]);
    const showSliders = widget.config.show_sliders !== false && widget.presentation !== "compact";

    const byId = useMemo(() => new Map(resources.map((r) => [r.id, r])), [resources]);
    const allLights = useMemo(() => resources.filter((r) => r.kind === "light"), [resources]);

    const selectableDevices = useMemo(() => {
        return resources
            .filter(
                (r) =>
                    r.kind !== "household_service" &&
                    r.kind !== "network_device" &&
                    r.kind !== "software_resource" &&
                    r.kind !== "automation",
            )
            .sort((a, b) => {
                const rank = (item: Resource) => {
                    if (isSoundMachine(item)) return 0;
                    if (item.kind === "light_group") return 1;
                    if (item.kind === "light" || item.kind === "floodlight") return 2;
                    if (item.kind === "outlet" || item.kind === "switch") return 3;
                    if (item.kind === "thermostat") return 4;
                    if (item.kind === "appliance") return 5;
                    if (item.kind === "doorbell" || item.kind === "camera") return 6;
                    return 7;
                };
                const d = rank(a) - rank(b);
                return d !== 0 ? d : a.name.localeCompare(b.name);
            });
    }, [resources]);

    const pinnedDevices = useMemo(
        () => pinnedIds.map((id) => byId.get(id)).filter((r): r is Resource => Boolean(r)),
        [byId, pinnedIds],
    );

    const suggestedDevices = useMemo(() => {
        const picked: Resource[] = [];
        for (const r of selectableDevices) {
            if (isSwitchableResource(r) || r.kind === "thermostat") {
                picked.push(r);
            }
            if (picked.length >= 6) break;
        }
        return picked;
    }, [selectableDevices]);

    const filteredPickerDevices = useMemo(() => {
        const q = searchQuery.trim().toLowerCase();
        return selectableDevices.filter((r) => {
            if (catFilter !== "all" && deviceCategory(r) !== catFilter) return false;
            if (!q) return true;
            return (
                r.name.toLowerCase().includes(q) ||
                (r.manufacturer ?? "").toLowerCase().includes(q) ||
                (r.model ?? "").toLowerCase().includes(q) ||
                deviceKindBadge(r).toLowerCase().includes(q)
            );
        });
    }, [catFilter, searchQuery, selectableDevices]);

    const saveDeviceIds = (nextIds: string[]) => {
        if (!onUpdateConfig) return;
        const deduped = Array.from(new Set(nextIds));
        onUpdateConfig({ ...widget.config, device_ids: deduped });
    };

    const togglePinned = (id: string) => {
        if (pinnedIds.includes(id)) {
            saveDeviceIds(pinnedIds.filter((x) => x !== id));
        } else {
            saveDeviceIds([...pinnedIds, id]);
        }
    };

    const movePinned = (index: number, delta: -1 | 1) => {
        const target = index + delta;
        if (target < 0 || target >= pinnedIds.length) return;
        const next = [...pinnedIds];
        const a = next[index];
        const b = next[target];
        if (!a || !b) return;
        next[index] = b;
        next[target] = a;
        saveDeviceIds(next);
    };

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            if (!req.resource_id) return undefined;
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
            toast.err(err instanceof Error ? err.message : "Device command failed");
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const sendSwitch = (r: Resource, nextOn: boolean) => {
        const isGroup = r.kind === "light_group";
        cmdMut.mutate({
            command_name: isGroup ? "light.set_state" : "switch.set_state",
            resource_id: r.id,
            input: { on: nextOn },
        });
    };

    const sendBrightness = (r: Resource, pct: number) => {
        const isGroup = r.kind === "light_group";
        if (pct <= 0) {
            sendSwitch(r, false);
            return;
        }
        cmdMut.mutate({
            command_name: isGroup ? "light.set_state" : "light.set_brightness",
            resource_id: r.id,
            input: isGroup ? { on: true, brightness: pct } : { brightness: pct },
        });
    };

    const stepThermostat = (t: Resource, currentTarget: number, serverTarget: number, delta: number) => {
        const next = Math.max(50, Math.min(88, currentTarget + delta));
        setOptTemps((prev) => ({ ...prev, [t.id]: { val: next, base: serverTarget } }));
        cmdMut.mutate({
            command_name: "climate.set_target_temperature",
            resource_id: t.id,
            input: { target_temp_f: next },
        });
    };

    const renderTile = (r: Resource) => {
        const st = asState(r);
        const Icon = deviceIcon(r);
        const switchable = isSwitchableResource(r);
        const dimmable = isDimmableResource(r);
        const soundMachine = isSoundMachine(r);
        const isLight = isLightKind(r.kind);
        const isThermo = r.kind === "thermostat";

        const reachable =
            r.kind === "light_group"
                ? isLightGroupReachable(r, allLights)
                : isLight
                  ? isLightReachable(r)
                  : r.health !== "unreachable";

        const isOn = Boolean(
            asBool(st.on) ?? (soundMachine ? asBool(st.is_playing) || asBool(st.is_light_on) : false),
        );
        const brightness = asNum(st.brightness) ?? (isOn ? 100 : 0);
        const rgb = resolveTileRgb(r, allLights);
        const [cr, cg, cb] = rgb;

        // Build clean live status subtitle per device type
        let statusLine = deviceKindBadge(r);
        if (isLight) {
            if (!reachable) {
                statusLine = "No power";
            } else if (isOn) {
                statusLine = dimmable && brightness > 0 ? `On · ${Math.round(brightness)}%` : "On";
            } else {
                statusLine = "Off";
            }
        } else if (soundMachine) {
            const routine = asStr(st.active_routine_name);
            const sound = asStr(st.sound_name);
            const vol = asNum(st.volume);
            if (!isOn) {
                statusLine = "Standby";
            } else if (routine) {
                statusLine = routine;
            } else if (sound && sound !== "Off") {
                statusLine = vol !== null && vol > 0 ? `${sound} · ${Math.round(vol)}%` : sound;
            } else if (asBool(st.is_light_on)) {
                statusLine = `Nightlight · ${Math.round(brightness)}%`;
            } else {
                statusLine = "On";
            }
        } else if (isThermo) {
            const curF = asNum(st.current_temp_f);
            const mode = asStr(st.mode) ?? "auto";
            const hvac = asStr(st.hvac_state) ?? "idle";
            const labelMode = hvac === "heating" ? "Heating" : hvac === "cooling" ? "Cooling" : mode;
            statusLine = curF !== null ? `${curF.toFixed(1)}°F · ${labelMode}` : labelMode;
        } else if (r.kind === "outlet" || r.kind === "switch") {
            const watts = asNum(st.power_watts);
            statusLine = watts !== null ? `${watts.toFixed(1)} W` : isOn ? "On" : "Off";
        } else if (r.kind === "sensor") {
            const tempF = asNum(st.current_temp_f);
            const occ = asBool(st.occupancy);
            statusLine =
                tempF !== null
                    ? `${tempF.toFixed(1)}°F${occ ? " · Occupied" : ""}`
                    : r.health === "healthy"
                      ? "Online"
                      : r.health;
        } else if (r.kind === "appliance") {
            statusLine = asStr(st.program_name) ?? asStr(st.operation_state) ?? "Ready";
        } else {
            statusLine = r.health === "healthy" ? "Online" : r.health;
        }

        const activeGlow = (isLight || soundMachine) && isOn && reachable;
        const tileStyle = activeGlow
            ? {
                  borderColor: `rgba(${cr},${cg},${cb},0.48)`,
                  background: `linear-gradient(145deg, rgba(${cr},${cg},${cb},0.16) 0%, var(--bg-subtle) 100%)`,
              }
            : undefined;

        if (isThermo) {
            const curF = asNum(st.current_temp_f);
            const serverTarget = Math.round(asNum(st.target_temp_f) ?? curF ?? 70);
            const opt = optTemps[r.id];
            const targetF = opt && opt.base === serverTarget ? opt.val : serverTarget;

            return (
                <div
                    key={r.id}
                    className="flex flex-col justify-between gap-2 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 p-3 transition hover:border-[var(--border-strong)]"
                >
                    <div className="flex items-center justify-between gap-2">
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: r.id }}
                            className="flex min-w-0 flex-1 items-center gap-2.5"
                        >
                            <span className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                <Icon className="h-4 w-4" />
                            </span>
                            <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                    {r.name}
                                </div>
                                <div className="truncate text-[11px] capitalize text-[var(--text-muted)]">
                                    {statusLine}
                                </div>
                            </div>
                        </Link>
                        <div className="inline-flex shrink-0 items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-0.5">
                            <button
                                type="button"
                                aria-label={`Lower ${r.name} temperature`}
                                onClick={() => stepThermostat(r, targetF, serverTarget, -1)}
                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <Minus className="h-3.5 w-3.5" />
                            </button>
                            <span className="min-w-[30px] text-center font-mono text-[12px] font-bold tabular-nums text-[var(--text-primary)]">
                                {targetF}°
                            </span>
                            <button
                                type="button"
                                aria-label={`Raise ${r.name} temperature`}
                                onClick={() => stepThermostat(r, targetF, serverTarget, 1)}
                                className="flex h-7 w-7 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95"
                            >
                                <Plus className="h-3.5 w-3.5" />
                            </button>
                        </div>
                    </div>
                </div>
            );
        }

        return (
            <div
                key={r.id}
                style={tileStyle}
                className={`flex flex-col justify-between gap-2.5 rounded-2xl border p-3 transition ${
                    !reachable
                        ? "border-[var(--border-subtle)]/60 bg-[var(--bg-subtle)]/25 opacity-75"
                        : isOn && switchable
                          ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/20"
                          : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45 hover:border-[var(--border-strong)]"
                }`}
            >
                <div className="flex items-center justify-between gap-2">
                    <button
                        type="button"
                        disabled={!switchable || !reachable}
                        onClick={() => switchable && sendSwitch(r, !isOn)}
                        className={`flex min-w-0 flex-1 items-center gap-2.5 text-left ${
                            switchable && reachable ? "cursor-pointer" : "cursor-default"
                        }`}
                    >
                        <span
                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border transition"
                            style={
                                activeGlow
                                    ? {
                                          borderColor: `rgba(${cr},${cg},${cb},0.55)`,
                                          backgroundColor: `rgba(${cr},${cg},${cb},0.22)`,
                                          color: `rgb(${cr},${cg},${cb})`,
                                      }
                                    : undefined
                            }
                        >
                            {soundMachine && isOn ? (
                                <Volume2 className="h-4 w-4" />
                            ) : (
                                <Icon
                                    className={`h-4 w-4 ${
                                        activeGlow
                                            ? ""
                                            : isOn && switchable
                                              ? "text-[var(--accent)]"
                                              : "text-[var(--text-muted)]"
                                    }`}
                                />
                            )}
                        </span>
                        <div className="min-w-0 flex-1">
                            <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                {r.name}
                            </div>
                            <div className="truncate text-[11px] text-[var(--text-muted)]">{statusLine}</div>
                        </div>
                    </button>

                    <div className="flex shrink-0 items-center gap-1.5">
                        {switchable ? (
                            <IosSwitch
                                size="sm"
                                checked={isOn}
                                disabled={!reachable}
                                ariaLabel={`Toggle ${r.name}`}
                                onChange={(next) => sendSwitch(r, next)}
                            />
                        ) : (
                            <Badge tone={r.health === "healthy" ? "ok" : "warn"}>
                                {r.health === "healthy" ? "Live" : r.health}
                            </Badge>
                        )}
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: r.id }}
                            title={`Open ${r.name}`}
                            aria-label={`Open ${r.name} details`}
                            className="flex h-7 w-7 items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            <ChevronRight className="h-3.5 w-3.5" />
                        </Link>
                    </div>
                </div>

                {showSliders && dimmable && reachable && !soundMachine && (
                    <InlineDimmerBar
                        value={brightness}
                        isOn={isOn}
                        label={r.name}
                        rgb={rgb}
                        onCommit={(pct) => sendBrightness(r, pct)}
                    />
                )}
            </div>
        );
    };

    return (
        <div className="flex flex-1 flex-col justify-between gap-3">
            {pinnedDevices.length === 0 ? (
                <div className="flex flex-1 flex-col items-center justify-center rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 px-4 py-6 text-center">
                    <div className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Sparkles className="h-5 w-5" />
                    </div>
                    <div className="mt-2.5 text-[13.5px] font-semibold text-[var(--text-primary)]">
                        Pin Your Everyday Devices
                    </div>
                    <p className="mt-1 max-w-xs text-xs leading-relaxed text-[var(--text-muted)]">
                        Add lights, rooms, Hatch sound machine, thermostats, or plugs for instant 1-tap
                        control right here.
                    </p>
                    {onUpdateConfig && (
                        <>
                            <Button
                                size="sm"
                                variant="primary"
                                className="mt-3"
                                onClick={() => setPickerOpen(true)}
                            >
                                <Plus className="h-3.5 w-3.5" /> Choose Devices
                            </Button>

                            {suggestedDevices.length > 0 && (
                                <div className="mt-4 w-full max-w-md border-t border-[var(--border-subtle)]/70 pt-3">
                                    <div className="mb-2 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                        Quick Add
                                    </div>
                                    <div className="flex flex-wrap justify-center gap-1.5">
                                        {suggestedDevices.map((d) => {
                                            const Icon = deviceIcon(d);
                                            return (
                                                <button
                                                    key={d.id}
                                                    type="button"
                                                    onClick={() => togglePinned(d.id)}
                                                    className="inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/30 hover:text-[var(--accent)] active:scale-95"
                                                >
                                                    <Icon className="h-3 w-3 text-[var(--accent)]" />
                                                    <span>{d.name}</span>
                                                    <Plus className="h-3 w-3 opacity-60" />
                                                </button>
                                            );
                                        })}
                                    </div>
                                </div>
                            )}
                        </>
                    )}
                </div>
            ) : (
                <>
                    <div className="grid grid-cols-1 gap-2.5 @[360px]:grid-cols-2 @[680px]:grid-cols-3">
                        {pinnedDevices.map(renderTile)}
                    </div>

                    {onUpdateConfig && (
                        <div className="flex items-center justify-between gap-2 pt-0.5 text-[11.5px]">
                            <span className="text-[var(--text-muted)]">
                                {pinnedDevices.length} {pinnedDevices.length === 1 ? "device" : "devices"}{" "}
                                pinned
                            </span>
                            <button
                                type="button"
                                onClick={() => setPickerOpen(true)}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/70 px-2.5 py-1 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)] active:scale-95"
                            >
                                <SlidersHorizontal className="h-3 w-3" />
                                Edit Devices
                            </button>
                        </div>
                    )}
                </>
            )}

            <ModalDialog
                open={pickerOpen}
                size="lg"
                onOpenChange={setPickerOpen}
                title="Customize Quick Controls"
                description="Tap any device to pin or unpin it from this Home Screen widget."
                footer={
                    <div className="flex w-full items-center justify-between gap-2">
                        <span className="text-xs text-[var(--text-muted)]">
                            {pinnedDevices.length} selected
                        </span>
                        <Button variant="primary" onClick={() => setPickerOpen(false)}>
                            Done
                        </Button>
                    </div>
                }
            >
                <div className="space-y-4">
                    {/* Pinned Order */}
                    {pinnedDevices.length > 0 && (
                        <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3">
                            <div className="flex items-center justify-between">
                                <span className="text-[11px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                    Pinned Order ({pinnedDevices.length})
                                </span>
                                <button
                                    type="button"
                                    onClick={() => saveDeviceIds([])}
                                    className="cursor-pointer text-[11px] font-medium text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                >
                                    Clear all
                                </button>
                            </div>
                            <div className="space-y-1.5">
                                {pinnedDevices.map((d, idx) => {
                                    const Icon = deviceIcon(d);
                                    return (
                                        <div
                                            key={d.id}
                                            className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5"
                                        >
                                            <div className="flex min-w-0 items-center gap-2">
                                                <Icon className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                                                <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                    {d.name}
                                                </span>
                                                <Badge tone="neutral">{deviceKindBadge(d)}</Badge>
                                            </div>
                                            <div className="flex shrink-0 items-center gap-1">
                                                <button
                                                    type="button"
                                                    disabled={idx === 0}
                                                    onClick={() => movePinned(idx, -1)}
                                                    aria-label={`Move ${d.name} up`}
                                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                                                >
                                                    <ArrowUp className="h-3.5 w-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    disabled={idx === pinnedDevices.length - 1}
                                                    onClick={() => movePinned(idx, 1)}
                                                    aria-label={`Move ${d.name} down`}
                                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] disabled:opacity-30"
                                                >
                                                    <ArrowDown className="h-3.5 w-3.5" />
                                                </button>
                                                <button
                                                    type="button"
                                                    onClick={() => togglePinned(d.id)}
                                                    aria-label={`Remove ${d.name}`}
                                                    className="flex h-6 w-6 cursor-pointer items-center justify-center rounded-md text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                                >
                                                    <X className="h-3.5 w-3.5" />
                                                </button>
                                            </div>
                                        </div>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Search & Category Filter */}
                    <div className="space-y-2.5">
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                value={searchQuery}
                                onChange={(e) => setSearchQuery(e.target.value)}
                                placeholder="Search lights, rooms, Hatch, thermostats, plugs…"
                                className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>

                        <div className="flex flex-wrap gap-1.5">
                            {(
                                [
                                    { id: "all", label: "All" },
                                    { id: "lights", label: "Lights & Rooms" },
                                    { id: "sound", label: "Sound & Appliances" },
                                    { id: "climate", label: "Climate" },
                                    { id: "outlets", label: "Plugs & Switches" },
                                    { id: "security", label: "Cameras & Doors" },
                                ] as const
                            ).map((cat) => (
                                <button
                                    key={cat.id}
                                    type="button"
                                    onClick={() => setCatFilter(cat.id)}
                                    className={`cursor-pointer rounded-full px-2.5 py-1 text-[11px] font-medium transition ${
                                        catFilter === cat.id
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    {cat.label}
                                </button>
                            ))}
                        </div>
                    </div>

                    {/* Device Checklist */}
                    <div className="grid max-h-[340px] gap-2 overflow-y-auto pr-1 sm:grid-cols-2">
                        {filteredPickerDevices.length === 0 ? (
                            <div className="col-span-full py-6 text-center text-xs text-[var(--text-muted)]">
                                No matching devices found.
                            </div>
                        ) : (
                            filteredPickerDevices.map((d) => {
                                const selected = pinnedIds.includes(d.id);
                                const Icon = deviceIcon(d);
                                return (
                                    <button
                                        key={d.id}
                                        type="button"
                                        onClick={() => togglePinned(d.id)}
                                        className={`flex cursor-pointer items-center justify-between gap-2.5 rounded-xl border px-3 py-2.5 text-left transition active:scale-[0.99] ${
                                            selected
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)]/25"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <span
                                                className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${
                                                    selected
                                                        ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                        : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                }`}
                                            >
                                                <Icon className="h-4 w-4" />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                    {d.name}
                                                </div>
                                                <div className="truncate text-[10.5px] text-[var(--text-muted)]">
                                                    {[deviceKindBadge(d), d.manufacturer]
                                                        .filter(Boolean)
                                                        .join(" · ")}
                                                </div>
                                            </div>
                                        </div>
                                        <span
                                            className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-full border ${
                                                selected
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-strong)] bg-transparent"
                                            }`}
                                        >
                                            {selected && <Check className="h-3 w-3" />}
                                        </span>
                                    </button>
                                );
                            })
                        )}
                    </div>
                </div>
            </ModalDialog>
        </div>
    );
}
