import { KeyboardSensor, PointerSensor } from "@dnd-kit/react";
import type { DomainEvent, Resource } from "../../api/client";

export const CLIMATE_DND_SENSORS = [
    PointerSensor.configure({
        activationConstraints: () => undefined,
        preventActivation: (event, source) => {
            const target = event.target;
            if (!(target instanceof Element)) return true;
            if (source.handle && (source.handle === target || source.handle.contains(target))) {
                return false;
            }
            return true;
        },
    }),
    KeyboardSensor,
];

export const CLIMATE_SORTABLE_TRANSITION = {
    duration: 240,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
    idle: false,
} as const;

export const CLIMATE_DROP_ANIMATION = {
    duration: 220,
    easing: "cubic-bezier(0.22, 1, 0.36, 1)",
} as const;

export function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

export function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

export function asStr(v: unknown): string | null {
    return typeof v === "string" && v.length > 0 ? v : null;
}

export function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

export function formatRelativeShort(iso: string): string {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "";
    const diffSec = Math.max(0, Math.round((Date.now() - ts) / 1000));
    if (diffSec < 45) return "Just now";
    if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m ago`;
    if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h ago`;
    return `${Math.floor(diffSec / 86400)}d ago`;
}

export function moveIdByOffset(ids: string[], index: number, delta: -1 | 1): string[] {
    const target = index + delta;
    if (target < 0 || target >= ids.length) return ids;
    const copy = [...ids];
    const item = copy[index];
    const swap = copy[target];
    if (item === undefined || swap === undefined) return ids;
    copy[index] = swap;
    copy[target] = item;
    return copy;
}

export interface ClimateActivityItem {
    id: string;
    timestamp: string;
    resourceId: string | null;
    thermostatName: string;
    actor: string;
    sourceKind: "person" | "schedule" | "wall";
    direction: "up" | "down" | "neutral";
    title: string;
    deltaLabel: string | null;
    detail: string;
}

export function formatModeLabel(mode: string): string {
    const m = mode.toLowerCase();
    if (m === "heat") return "Heat";
    if (m === "cool") return "Cool";
    if (m === "auto") return "Auto";
    if (m === "off") return "Off";
    return mode.charAt(0).toUpperCase() + mode.slice(1);
}

export function buildClimateActivityFeed(
    events: DomainEvent[],
    resourcesById: Map<string, Resource>,
): ClimateActivityItem[] {
    const thermostatIds = new Set<string>();
    for (const r of resourcesById.values()) {
        if ((r.kind as string) === "thermostat") thermostatIds.add(r.id);
    }

    // Walk chronologically (oldest -> newest) so we can compute exact temperature deltas
    const chronological = [...events].sort((a, b) => Date.parse(a.timestamp) - Date.parse(b.timestamp));
    const lastTargetByRes = new Map<string, number>();
    const lastModeByRes = new Map<string, string>();
    const lastCommandTsByRes = new Map<string, number>();
    const feed: ClimateActivityItem[] = [];

    for (const ev of chronological) {
        const payload = (ev.payload ?? {}) as Record<string, unknown>;
        const resId = ev.resource_id ?? null;
        const res = resId ? resourcesById.get(resId) : undefined;
        const tName =
            res?.name ??
            (typeof payload.resource_name === "string" && payload.resource_name
                ? payload.resource_name
                : "Thermostat");
        const evTs = Date.parse(ev.timestamp);

        if (ev.event_type === "command.completed") {
            const cmd = typeof payload.command_name === "string" ? payload.command_name : "";
            if (!cmd.startsWith("climate.")) continue;

            const input = (payload.input ?? {}) as Record<string, unknown>;
            const rawActor =
                typeof payload.actor_label === "string" && payload.actor_label.trim()
                    ? payload.actor_label.trim()
                    : ev.source.replace(/^user:/, "");
            const isAutomation =
                rawActor.toLowerCase().startsWith("automation") ||
                rawActor.toLowerCase() === "system" ||
                rawActor.toLowerCase() === "scheduler";
            const actor = isAutomation ? "Schedule" : rawActor;
            const sourceKind: ClimateActivityItem["sourceKind"] = isAutomation ? "schedule" : "person";

            if (resId && Number.isFinite(evTs)) {
                lastCommandTsByRes.set(resId, evTs);
            }

            if (cmd === "climate.set_target_temperature") {
                const nextTarget = asNum(input.target_temp_f);
                const heatF = asNum(input.heat_setpoint_f);
                const coolF = asNum(input.cool_setpoint_f);
                const modeIn = asStr(input.mode);

                if (nextTarget !== null) {
                    const rounded = Math.round(nextTarget);
                    const prev = resId ? lastTargetByRes.get(resId) : undefined;
                    if (resId) lastTargetByRes.set(resId, rounded);
                    if (modeIn && resId) lastModeByRes.set(resId, modeIn.toLowerCase());

                    const diff = prev !== undefined ? rounded - prev : null;
                    const direction: ClimateActivityItem["direction"] =
                        diff !== null && diff > 0 ? "up" : diff !== null && diff < 0 ? "down" : "neutral";
                    const verb = direction === "up" ? "raised" : direction === "down" ? "lowered" : "set";
                    const deltaLabel =
                        diff !== null && diff !== 0
                            ? `${diff > 0 ? `+${diff}°` : `−${Math.abs(diff)}°`}`
                            : null;
                    const detailParts = [
                        prev !== undefined && prev !== rounded ? `${prev}° → ${rounded}°F` : `${rounded}°F`,
                        modeIn ? formatModeLabel(modeIn) : null,
                    ].filter(Boolean);

                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor,
                        sourceKind,
                        direction,
                        title: `${actor} ${verb} ${tName} to ${rounded}°F`,
                        deltaLabel,
                        detail: detailParts.join(" · "),
                    });
                } else if (heatF !== null || coolF !== null) {
                    const range =
                        heatF !== null && coolF !== null
                            ? `${Math.round(heatF)}°–${Math.round(coolF)}°F`
                            : heatF !== null
                              ? `Heat ${Math.round(heatF)}°F`
                              : `Cool ${Math.round(coolF ?? 74)}°F`;
                    if (modeIn && resId) lastModeByRes.set(resId, modeIn.toLowerCase());
                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor,
                        sourceKind,
                        direction: "neutral",
                        title: `${actor} set ${tName} to ${range}`,
                        deltaLabel: null,
                        detail: modeIn ? `Mode: ${formatModeLabel(modeIn)}` : "Comfort range updated",
                    });
                }
            } else if (cmd === "climate.set_mode") {
                const modeIn = asStr(input.mode) ?? "heat";
                if (resId) lastModeByRes.set(resId, modeIn.toLowerCase());
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} switched ${tName} to ${formatModeLabel(modeIn)}`,
                    deltaLabel: null,
                    detail: "HVAC mode changed",
                });
            } else if (cmd === "climate.set_comfort_mode") {
                const cm = asStr(input.comfort_mode) ?? "home";
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} set ${tName} comfort to ${formatModeLabel(cm)}`,
                    deltaLabel: null,
                    detail: "Ecobee native comfort mode",
                });
            } else if (cmd === "climate.resume_schedule") {
                feed.push({
                    id: ev.id,
                    timestamp: ev.timestamp,
                    resourceId: resId,
                    thermostatName: tName,
                    actor,
                    sourceKind,
                    direction: "neutral",
                    title: `${actor} resumed Ecobee schedule on ${tName}`,
                    deltaLabel: null,
                    detail: "Hold cleared",
                });
            }
            continue;
        }

        if (ev.event_type === "climate.updated" && resId && thermostatIds.has(resId)) {
            const patch =
                payload.state_patch && typeof payload.state_patch === "object"
                    ? (payload.state_patch as Record<string, unknown>)
                    : payload;
            const nextTarget = asNum(patch.target_temp_f ?? payload.target_temp_f);
            const nextMode = (asStr(patch.mode) ?? asStr(payload.mode))?.toLowerCase() ?? null;
            const prevTarget = lastTargetByRes.get(resId);
            const prevMode = lastModeByRes.get(resId);
            const recentCmdTs = lastCommandTsByRes.get(resId);
            const causedBySentinel =
                recentCmdTs !== undefined && Number.isFinite(evTs) && Math.abs(evTs - recentCmdTs) < 25_000;

            if (nextTarget !== null) {
                const rounded = Math.round(nextTarget);
                if (prevTarget !== undefined && rounded !== prevTarget && !causedBySentinel) {
                    const diff = rounded - prevTarget;
                    feed.push({
                        id: ev.id,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor: "Ecobee / Wall",
                        sourceKind: "wall",
                        direction: diff > 0 ? "up" : "down",
                        title: `${tName} ${diff > 0 ? "raised" : "lowered"} to ${rounded}°F`,
                        deltaLabel: `${diff > 0 ? `+${diff}°` : `−${Math.abs(diff)}°`}`,
                        detail: `${prevTarget}° → ${rounded}°F · Changed on wall or Apple Home`,
                    });
                }
                lastTargetByRes.set(resId, rounded);
            }

            if (nextMode) {
                if (prevMode !== undefined && nextMode !== prevMode && !causedBySentinel) {
                    feed.push({
                        id: `${ev.id}-mode`,
                        timestamp: ev.timestamp,
                        resourceId: resId,
                        thermostatName: tName,
                        actor: "Ecobee / Wall",
                        sourceKind: "wall",
                        direction: "neutral",
                        title: `${tName} switched to ${formatModeLabel(nextMode)}`,
                        deltaLabel: null,
                        detail: `${formatModeLabel(prevMode)} → ${formatModeLabel(nextMode)} · Wall or Apple Home`,
                    });
                }
                lastModeByRes.set(resId, nextMode);
            }
        }
    }

    return feed.reverse();
}
