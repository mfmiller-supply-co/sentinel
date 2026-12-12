import { Handle, Position, type NodeProps, type NodeTypes } from "@xyflow/react";
import {
    Activity,
    Clock,
    Filter,
    Gauge,
    Hourglass,
    Lightbulb,
    Radio,
    Sparkles,
    Terminal,
    Thermometer,
    Zap,
} from "lucide-react";
import type { SentinelFlowNode } from "./flowModel";

const HANDLE_BASE = "!h-3 !w-3 !border-2 !border-[var(--bg-canvas)] transition-transform hover:!scale-125";

function TriggerFlowNode({ data, selected }: NodeProps<SentinelFlowNode>) {
    if (data.role !== "trigger") return null;
    const isSched = data.trigger.type === "schedule";
    const isState = data.trigger.type === "state_transition";
    const Icon = isSched ? Clock : isState ? Activity : Radio;
    const accent = isSched ? "var(--status-warn)" : isState ? "var(--status-ok)" : "var(--status-info)";

    return (
        <div
            className={`group relative w-[248px] rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-3 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--status-warn)]/60" : "hover:border-[var(--border-strong)]"
            }`}
            style={{ borderColor: selected ? accent : "var(--border-subtle)" }}
        >
            <div
                className="absolute inset-y-3 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />
            <div className="flex items-start gap-2.5 pl-1.5">
                <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                    style={{
                        borderColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                        backgroundColor: `color-mix(in srgb, ${accent} 14%, transparent)`,
                        color: accent,
                    }}
                >
                    <Icon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                        <span
                            className="text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{ color: accent }}
                        >
                            {data.badge}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            When
                        </span>
                    </div>
                    <div className="mt-0.5 truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {data.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-muted)]">
                        {data.subtitle}
                    </div>
                </div>
            </div>
            <Handle
                type="source"
                position={Position.Right}
                className={`${HANDLE_BASE} !bg-[var(--status-warn)]`}
            />
        </div>
    );
}

function ConditionFlowNode({ data, selected }: NodeProps<SentinelFlowNode>) {
    if (data.role !== "condition") return null;
    const isTime = data.condition.type === "time_window";
    const isCompare = data.condition.type === "resource_state_compare";
    const Icon = isTime ? Clock : isCompare ? Gauge : Filter;
    const accent = isTime ? "var(--chart-4)" : "var(--syntax-keyword)";

    return (
        <div
            className={`group relative w-[248px] rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-3 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--chart-4)]/60" : "hover:border-[var(--border-strong)]"
            }`}
            style={{ borderColor: selected ? accent : "var(--border-subtle)" }}
        >
            <div
                className="absolute inset-y-3 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />
            <Handle
                type="target"
                position={Position.Left}
                className={`${HANDLE_BASE} !bg-[var(--chart-4)]`}
            />
            <div className="flex items-start gap-2.5 pl-1.5">
                <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                    style={{
                        borderColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                        backgroundColor: `color-mix(in srgb, ${accent} 14%, transparent)`,
                        color: accent,
                    }}
                >
                    <Icon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                        <span
                            className="text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{ color: accent }}
                        >
                            {data.badge}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 text-[9px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                            Only If
                        </span>
                    </div>
                    <div className="mt-0.5 truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {data.title}
                    </div>
                    <div className="mt-0.5 truncate font-mono text-[11px] text-[var(--text-secondary)]">
                        {data.subtitle}
                    </div>
                </div>
            </div>
            <Handle
                type="source"
                position={Position.Right}
                className={`${HANDLE_BASE} !bg-[var(--chart-4)]`}
            />
        </div>
    );
}

function ActionFlowNode({ data, selected }: NodeProps<SentinelFlowNode>) {
    if (data.role !== "action") return null;
    const isDelay = data.action.type === "delay";
    const cmd = data.action.type === "invoke_command" ? data.action.command_name : "";
    const isClimate = cmd.startsWith("climate.");
    const isScene = cmd === "scene.activate";
    const isLight = cmd.startsWith("light.") || cmd === "switch.set_state";

    const Icon = isDelay
        ? Hourglass
        : isClimate
          ? Thermometer
          : isScene
            ? Sparkles
            : isLight
              ? Lightbulb
              : cmd
                ? Terminal
                : Zap;

    const accent = isDelay
        ? "var(--text-muted)"
        : isClimate
          ? "var(--accent)"
          : isScene
            ? "var(--chart-4)"
            : isLight
              ? "var(--status-warn)"
              : "var(--chart-6)";

    return (
        <div
            className={`group relative w-[248px] rounded-2xl border bg-[var(--bg-surface)] px-3.5 py-3 shadow-[var(--shadow-md)] transition-all ${
                selected ? "ring-2 ring-[var(--accent)]/60" : "hover:border-[var(--border-strong)]"
            }`}
            style={{ borderColor: selected ? accent : "var(--border-subtle)" }}
        >
            <div
                className="absolute inset-y-3 left-0 w-1 rounded-r-full"
                style={{ backgroundColor: accent }}
            />
            <Handle type="target" position={Position.Left} className={`${HANDLE_BASE} !bg-[var(--accent)]`} />
            <div className="flex items-start gap-2.5 pl-1.5">
                <div
                    className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                    style={{
                        borderColor: `color-mix(in srgb, ${accent} 32%, transparent)`,
                        backgroundColor: `color-mix(in srgb, ${accent} 14%, transparent)`,
                        color: accent,
                    }}
                >
                    <Icon className="h-4.5 w-4.5" />
                </div>
                <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-1.5">
                        <span
                            className="text-[10px] font-bold uppercase tracking-[0.12em]"
                            style={{ color: accent }}
                        >
                            {data.badge}
                        </span>
                        <span className="rounded-full bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[9.5px] font-semibold text-[var(--text-muted)]">
                            Step {data.stepIndex}
                        </span>
                    </div>
                    <div className="mt-0.5 truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {data.title}
                    </div>
                    <div className="mt-0.5 truncate text-[11px] text-[var(--text-secondary)]">
                        {data.subtitle}
                    </div>
                </div>
            </div>
            <Handle
                type="source"
                position={Position.Right}
                className={`${HANDLE_BASE} !bg-[var(--accent)]`}
            />
        </div>
    );
}

export const SENTINEL_FLOW_NODE_TYPES: NodeTypes = {
    trigger: TriggerFlowNode,
    condition: ConditionFlowNode,
    action: ActionFlowNode,
};
