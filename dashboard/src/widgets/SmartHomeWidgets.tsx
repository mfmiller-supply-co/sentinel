import { useMemo, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { Lightbulb, Minus, Network, PlugZap, Plus, SunDim, Thermometer, Timer } from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { Badge, Button, IosSwitch, StatusDot } from "../components/ui";
import { useResourceOrder } from "../hooks/useCameraOrder";

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function formatDuration(secs: number): string {
    const h = Math.floor(secs / 3600);
    const m = Math.floor((secs % 3600) / 60);
    if (h > 0) return `${h}h ${m}m`;
    if (m > 0) return `${m}m`;
    return `${secs}s`;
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

function resolveLightRgb(resource: Resource, allLights: Resource[]): [number, number, number] {
    const fromSingle = (r: Resource): [number, number, number] | null => {
        const st = asState(r);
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

    const direct = fromSingle(resource);
    if (direct) return direct;

    // For Hue Rooms / LightGroups, resolve live color from its lit color member light
    const meta = (resource.metadata ?? {}) as Record<string, unknown>;
    const extIds = Array.isArray(meta.member_light_external_ids)
        ? (meta.member_light_external_ids as string[])
        : [];
    if (extIds.length > 0) {
        const members = allLights.filter((l) => extIds.includes(l.external_id));
        const litColor =
            members.find(
                (m) =>
                    asBool(asState(m).on) === true &&
                    asBool(asState(m).reachable) !== false &&
                    fromSingle(m) !== null,
            ) ?? members.find((m) => fromSingle(m) !== null);
        if (litColor) {
            const c = fromSingle(litColor);
            if (c) return c;
        }
    }
    return [250, 189, 47];
}

/** Fully WebSocket-reactive tactile brightness bar dynamically tinted to live RGB color. */
function CompactBrightnessBar({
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
    const fillRef = useRef<HTMLDivElement | null>(null);
    const pctTextRef = useRef<HTMLSpanElement | null>(null);
    const rectRef = useRef<{ left: number; width: number } | null>(null);
    const dragValRef = useRef<number | null>(null);
    const [pendingCommit, setPendingCommit] = useState<{ val: number; base: number } | null>(null);

    const effective = isOn ? (value > 0 ? Math.min(100, Math.round(value)) : 100) : 0;
    const shown = pendingCommit && pendingCommit.base === effective ? pendingCommit.val : effective;
    const [r, g, b] = rgb;
    const fillBg = `linear-gradient(90deg, rgba(${r},${g},${b},0.30) 0%, rgba(${r},${g},${b},0.75) 100%)`;

    const applyDirectVisual = (pct: number) => {
        if (fillRef.current) {
            fillRef.current.style.transition = "none";
            fillRef.current.style.transform = `scaleX(${pct / 100})`;
            fillRef.current.style.background = pct > 0 ? fillBg : "transparent";
        }
        if (pctTextRef.current) {
            pctTextRef.current.textContent = pct > 0 ? `${pct}%` : "Off";
        }
        if (ref.current) {
            ref.current.setAttribute("aria-valuenow", String(pct));
        }
    };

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
        const pct = calc(e.clientX);
        dragValRef.current = pct;
        applyDirectVisual(pct);
    };

    const onMove = (e: ReactPointerEvent<HTMLDivElement>) => {
        if (dragValRef.current === null) return;
        const pct = calc(e.clientX);
        if (pct !== dragValRef.current) {
            dragValRef.current = pct;
            applyDirectVisual(pct);
        }
    };

    const onUp = () => {
        if (dragValRef.current === null) return;
        const v = dragValRef.current;
        dragValRef.current = null;
        rectRef.current = null;
        if (fillRef.current) {
            fillRef.current.style.transition = "";
        }
        setPendingCommit({ val: v, base: effective });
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
            className="relative h-9 w-full cursor-pointer select-none overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/90"
        >
            <div
                ref={fillRef}
                className="h-full w-full origin-left transition-transform duration-150 ease-out will-change-transform"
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
                    Dimmer
                </span>
                <span ref={pctTextRef} className="font-mono tabular-nums text-[var(--text-primary)]">
                    {shown > 0 ? `${shown}%` : "Off"}
                </span>
            </div>
        </div>
    );
}

// ── 1. Tactile Climate & Ecobee Thermostat Widget ─────────────────────────────

export function ClimateControlWidget() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const thermostats = resources.filter((r) => (r.kind as string) === "thermostat");
    const roomSensors = resources.filter(
        (r) => (r.kind as string) === "sensor" && asNum(asState(r).current_temp_f) !== null,
    );
    const [optTargets, setOptTargets] = useState<Record<string, { val: number; base: number }>>({});

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    if (thermostats.length === 0) {
        return (
            <div className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Thermometer className="h-4.5 w-4.5" />
                    </div>
                    <div>
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            No Thermostat Paired Yet
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            Pair your Ecobee Smart Thermostat Premium locally via HomeKit code.
                        </div>
                    </div>
                </div>
                <Link to="/integrations">
                    <Button size="sm" variant="primary">
                        Pair Ecobee Thermostat →
                    </Button>
                </Link>
            </div>
        );
    }

    return (
        <div className="flex flex-1 flex-col justify-between gap-3">
            <div className="space-y-2.5">
                {thermostats.map((t) => {
                    const st = asState(t);
                    const curF = asNum(st.current_temp_f);
                    const serverTarget = Math.round(asNum(st.target_temp_f) ?? curF ?? 70);
                    const opt = optTargets[t.id];
                    const targetF = opt && opt.base === serverTarget ? opt.val : serverTarget;
                    const mode = asStr(st.mode) ?? "auto";
                    const hvacState = asStr(st.hvac_state) ?? "idle";
                    const humidity = asNum(st.humidity_pct);
                    const isHeat = hvacState === "heating" || (hvacState === "idle" && mode === "heat");
                    const isCool = hvacState === "cooling" || (hvacState === "idle" && mode === "cool");
                    const accent =
                        hvacState === "heating"
                            ? "var(--accent)"
                            : hvacState === "cooling"
                              ? "var(--status-info)"
                              : isHeat
                                ? "var(--accent)"
                                : isCool
                                  ? "var(--status-info)"
                                  : "var(--text-muted)";

                    const stepTemp = (delta: number) => {
                        const next = Math.max(50, Math.min(88, targetF + delta));
                        setOptTargets((prev) => ({
                            ...prev,
                            [t.id]: { val: next, base: serverTarget },
                        }));
                        cmdMut.mutate({
                            command_name: "climate.set_target_temperature",
                            resource_id: t.id,
                            input: { target_temp_f: next },
                        });
                    };

                    const metaParts = [
                        mode.charAt(0).toUpperCase() + mode.slice(1),
                        hvacState === "heating" ? "Heating" : hvacState === "cooling" ? "Cooling" : "Idle",
                        humidity !== null ? `${Math.round(humidity)}% RH` : null,
                    ].filter(Boolean);

                    return (
                        <div
                            key={t.id}
                            className="flex items-center justify-between gap-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3.5 py-3 transition-colors"
                            style={{
                                borderColor:
                                    hvacState === "heating"
                                        ? "rgba(254,128,25,0.42)"
                                        : hvacState === "cooling"
                                          ? "rgba(56,189,248,0.42)"
                                          : undefined,
                            }}
                        >
                            <div className="min-w-0">
                                <div className="flex items-center gap-2">
                                    <span
                                        className={`h-2 w-2 shrink-0 rounded-full ${
                                            hvacState === "heating" || hvacState === "cooling"
                                                ? "animate-pulse"
                                                : ""
                                        }`}
                                        style={{
                                            backgroundColor: accent,
                                            boxShadow:
                                                hvacState === "heating" || hvacState === "cooling"
                                                    ? `0 0 8px ${accent}`
                                                    : undefined,
                                        }}
                                    />
                                    <span className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)]">
                                        {t.name}
                                    </span>
                                </div>
                                <div className="mt-0.5 truncate text-[11.5px] text-[var(--text-muted)]">
                                    {metaParts.join(" · ")}
                                </div>
                            </div>

                            <div className="flex shrink-0 items-center gap-2.5">
                                <span className="font-mono text-[21px] font-light tracking-tight tabular-nums text-[var(--text-primary)]">
                                    {curF !== null ? `${curF.toFixed(1)}°` : "--°"}
                                </span>

                                <div className="inline-flex items-center gap-0.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-0.5">
                                    <button
                                        type="button"
                                        aria-label={`Decrease ${t.name} target temperature`}
                                        onClick={() => stepTemp(-1)}
                                        disabled={cmdMut.isPending}
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-40"
                                    >
                                        <Minus className="h-3.5 w-3.5" />
                                    </button>
                                    <span
                                        className="min-w-[32px] text-center font-mono text-[13px] font-semibold tabular-nums"
                                        style={{ color: accent }}
                                    >
                                        {targetF}°
                                    </span>
                                    <button
                                        type="button"
                                        aria-label={`Increase ${t.name} target temperature`}
                                        onClick={() => stepTemp(1)}
                                        disabled={cmdMut.isPending}
                                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-secondary)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)] active:scale-95 disabled:opacity-40"
                                    >
                                        <Plus className="h-3.5 w-3.5" />
                                    </button>
                                </div>
                            </div>
                        </div>
                    );
                })}

                {roomSensors.length > 0 && (
                    <div className="flex flex-wrap gap-1.5 pt-0.5">
                        {roomSensors.slice(0, 6).map((s) => {
                            const tf = asNum(asState(s).current_temp_f);
                            return (
                                <span
                                    key={s.id}
                                    className="inline-flex items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-2.5 py-1 text-[11px] text-[var(--text-secondary)]"
                                >
                                    <span>{s.name}</span>
                                    <span className="font-mono font-semibold tabular-nums text-[var(--text-primary)]">
                                        {tf !== null ? `${tf.toFixed(1)}°` : "—"}
                                    </span>
                                </span>
                            );
                        })}
                    </div>
                )}
            </div>

            <div className="flex justify-end pt-1 text-[12px]">
                <Link to="/climate" className="font-medium text-[var(--accent)] hover:underline">
                    Climate →
                </Link>
            </div>
        </div>
    );
}

// ── 2. Tactile Lights & Hue Scenes Widget (100% WebSocket-reactive) ──────────

export function LightsControlWidget() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const rawGroups = useMemo(
        () => resources.filter((r) => (r.kind as string) === "light_group"),
        [resources],
    );
    const { ordered: groups } = useResourceOrder("light_room_order", rawGroups);
    const singles = resources.filter(
        (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
    );
    const [view, setView] = useState<"rooms" | "lights">("rooms");
    const effectiveView = view === "rooms" && groups.length > 0 ? "rooms" : "lights";
    const items = effectiveView === "rooms" ? groups : singles;

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            if (!req.resource_id) return undefined;
            await qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            const input = (req.input ?? {}) as Record<string, unknown>;
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                old?.map((r) => {
                    if (r.id !== req.resource_id) return r;
                    const st = asState(r);
                    if (req.command_name === "switch.set_state" && typeof input.on === "boolean") {
                        return { ...r, state: { ...st, on: input.on } };
                    }
                    if (req.command_name === "light.set_brightness" && typeof input.brightness === "number") {
                        return {
                            ...r,
                            state: { ...st, brightness: input.brightness, on: input.brightness > 0 },
                        };
                    }
                    if (req.command_name === "scene.activate" && typeof input.scene_id === "string") {
                        return { ...r, state: { ...st, active_scene: input.scene_id, on: true } };
                    }
                    return r;
                }),
            );
            return { previous };
        },
        onError: (_err, _req, ctx) => {
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
        },
        onSettled: () => void qc.invalidateQueries({ queryKey: ["resources"] }),
    });

    if (groups.length === 0 && singles.length === 0) {
        return (
            <div className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                <div className="flex items-center gap-2.5">
                    <div className="flex h-9 w-9 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Lightbulb className="h-4.5 w-4.5" />
                    </div>
                    <div>
                        <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                            No Lights Connected Yet
                        </div>
                        <div className="text-xs text-[var(--text-muted)]">
                            Pair your Philips Hue Bridge with 1-tap Link button pairing.
                        </div>
                    </div>
                </div>
                <Link to="/integrations">
                    <Button size="sm" variant="primary">
                        Pair Philips Hue →
                    </Button>
                </Link>
            </div>
        );
    }

    return (
        <div className="flex flex-1 flex-col justify-between gap-3">
            <div className="space-y-2.5">
                {groups.length > 0 && singles.length > 0 && (
                    <div className="flex items-center justify-between gap-2">
                        <div className="inline-flex rounded-xl bg-[var(--bg-subtle)] p-0.5 text-[11.5px]">
                            <button
                                type="button"
                                onClick={() => setView("rooms")}
                                className={`cursor-pointer rounded-lg px-3 py-1 font-semibold transition ${
                                    effectiveView === "rooms"
                                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                Rooms ({groups.length})
                            </button>
                            <button
                                type="button"
                                onClick={() => setView("lights")}
                                className={`cursor-pointer rounded-lg px-3 py-1 font-semibold transition ${
                                    effectiveView === "lights"
                                        ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm"
                                        : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                Lights ({singles.length})
                            </button>
                        </div>
                    </div>
                )}

                {items.slice(0, 6).map((item) => {
                    const st = asState(item);
                    const reachable = asBool(st.reachable) !== false && item.health !== "unreachable";
                    const isOn = asBool(st.on) ?? false;
                    const effectiveOn = reachable && isOn;
                    const brightness = asNum(st.brightness) ?? (effectiveOn ? 100 : 0);
                    const activeScene = asStr(st.active_scene);
                    const scenes = Array.isArray(st.scenes)
                        ? (st.scenes as Array<{ id: string; name: string; colors?: string[] }>)
                        : [];
                    const rgb = resolveLightRgb(item, singles);
                    const [r, g, b] = rgb;
                    const glowAlpha = effectiveOn ? Math.max(0.06, (brightness / 100) * 0.16) : 0;

                    return (
                        <div
                            key={item.id}
                            className={`rounded-xl border p-3 transition-all ${
                                !reachable
                                    ? "border-dashed border-[var(--status-warn)]/40 bg-[var(--bg-subtle)]/35 opacity-80"
                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50"
                            }`}
                            style={
                                effectiveOn
                                    ? {
                                          borderColor: `rgba(${r},${g},${b},0.45)`,
                                          backgroundImage: `radial-gradient(ellipse at 14% 0%, rgba(${r},${g},${b},${glowAlpha.toFixed(2)}), transparent 72%)`,
                                      }
                                    : undefined
                            }
                        >
                            <div className="flex items-center justify-between gap-2">
                                <Link
                                    to="/resources/$resourceId"
                                    params={{ resourceId: item.id }}
                                    className="group/item flex min-w-0 flex-1 items-center gap-2"
                                >
                                    <span
                                        className="h-2.5 w-2.5 shrink-0 rounded-full transition-colors"
                                        style={
                                            !reachable
                                                ? { backgroundColor: "var(--status-warn)" }
                                                : effectiveOn
                                                  ? {
                                                        backgroundColor: `rgb(${r},${g},${b})`,
                                                        boxShadow: `0 0 10px rgba(${r},${g},${b},0.85)`,
                                                    }
                                                  : { backgroundColor: "var(--border-strong)" }
                                        }
                                    />
                                    <span className="truncate text-[13.5px] font-semibold tracking-tight text-[var(--text-primary)] transition-colors group-hover/item:text-[var(--accent)]">
                                        {item.name}
                                    </span>
                                    {!reachable && <Badge tone="warn">No Power</Badge>}
                                </Link>
                                <IosSwitch
                                    size="sm"
                                    checked={effectiveOn}
                                    disabled={!reachable}
                                    ariaLabel={`Toggle ${item.name}`}
                                    onChange={(next) =>
                                        cmdMut.mutate({
                                            command_name: "switch.set_state",
                                            resource_id: item.id,
                                            input: { on: next },
                                        })
                                    }
                                />
                            </div>

                            <div className="mt-2.5">
                                <CompactBrightnessBar
                                    value={brightness}
                                    isOn={effectiveOn}
                                    label={item.name}
                                    rgb={rgb}
                                    onCommit={(next) =>
                                        cmdMut.mutate({
                                            command_name: "light.set_brightness",
                                            resource_id: item.id,
                                            input: { brightness: next },
                                        })
                                    }
                                />
                            </div>

                            {scenes.length > 0 && (
                                <div className="mt-2.5 flex flex-wrap gap-1.5">
                                    {scenes.slice(0, 4).map((sc) => {
                                        const isActive = activeScene === sc.id;
                                        const dotColor = sc.colors?.[0] ?? "#fabd2f";
                                        return (
                                            <button
                                                key={sc.id}
                                                type="button"
                                                onClick={() =>
                                                    cmdMut.mutate({
                                                        command_name: "scene.activate",
                                                        resource_id: item.id,
                                                        input: { scene_id: sc.id },
                                                    })
                                                }
                                                className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                                    isActive
                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--text-primary)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/55 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                                }`}
                                            >
                                                <span
                                                    className="h-2 w-2 rounded-full"
                                                    style={{ backgroundColor: dotColor }}
                                                />
                                                {sc.name}
                                            </button>
                                        );
                                    })}
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>

            <div className="flex justify-end pt-1 text-[12px]">
                <Link to="/lights" className="font-medium text-[var(--accent)] hover:underline">
                    All Lights →
                </Link>
            </div>
        </div>
    );
}

// ── 3. Appliances (Bosch Home Connect & LG ThinQ) Widget ─────────────────────

export function AppliancesStatusWidget() {
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const appliances = resources.filter((r) => (r.kind as string) === "appliance");

    if (appliances.length === 0) {
        return (
            <div className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                <div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        No Smart Appliances Connected
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Connect Bosch Home Connect or LG ThinQ to track dishwasher, wash &amp; dry cycles.
                    </div>
                </div>
                <Link to="/appliances">
                    <Button size="sm">Connect Bosch / LG →</Button>
                </Link>
            </div>
        );
    }

    return (
        <div className="space-y-2.5">
            {appliances.map((a) => {
                const st = asState(a);
                const opState = asStr(st.operation_state) ?? "ready";
                const program = asStr(st.program_name);
                const progress = asNum(st.progress_pct);
                const remSecs = asNum(st.remaining_seconds);
                const doorOpen = asBool(st.door_open);
                const running =
                    opState.includes("run") || opState.includes("wash") || opState.includes("dry");

                return (
                    <div
                        key={a.id}
                        className="rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3"
                    >
                        <div className="flex items-center justify-between gap-2">
                            <div className="min-w-0">
                                <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                    {a.name}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    {[a.manufacturer, program ?? asStr(st.appliance_type)]
                                        .filter(Boolean)
                                        .join(" · ")}
                                </div>
                            </div>
                            <div className="flex items-center gap-1.5">
                                {doorOpen && <Badge tone="warn">Door Open</Badge>}
                                <Badge tone={running ? "ok" : "neutral"}>{opState}</Badge>
                            </div>
                        </div>

                        {progress !== null && (
                            <div className="mt-2.5 space-y-1">
                                <div className="flex items-center justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Cycle progress</span>
                                    <span className="font-mono font-semibold">{progress}%</span>
                                </div>
                                <div className="h-2 overflow-hidden rounded-full bg-[var(--bg-canvas)]">
                                    <div
                                        className="h-full rounded-full bg-[var(--accent)] transition-all"
                                        style={{ width: `${Math.min(100, Math.max(0, progress))}%` }}
                                    />
                                </div>
                            </div>
                        )}

                        {remSecs !== null && remSecs > 0 && (
                            <div className="mt-2 inline-flex items-center gap-1 text-[11px] font-medium text-[var(--accent)]">
                                <Timer className="h-3.5 w-3.5" />
                                {formatDuration(remSecs)} remaining
                            </div>
                        )}
                    </div>
                );
            })}
            <div className="flex justify-end pt-1 text-[12px]">
                <Link to="/appliances" className="font-medium text-[var(--accent)] hover:underline">
                    All Devices →
                </Link>
            </div>
        </div>
    );
}

// ── 4. Smart Outlets & Power Widget ──────────────────────────────────────────

export function SmartOutletsWidget() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const outlets = resources.filter(
        (r) => (r.kind as string) === "outlet" || (r.kind as string) === "switch",
    );

    const cmdMut = useMutation({
        mutationFn: api.executeCommand,
        onMutate: async (req) => {
            if (!req.resource_id) return undefined;
            await qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            const input = (req.input ?? {}) as Record<string, unknown>;
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                old?.map((r) => {
                    if (r.id !== req.resource_id) return r;
                    const st = asState(r);
                    if (req.command_name === "switch.set_state" && typeof input.on === "boolean") {
                        return { ...r, state: { ...st, on: input.on } };
                    }
                    if (req.command_name === "light.set_brightness" && typeof input.brightness === "number") {
                        return {
                            ...r,
                            state: { ...st, brightness: input.brightness, on: input.brightness > 0 },
                        };
                    }
                    if (req.command_name === "scene.activate" && typeof input.scene_id === "string") {
                        return { ...r, state: { ...st, active_scene: input.scene_id, on: true } };
                    }
                    return r;
                }),
            );
            return { previous };
        },
        onError: (_err, _req, ctx) => {
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
        },
        onSettled: () => void qc.invalidateQueries({ queryKey: ["resources"] }),
    });

    if (outlets.length === 0) {
        return (
            <div className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                <div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        No Smart Outlets Configured
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Connect Smart Life / Tuya Wi-Fi plugs or local Kasa &amp; Shelly outlets.
                    </div>
                </div>
                <Link to="/appliances">
                    <Button size="sm">Connect Smart Plugs →</Button>
                </Link>
            </div>
        );
    }

    const totalWatts = outlets.reduce((acc, o) => acc + (asNum(asState(o).power_watts) ?? 0), 0);

    return (
        <div className="space-y-2.5">
            {totalWatts > 0 && (
                <div className="flex items-center justify-between rounded-[var(--radius-sm)] bg-[var(--bg-subtle)]/70 px-3 py-2 text-xs">
                    <span className="text-[var(--text-secondary)]">Measured Outlet Load</span>
                    <span className="font-mono font-semibold text-[var(--accent)]">
                        {totalWatts.toFixed(1)} W
                    </span>
                </div>
            )}
            <div className="grid grid-cols-1 gap-2 @[340px]:grid-cols-2">
                {outlets.map((o) => {
                    const st = asState(o);
                    const isOn = asBool(st.on) ?? false;
                    const watts = asNum(st.power_watts);
                    return (
                        <div
                            key={o.id}
                            className={`flex min-h-[56px] items-center justify-between gap-2 rounded-2xl border px-3 py-2 transition ${
                                isOn
                                    ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/30"
                                    : "border-[var(--border-subtle)]/75 bg-[var(--bg-subtle)]/40"
                            }`}
                        >
                            <Link
                                to="/resources/$resourceId"
                                params={{ resourceId: o.id }}
                                className="min-w-0 flex-1"
                            >
                                <div className="flex items-center gap-1.5">
                                    <PlugZap
                                        className={`h-3.5 w-3.5 shrink-0 ${
                                            isOn ? "text-[var(--accent)]" : "text-[var(--text-muted)]"
                                        }`}
                                    />
                                    <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        {o.name}
                                    </span>
                                </div>
                                <div className="mt-0.5 font-mono text-[11px] text-[var(--text-muted)]">
                                    {watts !== null ? `${watts.toFixed(1)} W` : isOn ? "On" : "Off"}
                                </div>
                            </Link>
                            <IosSwitch
                                size="sm"
                                checked={isOn}
                                ariaLabel={`Toggle ${o.name}`}
                                onChange={(next) =>
                                    cmdMut.mutate({
                                        command_name: "switch.set_state",
                                        resource_id: o.id,
                                        input: { on: next },
                                    })
                                }
                            />
                        </div>
                    );
                })}
            </div>
            <div className="flex justify-end pt-1 text-[12px]">
                <Link to="/appliances" className="font-medium text-[var(--accent)] hover:underline">
                    All Devices →
                </Link>
            </div>
        </div>
    );
}

// ── 5. UniFi Network Telemetry Widget ────────────────────────────────────────

export function NetworkStatusWidget() {
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const devices = resources.filter((r) => (r.kind as string) === "network_device");

    if (devices.length === 0) {
        return (
            <div className="flex flex-col items-start justify-between gap-3 rounded-[var(--radius-sm)] border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-4">
                <div>
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                        UniFi Network Not Connected
                    </div>
                    <div className="mt-0.5 text-xs text-[var(--text-muted)]">
                        Connect your UniFi OS console for live WAN, PoE watts & Wi-Fi clients.
                    </div>
                </div>
                <Link to="/integrations">
                    <Button size="sm">Connect UniFi Network →</Button>
                </Link>
            </div>
        );
    }

    const totalClients = devices.reduce((acc, d) => acc + (asNum(asState(d).connected_clients) ?? 0), 0);
    const totalPoe = devices.reduce((acc, d) => acc + (asNum(asState(d).poe_watts) ?? 0), 0);

    return (
        <div className="flex flex-1 flex-col justify-between gap-3">
            <div className="space-y-2.5">
                <div className="grid grid-cols-3 gap-2">
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2.5">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Devices
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                            {devices.length}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2.5">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Clients
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--text-primary)]">
                            {totalClients}
                        </div>
                    </div>
                    <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/55 px-3 py-2.5">
                        <div className="text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            PoE Draw
                        </div>
                        <div className="mt-0.5 font-mono text-lg font-semibold tabular-nums text-[var(--accent)]">
                            {totalPoe.toFixed(1)}W
                        </div>
                    </div>
                </div>
                <div className="space-y-1.5">
                    {devices.slice(0, 6).map((d) => {
                        const st = asState(d);
                        const poe = asNum(st.poe_watts);
                        const clients = asNum(st.connected_clients);
                        const wanLat = asNum(st.wan_latency_ms);
                        return (
                            <div
                                key={d.id}
                                className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-3 py-2 text-xs"
                            >
                                <div className="flex min-w-0 items-center gap-2">
                                    <StatusDot tone={d.health === "healthy" ? "ok" : "err"} />
                                    <Network className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                    <span className="truncate font-medium text-[var(--text-primary)]">
                                        {d.name}
                                    </span>
                                </div>
                                <div className="flex shrink-0 items-center gap-2 font-mono text-[11px] tabular-nums text-[var(--text-secondary)]">
                                    {wanLat !== null && (
                                        <span className="text-[var(--status-ok)]">
                                            {Math.round(wanLat)}ms
                                        </span>
                                    )}
                                    {poe !== null && poe > 0 && (
                                        <span className="text-[var(--accent)]">{poe.toFixed(1)}W</span>
                                    )}
                                    {clients !== null && clients > 0 && <span>{clients} cli</span>}
                                </div>
                            </div>
                        );
                    })}
                </div>
            </div>
            <div className="flex justify-end pt-1 text-[12px]">
                <Link to="/network" className="font-medium text-[var(--accent)] hover:underline">
                    Network →
                </Link>
            </div>
        </div>
    );
}
