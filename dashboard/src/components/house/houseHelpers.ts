import type { AutomationDefinition, HouseAsset, HouseMaintenanceTask, Resource } from "../../api/client";

/**
 * Turn raw snake_case or dotted spec keys (e.g. `bus_rating_amps`, `aux_heat_kw`)
 * into clean, readable labels (`Bus Rating (Amps)`, `Aux Heat (kW)`).
 */
export function formatSpecKey(raw: string): string {
    const cleaned = raw.trim().replace(/[._-]+/g, " ");
    if (!cleaned) return raw;
    const upperTokens = new Set([
        "ac",
        "dc",
        "kw",
        "kva",
        "btu",
        "gpm",
        "psi",
        "rpm",
        "hz",
        "ip",
        "mac",
        "poe",
        "hvac",
        "uv",
        "ph",
        "afci",
        "gfci",
        "led",
        "ups",
    ]);
    return cleaned
        .split(/\s+/)
        .map((word) => {
            const lower = word.toLowerCase();
            if (upperTokens.has(lower)) return lower.toUpperCase();
            return lower.charAt(0).toUpperCase() + lower.slice(1);
        })
        .join(" ");
}

export interface AssetTaskSummary {
    total: number;
    overdue: number;
    dueSoon: number;
    nextDueAt: string | null;
}

export function summarizeTasksByAsset(
    tasks: HouseMaintenanceTask[],
    nowMs: number,
): Map<string, AssetTaskSummary> {
    const map = new Map<string, AssetTaskSummary>();
    for (const task of tasks) {
        if (task.status === "paused" || task.status === "archived") continue;
        const entry = map.get(task.asset_id) ?? {
            total: 0,
            overdue: 0,
            dueSoon: 0,
            nextDueAt: null,
        };
        entry.total += 1;
        if (task.next_due_at) {
            const ts = Date.parse(task.next_due_at);
            if (Number.isFinite(ts)) {
                const diffDays = Math.ceil((ts - nowMs) / 86_400_000);
                if (diffDays < 0) entry.overdue += 1;
                else if (diffDays <= 14) entry.dueSoon += 1;
                if (!entry.nextDueAt || ts < Date.parse(entry.nextDueAt)) {
                    entry.nextDueAt = task.next_due_at;
                }
            }
        }
        map.set(task.asset_id, entry);
    }
    return map;
}

/**
 * Find Sentinel automations that target or reference a specific HouseAsset
 * (either via its `linked_resource_id`, asset id, or name/model tokens).
 */
export function matchAutomationsForAsset(
    asset: HouseAsset,
    automations: AutomationDefinition[],
    linkedResource?: Resource | null,
): AutomationDefinition[] {
    if (automations.length === 0) return [];
    const resourceId = asset.linked_resource_id ?? linkedResource?.id ?? null;
    const needles = [
        asset.name.trim().toLowerCase(),
        linkedResource?.name?.trim().toLowerCase() ?? "",
    ].filter((s) => s.length >= 4);

    return automations.filter((rule) => {
        const serialized = JSON.stringify({
            triggers: rule.triggers,
            conditions: rule.conditions,
            actions: rule.actions,
        }).toLowerCase();

        if (resourceId && serialized.includes(resourceId.toLowerCase())) {
            return true;
        }
        if (serialized.includes(asset.id.toLowerCase())) {
            return true;
        }
        const metaText = `${rule.name} ${rule.description ?? ""}`.toLowerCase();
        return needles.some((needle) => metaText.includes(needle));
    });
}

export function summarizeAutomationTrigger(rule: AutomationDefinition): string {
    const first = rule.triggers[0] as Record<string, unknown> | undefined;
    if (!first) return "Manual trigger";
    const kind = String(first.kind ?? first.type ?? "event");
    if (kind === "schedule" || kind === "cron") {
        return typeof first.cron === "string" ? `Schedule · ${first.cron}` : "Scheduled";
    }
    if (kind === "state_change" || kind === "resource_state") return "Device state change";
    if (kind === "event") return "Home event";
    if (kind === "sun" || kind === "solar") return "Sunrise / Sunset";
    return kind.replaceAll("_", " ");
}
