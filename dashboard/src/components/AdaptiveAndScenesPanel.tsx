import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Film,
    Flame,
    Home,
    Lightbulb,
    MoonStar,
    Play,
    Plus,
    RefreshCw,
    RotateCcw,
    Shield,
    Sparkles,
    Sun,
    Thermometer,
    Trash2,
    Zap,
} from "lucide-react";
import {
    api,
    type AdaptiveLightingConfig,
    type Resource,
    type UnifiedScene,
    type UnifiedSceneAction,
} from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, ModalDialog } from "./ui";

const SCENE_ICONS: Record<string, typeof Sparkles> = {
    sparkles: Sparkles,
    film: Film,
    moon: MoonStar,
    sun: Sun,
    flame: Flame,
    home: Home,
    shield: Shield,
    zap: Zap,
};

const SCENE_COLORS = [
    "var(--status-warn)",
    "var(--chart-4)",
    "var(--chart-3)",
    "var(--status-ok)",
    "var(--status-err)",
    "var(--status-info)",
    "var(--chart-1)",
];

function kelvinToColor(k: number): string {
    if (k <= 2400) return "#ff9838";
    if (k <= 3000) return "#ffbb6e";
    if (k <= 4000) return "#ffe0b2";
    if (k <= 5000) return "#f4f7ff";
    return "#d6e6ff";
}

function formatHourShort(h: number): string {
    const whole = Math.floor(h);
    const mins = Math.round((h - whole) * 60);
    const suffix = whole >= 12 ? "p" : "a";
    const hr12 = whole % 12 === 0 ? 12 : whole % 12;
    return mins > 0 ? `${hr12}:${String(mins).padStart(2, "0")}${suffix}` : `${hr12}${suffix}`;
}

export function UnifiedScenesStrip({ compact = false }: { compact?: boolean }) {
    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: () => api.listUnifiedScenes(),
        staleTime: 30_000,
    });

    const activate = useMutation({
        mutationFn: (id: string) => api.activateUnifiedScene(id),
        onSuccess: (rep) => {
            if (rep.failed === 0) {
                toast.ok(
                    `${rep.scene_name} activated (${rep.succeeded} device${rep.succeeded === 1 ? "" : "s"} in ${rep.duration_ms}ms)`,
                );
            } else {
                toast.info(`${rep.scene_name}: ${rep.succeeded}/${rep.total_actions} succeeded`);
            }
        },
        onError: () => toast.err("Failed to activate scene"),
    });

    if (scenes.length === 0) return null;

    return (
        <div
            className={`no-scrollbar flex max-w-full flex-nowrap items-center gap-2 overflow-x-auto ${
                compact ? "" : "w-full py-1"
            }`}
        >
            {scenes.map((scene) => {
                const Icon = SCENE_ICONS[scene.icon] ?? Sparkles;
                return (
                    <button
                        key={scene.id}
                        type="button"
                        disabled={activate.isPending}
                        onClick={() => activate.mutate(scene.id)}
                        className="inline-flex shrink-0 cursor-pointer items-center gap-2 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)]/90 px-3.5 py-1.5 text-[12.5px] font-semibold whitespace-nowrap text-[var(--text-primary)] shadow-xs transition hover:border-[var(--accent)]/60 hover:brightness-105 active:scale-95 disabled:opacity-60"
                    >
                        <span
                            className="flex h-5 w-5 items-center justify-center rounded-full"
                            style={{
                                backgroundColor: `color-mix(in srgb, ${scene.color} 15%, transparent)`,
                                color: scene.color,
                            }}
                        >
                            <Icon className="h-3.5 w-3.5" />
                        </span>
                        <span>{scene.name}</span>
                        <span className="font-mono text-[10.5px] text-[var(--text-muted)]">
                            {scene.actions.length}
                        </span>
                    </button>
                );
            })}
        </div>
    );
}

export function AdaptiveAndScenesPanel({
    allResources,
    lights,
}: {
    allResources: Resource[];
    lights: Resource[];
}) {
    const qc = useQueryClient();
    const [builderOpen, setBuilderOpen] = useState(false);
    const [draftScene, setDraftScene] = useState<UnifiedScene>({
        id: "",
        name: "",
        description: "",
        icon: "sparkles",
        color: "var(--status-warn)",
        actions: [],
    });

    const { data: adaptive } = useQuery({
        queryKey: ["adaptive-lighting"],
        queryFn: () => api.getAdaptiveLighting(),
        refetchInterval: 30_000,
    });

    const { data: scenes = [] } = useQuery({
        queryKey: ["unified-scenes"],
        queryFn: () => api.listUnifiedScenes(),
        staleTime: 20_000,
    });

    const saveAdaptive = useMutation({
        mutationFn: (cfg: AdaptiveLightingConfig) => api.updateAdaptiveLighting(cfg),
        onSuccess: (status) => {
            qc.setQueryData(["adaptive-lighting"], status);
            toast.ok(
                status.config.enabled
                    ? `Adaptive Lighting active (${status.current.kelvin}K · ${status.current.phase})`
                    : "Adaptive Lighting paused",
            );
        },
        onError: () => toast.err("Failed to save adaptive lighting"),
    });

    const applyNow = useMutation({
        mutationFn: () => api.applyAdaptiveLightingNow(),
        onSuccess: (rep) => {
            void qc.invalidateQueries({ queryKey: ["adaptive-lighting"] });
            toast.ok(
                `Applied ${rep.kelvin}K · ${rep.brightness}% to ${rep.updated} active light${rep.updated === 1 ? "" : "s"}`,
            );
        },
        onError: () => toast.err("Could not apply circadian lighting"),
    });

    const resumeBulb = useMutation({
        mutationFn: (id: string) => api.resumeAdaptiveBulb(id),
        onSuccess: (status) => {
            qc.setQueryData(["adaptive-lighting"], status);
            toast.ok("Resumed circadian curve for bulb");
        },
    });

    const saveScene = useMutation({
        mutationFn: (scene: UnifiedScene) => api.saveUnifiedScene(scene),
        onSuccess: (saved) => {
            void qc.invalidateQueries({ queryKey: ["unified-scenes"] });
            setBuilderOpen(false);
            toast.ok(`Saved scene "${saved.name}"`);
        },
        onError: () => toast.err("Could not save unified scene"),
    });

    const deleteScene = useMutation({
        mutationFn: (id: string) => api.deleteUnifiedScene(id),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["unified-scenes"] });
            toast.ok("Scene deleted");
        },
    });

    const activateScene = useMutation({
        mutationFn: (id: string) => api.activateUnifiedScene(id),
        onSuccess: (rep) => {
            if (rep.failed === 0) {
                toast.ok(`${rep.scene_name} ran ${rep.succeeded} actions in ${rep.duration_ms}ms`);
            } else {
                toast.info(
                    `${rep.scene_name}: ${rep.succeeded}/${rep.total_actions} succeeded (${rep.duration_ms}ms)`,
                );
            }
        },
        onError: () => toast.err("Scene activation failed"),
    });

    const ctLights = useMemo(
        () => lights.filter((l) => (l.capabilities ?? []).some((c) => c.kind === "color_temp_control")),
        [lights],
    );

    const thermostats = useMemo(() => allResources.filter((r) => r.kind === "thermostat"), [allResources]);

    const controllableDevices = useMemo(
        () =>
            allResources.filter((r) => r.kind === "light" || r.kind === "thermostat" || r.kind === "switch"),
        [allResources],
    );

    const cfg: AdaptiveLightingConfig = adaptive?.config ?? {
        enabled: false,
        bulb_ids: [],
        min_kelvin: 2200,
        max_kelvin: 5400,
        min_brightness: 28,
        max_brightness: 100,
        wake_hour: 6.5,
        sleep_hour: 22.5,
        adapt_brightness: true,
        resume_on_power_cycle: true,
    };

    const current = adaptive?.current ?? {
        local_hour: 12,
        kelvin: 4000,
        brightness: 80,
        phase: "Daylight",
        solar_factor: 0.5,
    };
    const overriddenSet = useMemo(() => new Set(adaptive?.overridden_ids ?? []), [adaptive?.overridden_ids]);

    const toggleBulbMembership = (id: string) => {
        const allIds = ctLights.map((l) => l.id);
        const currentIds = cfg.bulb_ids.length === 0 ? allIds : cfg.bulb_ids;
        const exists = currentIds.includes(id);
        const nextIds = exists ? currentIds.filter((x) => x !== id) : [...currentIds, id];
        saveAdaptive.mutate({
            ...cfg,
            bulb_ids: nextIds.length === allIds.length ? [] : nextIds,
        });
    };

    const createStarterScene = (preset: "movie" | "bedtime" | "morning" | "porch") => {
        const actions: UnifiedSceneAction[] = [];
        if (preset === "movie") {
            for (const l of lights.slice(0, 6)) {
                const isCt = (l.capabilities ?? []).some((c) => c.kind === "color_temp_control");
                actions.push({
                    resource_id: l.id,
                    command_name: isCt ? "light.set_color_temp" : "light.set_brightness",
                    input: isCt ? { color_temp_k: 2200, brightness: 18 } : { brightness: 18 },
                    label: l.name,
                });
            }
            setDraftScene({
                id: "",
                name: "Movie Night",
                description: "Dim warm 2200K lighting across Hue & LIFX",
                icon: "film",
                color: "var(--chart-4)",
                actions,
            });
        } else if (preset === "bedtime") {
            for (const l of lights) {
                actions.push({
                    resource_id: l.id,
                    command_name: "switch.set_state",
                    input: { on: false },
                    label: l.name,
                });
            }
            for (const t of thermostats) {
                actions.push({
                    resource_id: t.id,
                    command_name: "climate.set_comfort_mode",
                    input: { comfort_mode: "sleep" },
                    label: t.name,
                });
            }
            setDraftScene({
                id: "",
                name: "Bedtime",
                description: "All Hue & LIFX off + Ecobee Sleep comfort mode",
                icon: "moon",
                color: "var(--status-info)",
                actions,
            });
        } else if (preset === "morning") {
            for (const l of lights.slice(0, 6)) {
                const isCt = (l.capabilities ?? []).some((c) => c.kind === "color_temp_control");
                actions.push({
                    resource_id: l.id,
                    command_name: isCt ? "light.set_color_temp" : "switch.set_state",
                    input: isCt ? { color_temp_k: 4800, brightness: 85 } : { on: true },
                    label: l.name,
                });
            }
            for (const t of thermostats) {
                actions.push({
                    resource_id: t.id,
                    command_name: "climate.set_comfort_mode",
                    input: { comfort_mode: "home" },
                    label: t.name,
                });
            }
            setDraftScene({
                id: "",
                name: "Morning Wake",
                description: "Crisp daylight bulbs + Ecobee Home mode",
                icon: "sun",
                color: "var(--status-warn)",
                actions,
            });
        } else {
            const outdoor = lights.filter((l) =>
                /porch|front|entry|outside|exterior|driveway|flood|garage/i.test(l.name),
            );
            for (const l of outdoor.length > 0 ? outdoor : lights.slice(0, 3)) {
                actions.push({
                    resource_id: l.id,
                    command_name: "switch.set_state",
                    input: { on: true },
                    label: l.name,
                });
            }
            setDraftScene({
                id: "",
                name: "Porch Welcome",
                description: "Turn on front entry, porch & exterior lights",
                icon: "home",
                color: "var(--status-ok)",
                actions,
            });
        }
        setBuilderOpen(true);
    };

    const addEmptyAction = () => {
        const first = controllableDevices[0];
        if (!first) return;
        const isTherm = first.kind === "thermostat";
        setDraftScene((prev) => ({
            ...prev,
            actions: [
                ...prev.actions,
                {
                    resource_id: first.id,
                    command_name: isTherm ? "climate.set_comfort_mode" : "switch.set_state",
                    input: isTherm ? { comfort_mode: "home" } : { on: true },
                    label: first.name,
                },
            ],
        }));
    };

    // SVG polyline coordinates for 24h solar Kelvin curve
    const svgPoints = useMemo(() => {
        const pts = adaptive?.curve_24h ?? [];
        if (pts.length === 0) return "";
        const minK = 2000;
        const maxK = 6500;
        return pts
            .map((p, idx) => {
                const x = (idx / 23) * 320;
                const y = 74 - ((p.kelvin - minK) / (maxK - minK)) * 62;
                return `${x.toFixed(1)},${y.toFixed(1)}`;
            })
            .join(" ");
    }, [adaptive?.curve_24h]);

    const nowX = (current.local_hour / 23.99) * 320;
    const nowY = 74 - ((current.kelvin - 2000) / 4500) * 62;

    return (
        <div className="space-y-5">
            {/* Section 1: Solar-Synced Circadian Adaptive Lighting (Hue + LIFX Unified) */}
            <div className="sentinel-surface-card rounded-[var(--radius-xl)] border border-[var(--border-subtle)] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div className="flex items-center gap-3">
                        <div
                            className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border"
                            style={{
                                borderColor: `${kelvinToColor(current.kelvin)}66`,
                                backgroundColor: `${kelvinToColor(current.kelvin)}22`,
                                color: kelvinToColor(current.kelvin),
                            }}
                        >
                            <Sun className="h-5 w-5" />
                        </div>
                        <div>
                            <div className="flex flex-wrap items-center gap-2">
                                <h2 className="text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                                    Circadian Adaptive Lighting
                                </h2>
                                <Badge tone={cfg.enabled ? "ok" : "neutral"}>
                                    {cfg.enabled ? `${current.phase} · ${current.kelvin}K` : "Paused"}
                                </Badge>
                            </div>
                            <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                                Automatically shifts Hue & LIFX bulbs from crisp daylight to warm amber
                                nightlight. Manual adjustments pause per bulb until power-cycled.
                            </p>
                        </div>
                    </div>

                    <div className="flex items-center gap-2.5">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={applyNow.isPending}
                            onClick={() => applyNow.mutate()}
                        >
                            <RefreshCw
                                className={`h-3.5 w-3.5 ${applyNow.isPending ? "animate-spin" : ""}`}
                            />
                            <span>Apply Now</span>
                        </Button>
                        <IosSwitch
                            checked={cfg.enabled}
                            onChange={(enabled) => saveAdaptive.mutate({ ...cfg, enabled })}
                            ariaLabel="Enable Circadian Adaptive Lighting"
                        />
                    </div>
                </div>

                {/* Live 24h Solar Curve SVG + Controls */}
                <div className="mt-4 grid gap-4 lg:grid-cols-12">
                    <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3.5 lg:col-span-6">
                        <div className="mb-2 flex items-center justify-between text-[11.5px]">
                            <span className="font-semibold text-[var(--text-secondary)]">
                                24h Solar Kelvin Curve
                            </span>
                            <span className="font-mono text-[var(--text-primary)]">
                                Now: {current.kelvin}K · {current.brightness}%
                            </span>
                        </div>
                        <svg viewBox="0 0 320 84" className="h-24 w-full overflow-visible">
                            <defs>
                                <linearGradient id="circadianGrad" x1="0" y1="1" x2="0" y2="0">
                                    <stop offset="0%" stopColor="#ff9838" />
                                    <stop offset="55%" stopColor="#ffe0b2" />
                                    <stop offset="100%" stopColor="#93c5fd" />
                                </linearGradient>
                            </defs>
                            <line
                                x1="0"
                                y1="74"
                                x2="320"
                                y2="74"
                                stroke="var(--border-subtle)"
                                strokeWidth="1"
                            />
                            <line
                                x1="0"
                                y1="43"
                                x2="320"
                                y2="43"
                                stroke="var(--border-subtle)"
                                strokeDasharray="3 3"
                                strokeWidth="0.8"
                            />
                            {svgPoints && (
                                <polyline
                                    fill="none"
                                    stroke="url(#circadianGrad)"
                                    strokeWidth="3"
                                    strokeLinecap="round"
                                    strokeLinejoin="round"
                                    points={svgPoints}
                                />
                            )}
                            <circle
                                cx={nowX}
                                cy={nowY}
                                r="5.5"
                                fill={kelvinToColor(current.kelvin)}
                                stroke="var(--bg-canvas)"
                                strokeWidth="2"
                            />
                        </svg>
                        <div className="mt-1 flex justify-between font-mono text-[10px] text-[var(--text-muted)]">
                            <span>12a</span>
                            <span>6a</span>
                            <span>12p</span>
                            <span>6p</span>
                            <span>11p</span>
                        </div>
                    </div>

                    <div className="grid grid-cols-2 gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3.5 text-[12px] lg:col-span-6">
                        <label className="space-y-1">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                Night Warmth ({cfg.min_kelvin}K)
                            </span>
                            <input
                                type="range"
                                min={2000}
                                max={3200}
                                step={100}
                                value={cfg.min_kelvin}
                                onChange={(e) =>
                                    saveAdaptive.mutate({ ...cfg, min_kelvin: Number(e.target.value) })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </label>
                        <label className="space-y-1">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                Peak Daylight ({cfg.max_kelvin}K)
                            </span>
                            <input
                                type="range"
                                min={3600}
                                max={6500}
                                step={100}
                                value={cfg.max_kelvin}
                                onChange={(e) =>
                                    saveAdaptive.mutate({ ...cfg, max_kelvin: Number(e.target.value) })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </label>
                        <label className="space-y-1">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                Wake Ramp ({formatHourShort(cfg.wake_hour)})
                            </span>
                            <input
                                type="range"
                                min={5}
                                max={10}
                                step={0.5}
                                value={cfg.wake_hour}
                                onChange={(e) =>
                                    saveAdaptive.mutate({ ...cfg, wake_hour: Number(e.target.value) })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </label>
                        <label className="space-y-1">
                            <span className="text-[11px] font-medium text-[var(--text-muted)]">
                                Night Dim ({formatHourShort(cfg.sleep_hour)})
                            </span>
                            <input
                                type="range"
                                min={19}
                                max={23.5}
                                step={0.5}
                                value={cfg.sleep_hour}
                                onChange={(e) =>
                                    saveAdaptive.mutate({ ...cfg, sleep_hour: Number(e.target.value) })
                                }
                                className="w-full accent-[var(--accent)]"
                            />
                        </label>
                        <div className="col-span-2 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-2">
                            <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                                <input
                                    type="checkbox"
                                    checked={cfg.adapt_brightness}
                                    onChange={(e) =>
                                        saveAdaptive.mutate({
                                            ...cfg,
                                            adapt_brightness: e.target.checked,
                                        })
                                    }
                                    className="accent-[var(--accent)]"
                                />
                                <span>
                                    Also dim brightness at night ({cfg.min_brightness}%–{cfg.max_brightness}%)
                                </span>
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-[11.5px] text-[var(--text-secondary)]">
                                <input
                                    type="checkbox"
                                    checked={cfg.resume_on_power_cycle}
                                    onChange={(e) =>
                                        saveAdaptive.mutate({
                                            ...cfg,
                                            resume_on_power_cycle: e.target.checked,
                                        })
                                    }
                                    className="accent-[var(--accent)]"
                                />
                                <span>Resume on power cycle</span>
                            </label>
                        </div>
                    </div>
                </div>

                {/* Per-Bulb Hue + LIFX Opt-In & Manual Override Chips */}
                {ctLights.length > 0 && (
                    <div className="mt-4">
                        <div className="mb-2 flex items-center justify-between text-[11.5px] text-[var(--text-muted)]">
                            <span className="font-semibold uppercase tracking-wider">
                                Participating Bulbs (Hue & LIFX)
                            </span>
                            <span>
                                {cfg.bulb_ids.length === 0
                                    ? `All ${ctLights.length} tunable bulbs`
                                    : `${cfg.bulb_ids.length} of ${ctLights.length} selected`}
                            </span>
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {ctLights.map((l) => {
                                const selected = cfg.bulb_ids.length === 0 || cfg.bulb_ids.includes(l.id);
                                const overridden = overriddenSet.has(l.id);
                                return (
                                    <div
                                        key={l.id}
                                        className={`inline-flex items-center gap-1.5 rounded-full border px-2.5 py-1 text-[11.5px] font-medium transition ${
                                            selected
                                                ? overridden
                                                    ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                                    : "border-[var(--accent)]/50 bg-[var(--accent-soft)]/50 text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 text-[var(--text-muted)] opacity-70"
                                        }`}
                                    >
                                        <button
                                            type="button"
                                            onClick={() => toggleBulbMembership(l.id)}
                                            className="flex cursor-pointer items-center gap-1.5"
                                        >
                                            <Lightbulb className="h-3 w-3" />
                                            <span>{l.name}</span>
                                        </button>
                                        {overridden && (
                                            <button
                                                type="button"
                                                title="Manual override active — click to resume circadian curve"
                                                onClick={() => resumeBulb.mutate(l.id)}
                                                className="ml-0.5 inline-flex cursor-pointer items-center gap-0.5 rounded-full bg-[var(--status-warn-bg)] px-1.5 py-0.5 text-[10px] font-semibold text-[var(--status-warn)] hover:brightness-110"
                                            >
                                                <RotateCcw className="h-2.5 w-2.5" />
                                                <span>Resume</span>
                                            </button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                )}
            </div>

            {/* Section 2: Unified Cross-Brand Scenes (Hue + LIFX + Ecobee + Protect) */}
            <div className="sentinel-surface-card rounded-[var(--radius-xl)] border border-[var(--border-subtle)] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-3">
                    <div>
                        <h2 className="text-[16px] font-bold tracking-tight text-[var(--text-primary)]">
                            Unified Cross-Brand Scenes
                        </h2>
                        <p className="mt-0.5 text-[12.5px] text-[var(--text-muted)]">
                            Fire Philips Hue, LIFX, Ecobee thermostats, and Protect floodlights simultaneously
                            in one tap.
                        </p>
                    </div>
                    <Button
                        size="sm"
                        variant="primary"
                        onClick={() => {
                            setDraftScene({
                                id: "",
                                name: "",
                                description: "",
                                icon: "sparkles",
                                color: "var(--status-warn)",
                                actions: [],
                            });
                            setBuilderOpen(true);
                        }}
                    >
                        <Plus className="h-3.5 w-3.5" />
                        <span>New Scene</span>
                    </Button>
                </div>

                {/* Quick Starter Templates */}
                <div className="mt-3 flex flex-wrap items-center gap-1.5">
                    <span className="text-[11px] font-medium text-[var(--text-muted)]">Quick templates:</span>
                    {(
                        [
                            { id: "movie", label: "Movie Night" },
                            { id: "bedtime", label: "Bedtime" },
                            { id: "morning", label: "Morning Wake" },
                            { id: "porch", label: "Porch Welcome" },
                        ] as const
                    ).map((tpl) => (
                        <button
                            key={tpl.id}
                            type="button"
                            onClick={() => createStarterScene(tpl.id)}
                            className="cursor-pointer rounded-full border border-dashed border-[var(--border-strong)] px-2.5 py-0.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                        >
                            + {tpl.label}
                        </button>
                    ))}
                </div>

                {scenes.length > 0 ? (
                    <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                        {scenes.map((scene) => {
                            const Icon = SCENE_ICONS[scene.icon] ?? Sparkles;
                            return (
                                <div
                                    key={scene.id}
                                    className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 p-3.5 transition hover:border-[var(--border-strong)]"
                                >
                                    <div className="flex items-start justify-between gap-2">
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <div
                                                className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl"
                                                style={{
                                                    backgroundColor: `color-mix(in srgb, ${scene.color} 14%, transparent)`,
                                                    color: scene.color,
                                                }}
                                            >
                                                <Icon className="h-5 w-5" />
                                            </div>
                                            <div className="min-w-0">
                                                <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                    {scene.name}
                                                </div>
                                                <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {scene.description ||
                                                        `${scene.actions.length} cross-brand action${scene.actions.length === 1 ? "" : "s"}`}
                                                </div>
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            onClick={() => deleteScene.mutate(scene.id)}
                                            aria-label={`Delete ${scene.name}`}
                                            className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:bg-[var(--bg-hover)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>

                                    <div className="flex items-center justify-between gap-2">
                                        <button
                                            type="button"
                                            onClick={() => {
                                                setDraftScene(scene);
                                                setBuilderOpen(true);
                                            }}
                                            className="cursor-pointer text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        >
                                            Edit ({scene.actions.length})
                                        </button>
                                        <Button
                                            size="sm"
                                            variant="primary"
                                            disabled={activateScene.isPending}
                                            onClick={() => activateScene.mutate(scene.id)}
                                        >
                                            <Play className="h-3 w-3 fill-current" />
                                            <span>Activate</span>
                                        </Button>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                ) : (
                    <div className="mt-4 rounded-2xl border border-dashed border-[var(--border-subtle)] p-5 text-center text-[12.5px] text-[var(--text-muted)]">
                        No unified scenes yet — tap a quick template above to build a Hue + LIFX + Ecobee
                        scene in seconds.
                    </div>
                )}
            </div>

            {/* Scene Builder Modal */}
            <ModalDialog
                open={builderOpen}
                size="lg"
                onOpenChange={setBuilderOpen}
                title={draftScene.id ? `Edit Scene · ${draftScene.name}` : "New Unified Scene"}
                description="Combine Hue lights, LIFX bulbs, Ecobee comfort modes, and switches into one instant parallel action."
                footer={
                    <div className="flex justify-end gap-2">
                        <Button variant="ghost" onClick={() => setBuilderOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={
                                saveScene.isPending ||
                                draftScene.name.trim().length === 0 ||
                                draftScene.actions.length === 0
                            }
                            onClick={() => saveScene.mutate(draftScene)}
                        >
                            {saveScene.isPending ? "Saving…" : "Save Scene"}
                        </Button>
                    </div>
                }
            >
                <div className="space-y-4">
                    <div className="grid gap-3 sm:grid-cols-2">
                        <label className="block space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Scene Name</span>
                            <input
                                type="text"
                                value={draftScene.name}
                                onChange={(e) => setDraftScene((prev) => ({ ...prev, name: e.target.value }))}
                                placeholder="e.g. Movie Night"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="block space-y-1 text-[12px]">
                            <span className="font-medium text-[var(--text-secondary)]">Description</span>
                            <input
                                type="text"
                                value={draftScene.description}
                                onChange={(e) =>
                                    setDraftScene((prev) => ({
                                        ...prev,
                                        description: e.target.value,
                                    }))
                                }
                                placeholder="Short note"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                    </div>

                    <div className="flex flex-wrap items-center gap-3">
                        <div className="flex items-center gap-1.5">
                            {Object.entries(SCENE_ICONS).map(([key, Icon]) => (
                                <button
                                    key={key}
                                    type="button"
                                    onClick={() => setDraftScene((prev) => ({ ...prev, icon: key }))}
                                    className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg border transition ${
                                        draftScene.icon === key
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                    }`}
                                >
                                    <Icon className="h-4 w-4" />
                                </button>
                            ))}
                        </div>
                        <div className="flex items-center gap-1.5">
                            {SCENE_COLORS.map((hex) => (
                                <button
                                    key={hex}
                                    type="button"
                                    onClick={() => setDraftScene((prev) => ({ ...prev, color: hex }))}
                                    className={`h-6 w-6 cursor-pointer rounded-full border-2 transition ${
                                        draftScene.color === hex
                                            ? "scale-110 border-white"
                                            : "border-transparent"
                                    }`}
                                    style={{ backgroundColor: hex }}
                                />
                            ))}
                        </div>
                    </div>

                    <div className="space-y-2">
                        <div className="flex items-center justify-between">
                            <span className="text-[12px] font-semibold text-[var(--text-secondary)]">
                                Device Actions ({draftScene.actions.length})
                            </span>
                            <Button size="sm" variant="secondary" onClick={addEmptyAction}>
                                <Plus className="h-3.5 w-3.5" />
                                <span>Add Device Action</span>
                            </Button>
                        </div>

                        <div className="max-h-72 space-y-2 overflow-y-auto pr-1">
                            {draftScene.actions.map((act, idx) => {
                                const dev = controllableDevices.find((d) => d.id === act.resource_id);
                                const isTherm = dev?.kind === "thermostat";
                                return (
                                    <div
                                        key={`${act.resource_id}-${idx}`}
                                        className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] p-2.5 text-[12px]"
                                    >
                                        {isTherm ? (
                                            <Thermometer className="h-4 w-4 shrink-0 text-[var(--status-warn)]" />
                                        ) : (
                                            <Lightbulb className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                                        )}
                                        <select
                                            value={act.resource_id}
                                            onChange={(e) => {
                                                const nextDev = controllableDevices.find(
                                                    (d) => d.id === e.target.value,
                                                );
                                                setDraftScene((prev) => ({
                                                    ...prev,
                                                    actions: prev.actions.map((a, i) =>
                                                        i === idx
                                                            ? {
                                                                  resource_id: e.target.value,
                                                                  label: nextDev?.name ?? a.label,
                                                                  command_name:
                                                                      nextDev?.kind === "thermostat"
                                                                          ? "climate.set_comfort_mode"
                                                                          : "switch.set_state",
                                                                  input:
                                                                      nextDev?.kind === "thermostat"
                                                                          ? { comfort_mode: "home" }
                                                                          : { on: true },
                                                              }
                                                            : a,
                                                    ),
                                                }));
                                            }}
                                            className="min-w-[160px] flex-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
                                        >
                                            {controllableDevices.map((d) => (
                                                <option key={d.id} value={d.id}>
                                                    {d.name} ({d.kind})
                                                </option>
                                            ))}
                                        </select>

                                        {isTherm ? (
                                            <select
                                                value={String(act.input.comfort_mode ?? "home")}
                                                onChange={(e) =>
                                                    setDraftScene((prev) => ({
                                                        ...prev,
                                                        actions: prev.actions.map((a, i) =>
                                                            i === idx
                                                                ? {
                                                                      ...a,
                                                                      command_name:
                                                                          "climate.set_comfort_mode",
                                                                      input: {
                                                                          comfort_mode: e.target.value,
                                                                      },
                                                                  }
                                                                : a,
                                                        ),
                                                    }))
                                                }
                                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
                                            >
                                                <option value="home">Comfort: Home</option>
                                                <option value="sleep">Comfort: Sleep</option>
                                                <option value="away">Comfort: Away</option>
                                            </select>
                                        ) : (
                                            <select
                                                value={
                                                    act.command_name === "switch.set_state"
                                                        ? act.input.on
                                                            ? "on"
                                                            : "off"
                                                        : act.command_name === "light.set_color_temp"
                                                          ? Number(act.input.color_temp_k ?? 2700) <= 2400
                                                              ? "warm_dim"
                                                              : "daylight"
                                                          : "dim_25"
                                                }
                                                onChange={(e) => {
                                                    const mode = e.target.value;
                                                    const nextCmd =
                                                        mode === "on"
                                                            ? {
                                                                  command_name: "switch.set_state",
                                                                  input: { on: true },
                                                              }
                                                            : mode === "off"
                                                              ? {
                                                                    command_name: "switch.set_state",
                                                                    input: { on: false },
                                                                }
                                                              : mode === "warm_dim"
                                                                ? {
                                                                      command_name: "light.set_color_temp",
                                                                      input: {
                                                                          color_temp_k: 2200,
                                                                          brightness: 20,
                                                                      },
                                                                  }
                                                                : mode === "daylight"
                                                                  ? {
                                                                        command_name: "light.set_color_temp",
                                                                        input: {
                                                                            color_temp_k: 4800,
                                                                            brightness: 90,
                                                                        },
                                                                    }
                                                                  : {
                                                                        command_name: "light.set_brightness",
                                                                        input: { brightness: 25 },
                                                                    };
                                                    setDraftScene((prev) => ({
                                                        ...prev,
                                                        actions: prev.actions.map((a, i) =>
                                                            i === idx ? { ...a, ...nextCmd } : a,
                                                        ),
                                                    }));
                                                }}
                                                className="rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 text-[12px] text-[var(--text-primary)]"
                                            >
                                                <option value="on">Turn On</option>
                                                <option value="off">Turn Off</option>
                                                <option value="warm_dim">Warm Dim (2200K · 20%)</option>
                                                <option value="daylight">Daylight (4800K · 90%)</option>
                                                <option value="dim_25">Dim to 25%</option>
                                            </select>
                                        )}

                                        <button
                                            type="button"
                                            onClick={() =>
                                                setDraftScene((prev) => ({
                                                    ...prev,
                                                    actions: prev.actions.filter((_, i) => i !== idx),
                                                }))
                                            }
                                            className="cursor-pointer rounded-lg p-1 text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                );
                            })}
                        </div>
                    </div>
                </div>
            </ModalDialog>
        </div>
    );
}
