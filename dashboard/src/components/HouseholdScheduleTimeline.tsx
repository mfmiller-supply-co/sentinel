import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    CalendarClock,
    Clock,
    Lightbulb,
    Moon,
    Sparkles,
    Sun,
    Sunrise,
    Sunset,
    Thermometer,
    Zap,
} from "lucide-react";
import { api, type AutomationDefinition, type Resource } from "../api/client";
import { describeAction } from "./automation/flowModel";
import { useLocalWeather } from "../hooks/useLocalWeather";

type ScheduleCategory = "all" | "lights" | "sleep" | "climate" | "adaptive" | "other";

export interface ScheduleTimelineItem {
    id: string;
    minuteOfDay: number; // 0..1439
    timeLabel: string;
    solarTag?: "sunrise" | "sunset";
    title: string;
    subtitle: string;
    category: Exclude<ScheduleCategory, "all">;
    sourceLabel: string;
    enabled: boolean;
    daysLabel?: string;
    automation?: AutomationDefinition;
    resourceId?: string;
}

/** Lightweight NOAA-style sunrise/sunset approximation in local minutes of day. */
function estimateSolarMinutes(lat: number, lon: number, date: Date): { sunrise: number; sunset: number } {
    const startOfYear = new Date(date.getFullYear(), 0, 0);
    const dayOfYear = Math.floor((date.getTime() - startOfYear.getTime()) / 86_400_000);
    const rad = Math.PI / 180;
    const decl = -23.44 * Math.cos(rad * ((360 / 365) * (dayOfYear + 10)));
    const cosH =
        (Math.cos(90.833 * rad) - Math.sin(lat * rad) * Math.sin(decl * rad)) /
        (Math.cos(lat * rad) * Math.cos(decl * rad));
    const clampedCos = Math.max(-0.98, Math.min(0.98, cosH));
    const halfDayMins = (Math.acos(clampedCos) / rad) * 4;
    const tzOffsetHours = -date.getTimezoneOffset() / 60;
    const solarNoonMins = 720 - 4 * lon + tzOffsetHours * 60;
    const sunrise = Math.max(240, Math.min(600, Math.round(solarNoonMins - halfDayMins)));
    const sunset = Math.max(900, Math.min(1320, Math.round(solarNoonMins + halfDayMins)));
    return { sunrise, sunset };
}

function formatMinuteOfDay(mins: number): string {
    const wrapped = ((Math.round(mins) % 1440) + 1440) % 1440;
    const h24 = Math.floor(wrapped / 60);
    const m = wrapped % 60;
    const ampm = h24 >= 12 ? "PM" : "AM";
    const h12 = h24 % 12 === 0 ? 12 : h24 % 12;
    return `${h12}:${String(m).padStart(2, "0")} ${ampm}`;
}

function formatCountdown(deltaMins: number): string {
    const mins = Math.max(1, Math.round(deltaMins));
    if (mins < 60) return `in ${mins}m`;
    const h = Math.floor(mins / 60);
    const m = mins % 60;
    return m > 0 ? `in ${h}h ${m}m` : `in ${h}h`;
}

function parseTimeStringToMinutes(raw: string): number | null {
    const s = raw.trim().toLowerCase();
    // "local:23:00" or "23:00" or "05:30:00"
    const clean = s.startsWith("local:") ? s.slice(6).trim() : s;
    const m24 = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(clean);
    if (m24) {
        const h = Number(m24[1]);
        const m = Number(m24[2]);
        if (h >= 0 && h <= 23 && m >= 0 && m <= 59) return h * 60 + m;
    }
    // "5:30 am" / "6:45 pm"
    const m12 = /^(\d{1,2}):(\d{2})\s*(am|pm)$/.exec(clean);
    if (m12) {
        let h = Number(m12[1]);
        const m = Number(m12[2]);
        const meridiem = m12[3];
        if (h >= 1 && h <= 12 && m >= 0 && m <= 59) {
            if (meridiem === "am" && h === 12) h = 0;
            if (meridiem === "pm" && h !== 12) h += 12;
            return h * 60 + m;
        }
    }
    // 5-field cron: "m h * * *"
    const parts = clean.split(/\s+/);
    if (parts.length === 5) {
        const minNum = Number(parts[0]);
        const hrNum = Number(parts[1]);
        if (
            Number.isInteger(minNum) &&
            Number.isInteger(hrNum) &&
            minNum >= 0 &&
            minNum <= 59 &&
            hrNum >= 0 &&
            hrNum <= 23
        ) {
            return hrNum * 60 + minNum;
        }
    }
    return null;
}

function parseSolarExpression(
    expr: string,
    solar: { sunrise: number; sunset: number },
): { minuteOfDay: number; tag: "sunrise" | "sunset" } | null {
    const lower = expr.trim().toLowerCase();
    const m = /^(sunrise|sunset)(?:\s*([+-])\s*(\d+))?$/.exec(lower);
    if (!m) return null;
    const tag = m[1] === "sunrise" ? "sunrise" : "sunset";
    const base = tag === "sunrise" ? solar.sunrise : solar.sunset;
    const offset = m[2] && m[3] ? (m[2] === "-" ? -Number(m[3]) : Number(m[3])) : 0;
    return {
        minuteOfDay: (((base + offset) % 1440) + 1440) % 1440,
        tag,
    };
}

function inferAutomationCategory(
    def: AutomationDefinition,
    resources: Resource[],
): Exclude<ScheduleCategory, "all"> {
    for (const act of def.actions) {
        if (act.type === "invoke_command") {
            const cmd = act.command_name.toLowerCase();
            if (cmd.startsWith("climate.")) return "climate";
            if (cmd.startsWith("light.")) return "lights";
            if (
                cmd.startsWith("hatch.") ||
                cmd.startsWith("sound_machine.") ||
                cmd.startsWith("appliance.")
            ) {
                return "sleep";
            }
            if (act.resource_id) {
                const r = resources.find((res) => res.id === act.resource_id);
                const kind = String(r?.kind ?? "");
                if (kind === "light" || kind === "light_group") return "lights";
                if (kind === "thermostat") return "climate";
                if (kind === "appliance") return "sleep";
            }
        }
    }
    const lowerName = def.name.toLowerCase();
    if (lowerName.includes("light") || lowerName.includes("lamp") || lowerName.includes("porch")) {
        return "lights";
    }
    if (lowerName.includes("heat") || lowerName.includes("cool") || lowerName.includes("climate")) {
        return "climate";
    }
    if (lowerName.includes("bed") || lowerName.includes("sleep") || lowerName.includes("hatch")) {
        return "sleep";
    }
    return "other";
}

function categoryMeta(cat: Exclude<ScheduleCategory, "all">): {
    label: string;
    color: string;
    softBg: string;
} {
    switch (cat) {
        case "lights":
            return {
                label: "Lights",
                color: "var(--status-warn)",
                softBg: "color-mix(in srgb, var(--status-warn) 14%, transparent)",
            };
        case "sleep":
            return {
                label: "Sleep",
                color: "var(--chart-6)",
                softBg: "color-mix(in srgb, var(--chart-6) 15%, transparent)",
            };
        case "climate":
            return {
                label: "Climate",
                color: "var(--accent)",
                softBg: "var(--accent-soft)",
            };
        case "adaptive":
            return {
                label: "Adaptive",
                color: "var(--status-ok)",
                softBg: "var(--status-ok-bg)",
            };
        default:
            return {
                label: "Rule",
                color: "var(--status-info)",
                softBg: "var(--status-info-bg)",
            };
    }
}

function CategoryGlyph({ category }: { category: Exclude<ScheduleCategory, "all"> }) {
    switch (category) {
        case "lights":
            return <Lightbulb className="h-3.5 w-3.5" />;
        case "sleep":
            return <Moon className="h-3.5 w-3.5" />;
        case "climate":
            return <Thermometer className="h-3.5 w-3.5" />;
        case "adaptive":
            return <Sun className="h-3.5 w-3.5" />;
        default:
            return <Zap className="h-3.5 w-3.5" />;
    }
}

export function HouseholdScheduleTimeline({
    automations,
    resources,
    onEditAutomation,
}: {
    automations: AutomationDefinition[];
    resources: Resource[];
    onEditAutomation?: (def: AutomationDefinition) => void;
}) {
    const [filter, setFilter] = useState<ScheduleCategory>("all");
    const [now, setNow] = useState(() => new Date());
    const { location: weatherLoc } = useLocalWeather();

    const { data: adaptiveStatus } = useQuery({
        queryKey: ["adaptive-lighting"],
        queryFn: api.getAdaptiveLighting,
        staleTime: 60_000,
    });

    useEffect(() => {
        const timer = window.setInterval(() => setNow(new Date()), 60_000);
        return () => window.clearInterval(timer);
    }, []);

    const solar = useMemo(
        () => estimateSolarMinutes(weatherLoc.latitude ?? 38.9, weatherLoc.longitude ?? -77.0, now),
        [weatherLoc.latitude, weatherLoc.longitude, now],
    );

    const nowMinute = now.getHours() * 60 + now.getMinutes();

    const allItems = useMemo<ScheduleTimelineItem[]>(() => {
        const list: ScheduleTimelineItem[] = [];

        // 1. Scheduled Automations
        for (const def of automations) {
            for (const trig of def.triggers) {
                if (trig.type !== "schedule") continue;
                const expr = trig.expression;
                const solarParsed = parseSolarExpression(expr, solar);
                const fixedMins = solarParsed ? null : parseTimeStringToMinutes(expr);
                const minuteOfDay = solarParsed ? solarParsed.minuteOfDay : fixedMins;
                if (minuteOfDay === null) continue;

                const actionText = def.actions
                    .map((a) => describeAction(a, resources).title)
                    .filter(Boolean)
                    .join(" · ");

                list.push({
                    id: `auto-${def.id}-${expr}`,
                    minuteOfDay,
                    timeLabel: formatMinuteOfDay(minuteOfDay),
                    solarTag: solarParsed?.tag,
                    title: def.name,
                    subtitle: actionText || "Scheduled automation",
                    category: inferAutomationCategory(def, resources),
                    sourceLabel: "Automation",
                    enabled: def.enabled,
                    daysLabel: "Daily",
                    automation: def,
                });
            }
        }

        // 2. Sleep / Wake Schedules from live appliance resources
        for (const res of resources) {
            const st = (res.state ?? {}) as Record<string, unknown>;
            const schedules = Array.isArray(st.schedules) ? st.schedules : [];
            for (const raw of schedules) {
                if (!raw || typeof raw !== "object") continue;
                const s = raw as Record<string, unknown>;
                if (s.has_schedule === false) continue;
                const startStr =
                    typeof s.start_time === "string"
                        ? s.start_time
                        : typeof s.start_time_raw === "string"
                          ? (s.start_time_raw.split(" ")[1] ?? "")
                          : "";
                const minuteOfDay = parseTimeStringToMinutes(startStr);
                if (minuteOfDay === null) continue;

                const routineName =
                    (typeof s.display_name === "string" && s.display_name) ||
                    (typeof s.name === "string" && s.name) ||
                    "Sleep Schedule";
                const steps = Array.isArray(s.steps) ? s.steps : [];
                const stepSummary = steps
                    .map((stItem) => {
                        if (!stItem || typeof stItem !== "object") return null;
                        const rec = stItem as Record<string, unknown>;
                        const nm = typeof rec.name === "string" ? rec.name : null;
                        const dur =
                            typeof rec.duration_minutes === "number" ? `${rec.duration_minutes}m` : null;
                        return nm ? (dur ? `${nm} (${dur})` : nm) : null;
                    })
                    .filter((x): x is string => Boolean(x))
                    .join(" → ");

                const daysLabel =
                    typeof s.days_label === "string" && s.days_label ? s.days_label : "Scheduled";
                const enabled = s.enabled !== false && s.active !== false;

                list.push({
                    id: `sleep-${res.id}-${String(s.id ?? routineName)}`,
                    minuteOfDay,
                    timeLabel: formatMinuteOfDay(minuteOfDay),
                    title: `${res.name} · ${routineName}`,
                    subtitle: stepSummary || `${daysLabel} sound & nightlight routine`,
                    category: "sleep",
                    sourceLabel: "Sleep",
                    enabled,
                    daysLabel,
                    resourceId: res.id,
                });
            }
        }

        // 3. Adaptive Lighting Circadian Transitions (when enabled)
        if (adaptiveStatus?.config.enabled) {
            const wakeMins = Math.round(adaptiveStatus.config.wake_hour * 60);
            const sleepMins = Math.round(adaptiveStatus.config.sleep_hour * 60);
            const count = adaptiveStatus.eligible_light_count;
            list.push({
                id: "adaptive-wake",
                minuteOfDay: wakeMins,
                timeLabel: formatMinuteOfDay(wakeMins),
                title: "Adaptive Lighting · Morning Ramp",
                subtitle: `Shifts ${count} lights toward crisp ${adaptiveStatus.config.max_kelvin}K daylight`,
                category: "adaptive",
                sourceLabel: "Circadian",
                enabled: true,
                daysLabel: "Daily",
            });
            list.push({
                id: "adaptive-sleep",
                minuteOfDay: sleepMins,
                timeLabel: formatMinuteOfDay(sleepMins),
                title: "Adaptive Lighting · Warm Wind-Down",
                subtitle: `Softens ${count} lights to warm ${adaptiveStatus.config.min_kelvin}K amber`,
                category: "adaptive",
                sourceLabel: "Circadian",
                enabled: true,
                daysLabel: "Daily",
            });
        }

        list.sort((a, b) => a.minuteOfDay - b.minuteOfDay || a.title.localeCompare(b.title));
        return list;
    }, [automations, resources, adaptiveStatus, solar]);

    const filteredItems = useMemo(
        () => (filter === "all" ? allItems : allItems.filter((it) => it.category === filter)),
        [allItems, filter],
    );

    const nextUp = useMemo(() => {
        const enabled = allItems.filter((it) => it.enabled);
        if (enabled.length === 0) return null;
        const laterToday = enabled.find((it) => it.minuteOfDay > nowMinute);
        if (laterToday) {
            return {
                item: laterToday,
                deltaMins: laterToday.minuteOfDay - nowMinute,
                tomorrow: false,
            };
        }
        const firstTomorrow = enabled[0];
        if (!firstTomorrow) return null;
        return {
            item: firstTomorrow,
            deltaMins: 1440 - nowMinute + firstTomorrow.minuteOfDay,
            tomorrow: true,
        };
    }, [allItems, nowMinute]);

    const categoryCounts = useMemo(() => {
        const counts = {
            all: allItems.length,
            lights: 0,
            sleep: 0,
            climate: 0,
            adaptive: 0,
            other: 0,
        };
        for (const it of allItems) {
            counts[it.category] += 1;
        }
        return counts;
    }, [allItems]);

    const sunrisePct = (solar.sunrise / 1440) * 100;
    const sunsetPct = (solar.sunset / 1440) * 100;
    const nowPct = (nowMinute / 1440) * 100;

    return (
        <div className="space-y-4">
            {/* Hero 24-Hour Day Ribbon + Next-Up Summary */}
            <section className="sentinel-surface-card space-y-4 rounded-[22px] p-4 sm:p-5">
                <div className="flex flex-wrap items-start justify-between gap-3">
                    <div>
                        <div className="flex items-center gap-2">
                            <CalendarClock className="h-4 w-4 text-[var(--accent)]" />
                            <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                Whole-Home 24-Hour Schedule
                            </h2>
                        </div>
                        <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                            {allItems.filter((i) => i.enabled).length} scheduled events across lights, sleep
                            routines &amp; automations · Sunrise {formatMinuteOfDay(solar.sunrise)} · Sunset{" "}
                            {formatMinuteOfDay(solar.sunset)}
                        </p>
                    </div>

                    {nextUp && (
                        <div className="inline-flex max-w-full items-center gap-2 rounded-full border border-[var(--accent)]/35 bg-[var(--accent-soft)]/70 px-3 py-1.5 text-[11.5px]">
                            <Sparkles className="h-3.5 w-3.5 shrink-0 text-[var(--accent)]" />
                            <span className="truncate font-semibold text-[var(--text-primary)]">
                                Next: {nextUp.item.title}
                            </span>
                            <span className="shrink-0 font-mono text-[11px] font-semibold text-[var(--accent)]">
                                {formatCountdown(nextUp.deltaMins)}
                            </span>
                        </div>
                    )}
                </div>

                {/* 24-Hour Visual Day Track */}
                <div className="space-y-1.5 pt-1">
                    <div className="relative h-10 w-full overflow-hidden rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/85">
                        {/* Daylight Band */}
                        <div
                            className="pointer-events-none absolute inset-y-0"
                            style={{
                                left: `${sunrisePct}%`,
                                width: `${Math.max(5, sunsetPct - sunrisePct)}%`,
                                background:
                                    "linear-gradient(90deg, color-mix(in srgb, var(--status-warn) 14%, transparent), color-mix(in srgb, var(--status-info) 12%, transparent) 50%, color-mix(in srgb, var(--accent) 16%, transparent))",
                            }}
                        />

                        {/* Subtle 6h Grid Lines */}
                        {[25, 50, 75].map((pct) => (
                            <div
                                key={pct}
                                className="pointer-events-none absolute inset-y-0 w-px bg-[var(--border-subtle)]/45"
                                style={{ left: `${pct}%` }}
                            />
                        ))}

                        {/* Scheduled Event Dots */}
                        {filteredItems.map((it) => {
                            const leftPct = (it.minuteOfDay / 1440) * 100;
                            const meta = categoryMeta(it.category);
                            const isNext = nextUp?.item.id === it.id;
                            return (
                                <div
                                    key={it.id}
                                    title={`${it.timeLabel} · ${it.title}`}
                                    style={{
                                        left: `${leftPct}%`,
                                        backgroundColor: meta.color,
                                        opacity: it.enabled ? 1 : 0.35,
                                    }}
                                    className={`absolute top-1/2 -translate-x-1/2 -translate-y-1/2 rounded-full transition ${
                                        isNext
                                            ? "z-10 h-3.5 w-3.5 ring-4 ring-white/25"
                                            : "h-2.5 w-2.5 ring-2 ring-[var(--bg-canvas)]"
                                    }`}
                                />
                            );
                        })}

                        {/* Live Current-Time Needle */}
                        <div
                            className="pointer-events-none absolute inset-y-0 z-20 w-0.5 bg-[var(--accent)] shadow-[0_0_10px_var(--accent)]"
                            style={{ left: `${nowPct}%` }}
                        >
                            <span className="absolute -top-0.5 left-1/2 h-2 w-2 -translate-x-1/2 rounded-full bg-[var(--accent)]" />
                        </div>
                    </div>

                    <div className="flex items-center justify-between px-0.5 font-mono text-[10px] text-[var(--text-muted)]">
                        <span>12 AM</span>
                        <span>6 AM</span>
                        <span>12 PM</span>
                        <span>6 PM</span>
                        <span>12 AM</span>
                    </div>
                </div>

                {/* Filter Pills */}
                <div className="no-scrollbar -mx-1 flex items-center gap-1.5 overflow-x-auto px-1">
                    {(
                        [
                            { id: "all", label: "All" },
                            { id: "lights", label: "Lights" },
                            { id: "sleep", label: "Sleep" },
                            { id: "climate", label: "Climate" },
                            { id: "adaptive", label: "Adaptive" },
                            { id: "other", label: "Other" },
                        ] as const
                    )
                        .filter((opt) => opt.id === "all" || categoryCounts[opt.id] > 0)
                        .map((opt) => {
                            const active = filter === opt.id;
                            const count = categoryCounts[opt.id];
                            return (
                                <button
                                    key={opt.id}
                                    type="button"
                                    onClick={() => setFilter(opt.id)}
                                    className={`inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition ${
                                        active
                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/55 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                    }`}
                                >
                                    <span>{opt.label}</span>
                                    <span className="font-mono text-[10px] opacity-80">{count}</span>
                                </button>
                            );
                        })}
                </div>
            </section>

            {/* Chronological Schedule List */}
            {filteredItems.length === 0 ? (
                <div className="sentinel-surface-card rounded-[22px] px-4 py-8 text-center text-[13.5px] text-[var(--text-muted)]">
                    No scheduled events match this filter yet. Add a timer on any light, thermostat, or
                    automation rule to see it plotted here.
                </div>
            ) : (
                <section className="sentinel-surface-card divide-y divide-[var(--border-subtle)]/60 overflow-hidden rounded-[22px]">
                    {filteredItems.map((it) => {
                        const meta = categoryMeta(it.category);
                        const isPast = it.minuteOfDay < nowMinute;
                        const isNext = nextUp?.item.id === it.id;

                        const content = (
                            <div
                                className={`flex items-center justify-between gap-3 px-4 py-3.5 transition hover:bg-[var(--bg-subtle)]/35 sm:px-5 ${
                                    !it.enabled ? "opacity-50" : isPast && !isNext ? "opacity-75" : ""
                                }`}
                            >
                                <div className="flex min-w-0 items-center gap-3">
                                    {/* Time Column */}
                                    <div className="w-[74px] shrink-0">
                                        <div className="font-mono text-[13px] font-bold tabular-nums text-[var(--text-primary)]">
                                            {it.timeLabel}
                                        </div>
                                        {it.solarTag ? (
                                            <div className="mt-0.5 inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-[var(--status-warn)]">
                                                {it.solarTag === "sunrise" ? (
                                                    <Sunrise className="h-2.5 w-2.5" />
                                                ) : (
                                                    <Sunset className="h-2.5 w-2.5" />
                                                )}
                                                {it.solarTag}
                                            </div>
                                        ) : (
                                            <div className="mt-0.5 text-[10.5px] text-[var(--text-muted)]">
                                                {it.daysLabel ?? "Daily"}
                                            </div>
                                        )}
                                    </div>

                                    {/* Category Icon */}
                                    <span
                                        className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl"
                                        style={{ backgroundColor: meta.softBg, color: meta.color }}
                                    >
                                        <CategoryGlyph category={it.category} />
                                    </span>

                                    {/* Details */}
                                    <div className="min-w-0">
                                        <div className="flex flex-wrap items-center gap-1.5">
                                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                {it.title}
                                            </span>
                                            {isNext && (
                                                <span className="rounded-full bg-[var(--accent)] px-2 py-0.5 text-[10px] font-bold text-[var(--accent-fg)]">
                                                    Up Next
                                                </span>
                                            )}
                                            {!it.enabled && (
                                                <span className="rounded-full bg-[var(--bg-subtle)] px-2 py-0.5 text-[10px] font-semibold text-[var(--text-muted)]">
                                                    Paused
                                                </span>
                                            )}
                                        </div>
                                        <p className="mt-0.5 truncate text-[12px] text-[var(--text-muted)]">
                                            {it.subtitle}
                                        </p>
                                    </div>
                                </div>

                                <div className="hidden shrink-0 items-center gap-1.5 sm:flex">
                                    <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/70 px-2.5 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)]">
                                        <Clock className="h-2.5 w-2.5 text-[var(--text-muted)]" />
                                        {it.sourceLabel}
                                    </span>
                                </div>
                            </div>
                        );

                        if (it.automation && onEditAutomation) {
                            return (
                                <button
                                    key={it.id}
                                    type="button"
                                    onClick={() => onEditAutomation(it.automation!)}
                                    className="block w-full cursor-pointer text-left"
                                >
                                    {content}
                                </button>
                            );
                        }

                        if (it.resourceId) {
                            return (
                                <Link
                                    key={it.id}
                                    to="/resources/$resourceId"
                                    params={{ resourceId: it.resourceId }}
                                    className="block w-full"
                                >
                                    {content}
                                </Link>
                            );
                        }

                        return <div key={it.id}>{content}</div>;
                    })}
                </section>
            )}
        </div>
    );
}
