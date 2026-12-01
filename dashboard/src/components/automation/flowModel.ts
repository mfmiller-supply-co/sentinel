import type { Edge, Node } from "@xyflow/react";
import type {
    AutomationCompareOp,
    AutomationCondition,
    AutomationDefinition,
    Resource,
} from "../../api/client";
import { buildSolarScheduleExpr, formatSolarLabel } from "../../utils/solar";
import { generateUuid } from "../../utils/uuid";

export type AutomationTrigger = AutomationDefinition["triggers"][number];
export type AutomationAction = AutomationDefinition["actions"][number];

export interface TriggerNodeData extends Record<string, unknown> {
    role: "trigger";
    trigger: AutomationTrigger;
    resourceName?: string;
    subtitle: string;
    title: string;
    badge: string;
}

export interface ConditionNodeData extends Record<string, unknown> {
    role: "condition";
    condition: AutomationCondition;
    resourceName?: string;
    subtitle: string;
    title: string;
    badge: string;
}

export interface ActionNodeData extends Record<string, unknown> {
    role: "action";
    action: AutomationAction;
    resourceName?: string;
    subtitle: string;
    title: string;
    badge: string;
    stepIndex: number;
}

export type FlowNodeData = TriggerNodeData | ConditionNodeData | ActionNodeData;
export type SentinelFlowNode = Node<FlowNodeData, "trigger" | "condition" | "action">;

export const WEEKDAY_KEYS = ["mon", "tue", "wed", "thu", "fri", "sat", "sun"] as const;
export const WEEKDAY_LABELS: Record<string, string> = {
    mon: "M",
    tue: "T",
    wed: "W",
    thu: "T",
    fri: "F",
    sat: "S",
    sun: "S",
};

export const COMMON_EVENT_PRESETS: Array<{ value: string; label: string; category: string }> = [
    { value: "motion.detected", label: "Camera Motion Detected", category: "Security" },
    { value: "person.detected", label: "Person Detected", category: "Security" },
    { value: "vehicle.detected", label: "Vehicle Detected", category: "Security" },
    { value: "doorbell.ring", label: "Doorbell Ring", category: "Security" },
    { value: "light.updated", label: "Light Changed", category: "Lighting" },
    { value: "light.unreachable", label: "Light Lost Power / Offline", category: "Lighting" },
    { value: "light.reachable", label: "Light Back Online", category: "Lighting" },
    { value: "thermostat.updated", label: "Thermostat Updated", category: "Climate" },
    { value: "sensor.updated", label: "Room Sensor Updated", category: "Climate" },
];

export const COMMON_STATE_FIELDS: Array<{ value: string; label: string; sample: unknown }> = [
    { value: "current_temp_f", label: "Temperature (°F)", sample: 72 },
    { value: "humidity_pct", label: "Humidity (%)", sample: 55 },
    { value: "target_temp_f", label: "Target Temp (°F)", sample: 70 },
    { value: "hvac_state", label: "HVAC Activity (heating/cooling/idle)", sample: "heating" },
    { value: "mode", label: "Thermostat Mode (heat/cool/auto/off)", sample: "heat" },
    { value: "on", label: "Power On (true/false)", sample: true },
    { value: "brightness", label: "Brightness (%)", sample: 50 },
    { value: "reachable", label: "Reachable (true/false)", sample: true },
    { value: "occupied", label: "Occupied (true/false)", sample: true },
    { value: "power_watts", label: "Power Draw (W)", sample: 100 },
];

export const COMPARE_OP_LABELS: Record<AutomationCompareOp, string> = {
    eq: "=",
    neq: "≠",
    gt: ">",
    gte: "≥",
    lt: "<",
    lte: "≤",
};

export function formatTime12h(hhmm: string): string {
    const parts = hhmm.split(":");
    const hRaw = Number(parts[0] ?? 0);
    const mRaw = Number(parts[1] ?? 0);
    if (!Number.isFinite(hRaw) || !Number.isFinite(mRaw)) return hhmm;
    const period = hRaw >= 12 ? "PM" : "AM";
    const h12 = hRaw % 12 === 0 ? 12 : hRaw % 12;
    return `${h12}:${String(mRaw).padStart(2, "0")} ${period}`;
}

export function parseLocalScheduleExpr(expr: string): {
    mode: "local" | "sunrise" | "sunset" | "every" | "daily_utc";
    hhmm: string;
    days: string[];
    everySecs: number;
    offsetMinutes: number;
} {
    const trimmed = expr.trim();
    const lower = trimmed.toLowerCase();
    if (lower.startsWith("sunrise") || lower.startsWith("sunset")) {
        const [mainPart = lower, daysPart] = lower.split("@");
        const mode: "sunrise" | "sunset" = mainPart.startsWith("sunrise") ? "sunrise" : "sunset";
        const rest = mainPart.slice(mode.length).replace(/m$/, "").trim();
        const offsetMinutes =
            rest.length > 0 && Number.isFinite(Number(rest))
                ? Math.max(-180, Math.min(180, Math.round(Number(rest))))
                : 0;
        const days = daysPart
            ? daysPart
                  .split(",")
                  .map((d) => d.trim().toLowerCase())
                  .filter((d) => d.length > 0)
            : [];
        return { mode, hhmm: "18:30", days, everySecs: 300, offsetMinutes };
    }
    if (trimmed.startsWith("local:")) {
        const rest = trimmed.slice(6);
        const [timePart, daysPart] = rest.split("@");
        const days = daysPart
            ? daysPart
                  .split(",")
                  .map((d) => d.trim().toLowerCase())
                  .filter((d) => d.length > 0)
            : [];
        return { mode: "local", hhmm: timePart?.trim() || "18:30", days, everySecs: 300, offsetMinutes: 0 };
    }
    if (trimmed.startsWith("every:")) {
        const secs = Number(trimmed.slice(6).replace(/s$/i, "")) || 300;
        return {
            mode: "every",
            hhmm: "18:30",
            days: [],
            everySecs: Math.max(15, secs),
            offsetMinutes: 0,
        };
    }
    if (trimmed.startsWith("daily:")) {
        return {
            mode: "daily_utc",
            hhmm: trimmed.slice(6).trim() || "22:00",
            days: [],
            everySecs: 300,
            offsetMinutes: 0,
        };
    }
    return { mode: "local", hhmm: "18:30", days: [], everySecs: 300, offsetMinutes: 0 };
}

export function buildLocalScheduleExpr(hhmm: string, days: string[]): string {
    if (days.length === 0 || days.length === 7) return `local:${hhmm}`;
    return `local:${hhmm}@${days.join(",")}`;
}

export { buildSolarScheduleExpr };

export function formatDelayMs(ms: number): string {
    if (ms >= 60_000 && ms % 60_000 === 0) {
        const mins = ms / 60_000;
        return mins === 1 ? "1 minute" : `${mins} minutes`;
    }
    if (ms >= 1000 && ms % 1000 === 0) {
        const secs = ms / 1000;
        return secs === 1 ? "1 second" : `${secs} seconds`;
    }
    return `${ms} ms`;
}

function findResourceName(resources: Resource[], id: string | null | undefined): string | undefined {
    if (!id) return undefined;
    return resources.find((r) => r.id === id)?.name;
}

export function describeTrigger(
    trigger: AutomationTrigger,
    resources: Resource[],
): { title: string; subtitle: string; badge: string; resourceName?: string } {
    if (trigger.type === "schedule") {
        const parsed = parseLocalScheduleExpr(trigger.expression);
        if (parsed.mode === "sunrise" || parsed.mode === "sunset") {
            const dayText =
                parsed.days.length === 0 || parsed.days.length === 7
                    ? "Every day"
                    : parsed.days.map((d) => d.slice(0, 1).toUpperCase() + d.slice(1, 3)).join(", ");
            return {
                title: formatSolarLabel(parsed.mode, parsed.offsetMinutes),
                subtitle: `${dayText} · Solar`,
                badge: "Solar",
            };
        }
        if (parsed.mode === "local") {
            const dayText =
                parsed.days.length === 0 || parsed.days.length === 7
                    ? "Every day"
                    : parsed.days.map((d) => d.slice(0, 1).toUpperCase() + d.slice(1, 3)).join(", ");
            return {
                title: formatTime12h(parsed.hhmm),
                subtitle: `${dayText} · Local time`,
                badge: "Schedule",
            };
        }
        if (parsed.mode === "every") {
            const mins =
                parsed.everySecs >= 60 ? `${Math.round(parsed.everySecs / 60)} min` : `${parsed.everySecs}s`;
            return {
                title: `Every ${mins}`,
                subtitle: trigger.expression,
                badge: "Interval",
            };
        }
        return {
            title: `${parsed.hhmm} UTC`,
            subtitle: "Daily UTC schedule",
            badge: "Schedule",
        };
    }
    if (trigger.type === "event") {
        const preset = COMMON_EVENT_PRESETS.find((p) => p.value === trigger.event_type);
        const rName = findResourceName(resources, trigger.resource_id);
        return {
            title: preset?.label ?? trigger.event_type,
            subtitle: rName ? `Source: ${rName}` : "Any matching device",
            badge: "Event",
            resourceName: rName,
        };
    }
    const rName = findResourceName(resources, trigger.resource_id);
    return {
        title: `${rName ?? "Device"} · ${trigger.field}`,
        subtitle: `Becomes ${JSON.stringify(trigger.to)}`,
        badge: "State Change",
        resourceName: rName,
    };
}

export function describeCondition(
    condition: AutomationCondition,
    resources: Resource[],
): { title: string; subtitle: string; badge: string; resourceName?: string } {
    if (condition.type === "time_window") {
        return {
            title: `${formatTime12h(condition.start_hhmm)} – ${formatTime12h(condition.end_hhmm)}`,
            subtitle: "Local active window",
            badge: "Time Gate",
        };
    }
    if (condition.type === "resource_state_compare") {
        const rName = findResourceName(resources, condition.resource_id);
        const opSym = COMPARE_OP_LABELS[condition.op] ?? condition.op;
        return {
            title: `${rName ?? "Resource"}`,
            subtitle: `${condition.field} ${opSym} ${String(condition.value)}`,
            badge: "Threshold",
            resourceName: rName,
        };
    }
    const rName = findResourceName(resources, condition.resource_id);
    return {
        title: `${rName ?? "Resource"}`,
        subtitle: `${condition.field} = ${JSON.stringify(condition.expected)}`,
        badge: "State Gate",
        resourceName: rName,
    };
}

export function describeAction(
    action: AutomationAction,
    resources: Resource[],
): { title: string; subtitle: string; badge: string; resourceName?: string } {
    if (action.type === "delay") {
        return {
            title: `Wait ${formatDelayMs(action.duration_ms)}`,
            subtitle: "Pause before next step",
            badge: "Delay",
        };
    }
    const res = action.resource_id ? resources.find((r) => r.id === action.resource_id) : undefined;
    const rName = res?.name ?? "System";
    const inp = (action.input ?? {}) as Record<string, unknown>;

    switch (action.command_name) {
        case "switch.set_state": {
            const on = inp.on === true;
            return {
                title: rName,
                subtitle: on ? "Turn On" : "Turn Off",
                badge: on ? "Power On" : "Power Off",
                resourceName: rName,
            };
        }
        case "light.set_brightness": {
            const b = typeof inp.brightness === "number" ? inp.brightness : 100;
            return {
                title: rName,
                subtitle: b > 0 ? `Dim to ${b}%` : "Turn Off (0%)",
                badge: "Brightness",
                resourceName: rName,
            };
        }
        case "light.set_color_temp": {
            const k = typeof inp.color_temp_k === "number" ? inp.color_temp_k : 2700;
            const b = typeof inp.brightness === "number" ? ` · ${inp.brightness}%` : "";
            return {
                title: rName,
                subtitle: `White ${k}K${b}`,
                badge: "White Temp",
                resourceName: rName,
            };
        }
        case "light.set_color": {
            const h = typeof inp.hue === "number" ? `${Math.round(inp.hue)}°` : "Color";
            const b = typeof inp.brightness === "number" ? ` · ${inp.brightness}%` : "";
            return {
                title: rName,
                subtitle: `Hue ${h}${b}`,
                badge: "Color",
                resourceName: rName,
            };
        }
        case "scene.activate": {
            const scenes =
                res && typeof res.state === "object" && res.state !== null
                    ? ((res.state as Record<string, unknown>).scenes as
                          | Array<{ id: string; name: string }>
                          | undefined)
                    : undefined;
            const scName = scenes?.find((s) => s.id === inp.scene_id)?.name;
            return {
                title: rName,
                subtitle: scName ? `Scene: ${scName}` : "Activate Scene",
                badge: "Hue Scene",
                resourceName: rName,
            };
        }
        case "climate.set_target_temperature": {
            const tf = typeof inp.target_temp_f === "number" ? inp.target_temp_f : 70;
            return {
                title: rName,
                subtitle: `Set Target ${tf}°F`,
                badge: "Climate",
                resourceName: rName,
            };
        }
        case "climate.set_mode": {
            const m = typeof inp.mode === "string" ? inp.mode.toUpperCase() : "AUTO";
            return {
                title: rName,
                subtitle: `HVAC Mode → ${m}`,
                badge: "Climate",
                resourceName: rName,
            };
        }
        default:
            return {
                title: rName,
                subtitle: action.command_name,
                badge: "Command",
                resourceName: rName,
            };
    }
}

export function automationToFlowGraph(
    def: AutomationDefinition,
    resources: Resource[],
): { nodes: SentinelFlowNode[]; edges: Edge[] } {
    const nodes: SentinelFlowNode[] = [];
    const edges: Edge[] = [];

    const triggerIds: string[] = [];
    const condIds: string[] = [];
    const actionIds: string[] = [];

    const ySpacing = 136;

    // 1. Trigger column (x = 40)
    def.triggers.forEach((trigger, idx) => {
        const id = `trig-${idx}-${generateUuid().slice(0, 6)}`;
        triggerIds.push(id);
        const desc = describeTrigger(trigger, resources);
        nodes.push({
            id,
            type: "trigger",
            position: { x: 40, y: 50 + idx * ySpacing },
            data: {
                role: "trigger",
                trigger,
                ...desc,
            },
        });
    });

    // 2. Condition column (x = 360)
    const hasConds = def.conditions.length > 0;
    def.conditions.forEach((condition, idx) => {
        const id = `cond-${idx}-${generateUuid().slice(0, 6)}`;
        condIds.push(id);
        const desc = describeCondition(condition, resources);
        nodes.push({
            id,
            type: "condition",
            position: { x: 360, y: 50 + idx * ySpacing },
            data: {
                role: "condition",
                condition,
                ...desc,
            },
        });
    });

    // 3. Action sequence (chained horizontally, wrapping neatly every 3 steps)
    const actionStartX = hasConds ? 680 : 380;
    def.actions.forEach((action, idx) => {
        const id = `act-${idx}-${generateUuid().slice(0, 6)}`;
        actionIds.push(id);
        const desc = describeAction(action, resources);
        const col = idx % 3;
        const row = Math.floor(idx / 3);
        nodes.push({
            id,
            type: "action",
            position: { x: actionStartX + col * 290, y: 50 + row * 150 },
            data: {
                role: "action",
                action,
                stepIndex: idx + 1,
                ...desc,
            },
        });
    });

    const edgeStyle = {
        stroke: def.enabled ? "rgba(56, 189, 248, 0.65)" : "rgba(148, 163, 184, 0.35)",
        strokeWidth: 2,
    };

    // Wire Triggers -> Conditions (or first Action)
    const firstActionId = actionIds[0];
    if (condIds.length > 0) {
        for (const tid of triggerIds) {
            for (const cid of condIds) {
                edges.push({
                    id: `e-${tid}-${cid}`,
                    source: tid,
                    target: cid,
                    type: "smoothstep",
                    animated: def.enabled,
                    style: edgeStyle,
                });
            }
        }
        if (firstActionId) {
            for (const cid of condIds) {
                edges.push({
                    id: `e-${cid}-${firstActionId}`,
                    source: cid,
                    target: firstActionId,
                    type: "smoothstep",
                    animated: def.enabled,
                    style: {
                        stroke: def.enabled ? "rgba(167, 139, 250, 0.72)" : "rgba(148, 163, 184, 0.35)",
                        strokeWidth: 2,
                    },
                });
            }
        }
    } else if (firstActionId) {
        for (const tid of triggerIds) {
            edges.push({
                id: `e-${tid}-${firstActionId}`,
                source: tid,
                target: firstActionId,
                type: "smoothstep",
                animated: def.enabled,
                style: edgeStyle,
            });
        }
    }

    // Wire sequential Action chain
    for (let i = 0; i < actionIds.length - 1; i++) {
        const src = actionIds[i];
        const dst = actionIds[i + 1];
        if (src && dst) {
            edges.push({
                id: `e-${src}-${dst}`,
                source: src,
                target: dst,
                type: "smoothstep",
                animated: def.enabled,
                style: {
                    stroke: def.enabled ? "rgba(34, 211, 238, 0.68)" : "rgba(148, 163, 184, 0.35)",
                    strokeWidth: 2,
                },
            });
        }
    }

    return { nodes, edges };
}

/**
 * Compiles the React Flow graph back into Sentinel's native Rust AutomationDefinition.
 * Action execution order follows outgoing edges between action nodes first, then X/Y position.
 */
export function flowGraphToAutomation(
    base: AutomationDefinition,
    nodes: SentinelFlowNode[],
    edges: Edge[],
): AutomationDefinition {
    const triggerNodes = nodes
        .filter((n): n is Node<TriggerNodeData, "trigger"> => n.data.role === "trigger")
        .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);

    const conditionNodes = nodes
        .filter((n): n is Node<ConditionNodeData, "condition"> => n.data.role === "condition")
        .sort((a, b) => a.position.y - b.position.y || a.position.x - b.position.x);

    const actionNodes = nodes.filter((n): n is Node<ActionNodeData, "action"> => n.data.role === "action");

    // Topologically sort actions along action->action edges, breaking ties by X then Y
    const actionIds = new Set(actionNodes.map((n) => n.id));
    const inDegree = new Map<string, number>();
    const adj = new Map<string, string[]>();
    for (const n of actionNodes) {
        inDegree.set(n.id, 0);
        adj.set(n.id, []);
    }
    for (const e of edges) {
        if (actionIds.has(e.source) && actionIds.has(e.target) && e.source !== e.target) {
            adj.get(e.source)?.push(e.target);
            inDegree.set(e.target, (inDegree.get(e.target) ?? 0) + 1);
        }
    }
    const byId = new Map(actionNodes.map((n) => [n.id, n]));
    const comparePos = (aId: string, bId: string) => {
        const a = byId.get(aId);
        const b = byId.get(bId);
        if (!a || !b) return 0;
        return a.position.x - b.position.x || a.position.y - b.position.y;
    };
    const queue = actionNodes
        .filter((n) => (inDegree.get(n.id) ?? 0) === 0)
        .map((n) => n.id)
        .sort(comparePos);
    const orderedActionIds: string[] = [];
    const visited = new Set<string>();
    while (queue.length > 0) {
        const cur = queue.shift();
        if (!cur || visited.has(cur)) continue;
        visited.add(cur);
        orderedActionIds.push(cur);
        for (const nxt of adj.get(cur) ?? []) {
            const nextDeg = (inDegree.get(nxt) ?? 1) - 1;
            inDegree.set(nxt, nextDeg);
            if (nextDeg <= 0 && !visited.has(nxt)) {
                queue.push(nxt);
                queue.sort(comparePos);
            }
        }
    }
    // Append any remaining actions (e.g. if user created a visual cycle) in spatial order
    for (const n of [...actionNodes].sort(
        (a, b) => a.position.x - b.position.x || a.position.y - b.position.y,
    )) {
        if (!visited.has(n.id)) orderedActionIds.push(n.id);
    }

    const actions = orderedActionIds
        .map((id) => byId.get(id)?.data.action)
        .filter((a): a is AutomationAction => Boolean(a));

    return {
        ...base,
        triggers: triggerNodes.map((n) => n.data.trigger),
        conditions: conditionNodes.map((n) => n.data.condition),
        actions,
        updated_at: new Date().toISOString(),
    };
}

export interface AutomationBlueprint {
    id: string;
    title: string;
    tagline: string;
    category: "Lighting" | "Security" | "Climate" | "Whole Home";
    build: () => AutomationDefinition;
}

export function buildBlueprintAutomations(resources: Resource[]): AutomationBlueprint[] {
    const cameras = resources.filter((r) => r.kind === "camera");
    const lightGroups = resources.filter((r) => (r.kind as string) === "light_group");
    const lights = resources.filter(
        (r) => (r.kind as string) === "light" || (r.kind as string) === "floodlight",
    );
    const thermostats = resources.filter((r) => (r.kind as string) === "thermostat");
    const tempSensors = resources.filter(
        (r) =>
            (r.kind as string) === "sensor" &&
            typeof r.state === "object" &&
            r.state !== null &&
            typeof (r.state as Record<string, unknown>).current_temp_f === "number",
    );

    const porchLight =
        lights.find((l) => l.name.toLowerCase().includes("porch")) ??
        lightGroups.find((g) => g.name.toLowerCase().includes("porch")) ??
        lights[0] ??
        lightGroups[0];

    const firstCam =
        cameras.find(
            (c) =>
                c.name.toLowerCase().includes("front") ||
                c.name.toLowerCase().includes("porch") ||
                c.name.toLowerCase().includes("door"),
        ) ?? cameras[0];

    const mainThermostat = thermostats.find((t) => t.name.toLowerCase().includes("main")) ?? thermostats[0];
    const masterSensor = tempSensors.find((s) => s.name.toLowerCase().includes("master")) ?? tempSensors[0];

    const porchGroup = lightGroups.find((g) => g.name.toLowerCase().includes("porch")) ?? lightGroups[0];
    const porchScenes =
        porchGroup && typeof porchGroup.state === "object" && porchGroup.state !== null
            ? ((porchGroup.state as Record<string, unknown>).scenes as
                  | Array<{ id: string; name: string }>
                  | undefined)
            : undefined;
    const warmScene =
        porchScenes?.find((s) =>
            ["unwind", "arise", "storybook", "nighttime"].includes(s.name.toLowerCase()),
        ) ?? porchScenes?.[0];

    const now = () => new Date().toISOString();

    return [
        {
            id: "bp-motion-welcome",
            title: "Motion Welcome Light",
            tagline: "Camera motion after sunset → Porch 100% → Wait 5m → Off",
            category: "Security",
            build: () => ({
                id: generateUuid(),
                name: "Motion Welcome Light",
                description:
                    "Illuminates exterior light on camera motion at night, then turns off after 5 minutes.",
                enabled: true,
                triggers: [
                    {
                        type: "event",
                        event_type: "motion.detected",
                        resource_id: firstCam?.id ?? null,
                    },
                ],
                conditions: [
                    {
                        type: "time_window",
                        start_hhmm: "18:00",
                        end_hhmm: "06:30",
                    },
                ],
                actions: [
                    {
                        type: "invoke_command",
                        command_name: "light.set_brightness",
                        resource_id: porchLight?.id ?? null,
                        input: { brightness: 100 },
                    },
                    {
                        type: "delay",
                        duration_ms: 300_000,
                    },
                    {
                        type: "invoke_command",
                        command_name: "switch.set_state",
                        resource_id: porchLight?.id ?? null,
                        input: { on: false },
                    },
                ],
                policy: {
                    max_concurrency: 1,
                    cooldown_seconds: 120,
                    debounce_seconds: 0,
                    max_chain_depth: 4,
                    on_failure: "continue",
                },
                created_at: now(),
                updated_at: now(),
            }),
        },
        {
            id: "bp-bedtime-shutdown",
            title: "Bedtime Whole-Home Shutdown",
            tagline: "11:00 PM daily → Lights off + Thermostats to 66°F",
            category: "Whole Home",
            build: () => {
                const actions: AutomationAction[] = [];
                const lightTargets = lightGroups.length > 0 ? lightGroups : lights.slice(0, 3);
                for (const lt of lightTargets) {
                    actions.push({
                        type: "invoke_command",
                        command_name: "switch.set_state",
                        resource_id: lt.id,
                        input: { on: false },
                    });
                }
                for (const th of thermostats) {
                    actions.push({
                        type: "invoke_command",
                        command_name: "climate.set_target_temperature",
                        resource_id: th.id,
                        input: { target_temp_f: 66 },
                    });
                }
                if (actions.length === 0) {
                    actions.push({
                        type: "invoke_command",
                        command_name: "switch.set_state",
                        resource_id: null,
                        input: { on: false },
                    });
                }
                return {
                    id: generateUuid(),
                    name: "Bedtime Whole-Home Shutdown",
                    description: "Turns off household lighting and sets overnight sleeping temperature.",
                    enabled: true,
                    triggers: [{ type: "schedule", expression: "local:23:00" }],
                    conditions: [],
                    actions,
                    policy: {
                        max_concurrency: 1,
                        cooldown_seconds: 60,
                        debounce_seconds: 0,
                        max_chain_depth: 4,
                        on_failure: "continue",
                    },
                    created_at: now(),
                    updated_at: now(),
                };
            },
        },
        {
            id: "bp-evening-ambience",
            title: "Sunset Ambience Scene",
            tagline: warmScene
                ? `6:30 PM daily → Activate "${warmScene.name}" on ${porchGroup?.name ?? "Porch"}`
                : "6:30 PM daily → Warm 2400K at 65%",
            category: "Lighting",
            build: () => ({
                id: generateUuid(),
                name: "Sunset Ambience",
                description: "Activates warm evening lighting automatically every night.",
                enabled: true,
                triggers: [{ type: "schedule", expression: "local:18:30" }],
                conditions: [],
                actions: [
                    warmScene && porchGroup
                        ? {
                              type: "invoke_command",
                              command_name: "scene.activate",
                              resource_id: porchGroup.id,
                              input: { scene_id: warmScene.id },
                          }
                        : {
                              type: "invoke_command",
                              command_name: "light.set_color_temp",
                              resource_id: porchLight?.id ?? null,
                              input: { color_temp_k: 2400, brightness: 65 },
                          },
                ],
                policy: {
                    max_concurrency: 1,
                    cooldown_seconds: 60,
                    debounce_seconds: 0,
                    max_chain_depth: 4,
                    on_failure: "stop",
                },
                created_at: now(),
                updated_at: now(),
            }),
        },
        {
            id: "bp-thermal-guard",
            title: "Room Sensor Thermal Guard",
            tagline: `Every 5m → If ${masterSensor?.name ?? "Room Sensor"} > 73°F → Cool to 69°F`,
            category: "Climate",
            build: () => ({
                id: generateUuid(),
                name: `${masterSensor?.name ?? "Bedroom"} Thermal Guard`,
                description:
                    "Automatically cools the zone whenever the remote Ecobee SmartSensor gets too warm.",
                enabled: true,
                triggers: [{ type: "schedule", expression: "every:300s" }],
                conditions: masterSensor
                    ? [
                          {
                              type: "resource_state_compare",
                              resource_id: masterSensor.id,
                              field: "current_temp_f",
                              op: "gt",
                              value: 73,
                          },
                      ]
                    : [],
                actions: [
                    {
                        type: "invoke_command",
                        command_name: "climate.set_target_temperature",
                        resource_id: mainThermostat?.id ?? null,
                        input: { target_temp_f: 69 },
                    },
                ],
                policy: {
                    max_concurrency: 1,
                    cooldown_seconds: 900,
                    debounce_seconds: 0,
                    max_chain_depth: 4,
                    on_failure: "stop",
                },
                created_at: now(),
                updated_at: now(),
            }),
        },
        {
            id: "bp-weekday-morning",
            title: "Weekday Morning Warmup",
            tagline: "6:45 AM Mon–Fri → Heat Main Floor 70°F + Porch Off",
            category: "Climate",
            build: () => ({
                id: generateUuid(),
                name: "Weekday Morning Warmup",
                description: "Warms the house before waking up on weekdays and turns off porch lighting.",
                enabled: true,
                triggers: [{ type: "schedule", expression: "local:06:45@mon,tue,wed,thu,fri" }],
                conditions: [],
                actions: [
                    {
                        type: "invoke_command",
                        command_name: "climate.set_target_temperature",
                        resource_id: mainThermostat?.id ?? null,
                        input: { target_temp_f: 70 },
                    },
                    ...(porchLight
                        ? [
                              {
                                  type: "invoke_command" as const,
                                  command_name: "switch.set_state",
                                  resource_id: porchLight.id,
                                  input: { on: false },
                              },
                          ]
                        : []),
                ],
                policy: {
                    max_concurrency: 1,
                    cooldown_seconds: 60,
                    debounce_seconds: 0,
                    max_chain_depth: 4,
                    on_failure: "continue",
                },
                created_at: now(),
                updated_at: now(),
            }),
        },
    ];
}
