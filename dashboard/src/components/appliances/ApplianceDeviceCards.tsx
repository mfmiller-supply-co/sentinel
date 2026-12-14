import { Link } from "@tanstack/react-router";
import {
    Battery,
    ChevronRight,
    Droplets,
    Fan,
    Minus,
    Moon,
    Pause,
    Play,
    PlugZap,
    Plus,
    Square,
    Timer,
    UserCheck,
    WashingMachine,
    Zap,
} from "lucide-react";
import type { CommandRequest, HouseholdMemberSummary, Resource } from "../../api/client";
import { AssignedMembersPills, readAssignedUserIds } from "../DeviceAssignmentEditor";
import { HatchControlPanel } from "../HatchControlPanel";
import { Badge, Button, IosSwitch } from "../ui";
import { asBool, asNum, asState, asStr, formatDuration, isRunningState } from "./applianceHelpers";

function hasCap(r: Resource, cap: string): boolean {
    return r.capabilities.some((c) => (c.kind as string) === cap);
}

export type ApplianceCommandFn = (req: Partial<CommandRequest> & { command_name: string }) => void;

interface SmartPlugsSectionProps {
    outlets: Resource[];
    pendingCmdId: string | null;
    cmdPending: boolean;
    onCommand: ApplianceCommandFn;
}

export function SmartPlugsSection({ outlets, pendingCmdId, cmdPending, onCommand }: SmartPlugsSectionProps) {
    if (outlets.length === 0) return null;

    return (
        <section className="space-y-3">
            <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                Smart Plugs
            </h2>
            <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 lg:grid-cols-3">
                {outlets.map((o) => {
                    const st = asState(o);
                    const isOn = asBool(st.on) ?? false;
                    const reachable = o.health !== "unreachable";
                    const hasEnergy = hasCap(o, "energy_monitoring");
                    const watts = asNum(st.power_w) ?? asNum(st.power_watts);
                    const energyKwh = asNum(st.energy_kwh);
                    const busy = pendingCmdId === o.id && cmdPending;

                    return (
                        <div
                            key={o.id}
                            className={`sentinel-surface-card flex items-center justify-between gap-3 rounded-[22px] p-4 transition-all ${
                                !reachable
                                    ? "opacity-70"
                                    : isOn
                                      ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/25"
                                      : ""
                            }`}
                        >
                            <Link
                                to="/resources/$resourceId"
                                params={{ resourceId: o.id }}
                                className="group/plug flex min-w-0 flex-1 items-center gap-3"
                            >
                                <div
                                    className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                                        isOn
                                            ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                            : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                    }`}
                                >
                                    <PlugZap className="h-5 w-5" />
                                </div>
                                <div className="min-w-0">
                                    <div className="flex items-center gap-1">
                                        <span className="truncate text-[15px] font-semibold tracking-tight text-[var(--text-primary)] group-hover/plug:text-[var(--accent)]">
                                            {o.name}
                                        </span>
                                        <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                                    </div>
                                    <div className="mt-0.5 flex items-center gap-1.5 text-[12.5px] text-[var(--text-muted)]">
                                        {!reachable ? (
                                            <span className="text-[var(--status-warn)]">Offline</span>
                                        ) : (hasEnergy || watts !== null) && watts !== null && isOn ? (
                                            <span className="inline-flex items-center gap-1 font-mono tabular-nums text-[var(--accent)]">
                                                <Zap className="h-3 w-3" />
                                                {watts.toFixed(1)} W
                                                {energyKwh !== null ? ` · ${energyKwh.toFixed(2)} kWh` : ""}
                                            </span>
                                        ) : (
                                            <span>{isOn ? "On" : "Off"}</span>
                                        )}
                                    </div>
                                </div>
                            </Link>

                            <IosSwitch
                                checked={isOn}
                                disabled={busy || !reachable}
                                ariaLabel={`Toggle ${o.name}`}
                                onChange={(next) =>
                                    onCommand({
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
        </section>
    );
}

interface AppliancesSectionProps {
    appliances: Resource[];
    householdMembers: HouseholdMemberSummary[];
    pendingCmdId: string | null;
    cmdPending: boolean;
    onCommand: ApplianceCommandFn;
    onAssignDevice: (resource: Resource) => void;
}

export function AppliancesSection({
    appliances,
    householdMembers,
    pendingCmdId,
    cmdPending,
    onCommand,
    onAssignDevice,
}: AppliancesSectionProps) {
    if (appliances.length === 0) return null;

    return (
        <section className="space-y-3">
            <h2 className="px-1 text-[13px] font-semibold tracking-tight text-[var(--text-muted)]">
                Appliances
            </h2>
            <div className="grid grid-cols-1 gap-3.5 md:grid-cols-2">
                {appliances.map((a) => {
                    const st = asState(a);
                    const opState = asStr(st.operation_state) ?? "ready";
                    const program = asStr(st.program_name);
                    const appType = asStr(st.appliance_type);
                    const progress = asNum(st.progress_pct);
                    const remSecs = asNum(st.remaining_seconds);
                    const doorOpen = asBool(st.door_open) ?? false;
                    const fridgeTemp = asNum(st.fridge_temp);
                    const freezerTemp = asNum(st.freezer_temp);
                    const fanPct = asNum(st.percentage);
                    const presetMode = asStr(st.preset_mode);
                    const presetModes = Array.isArray(st.preset_modes)
                        ? st.preset_modes.filter((m): m is string => typeof m === "string")
                        : [];
                    const targetHumidity = asNum(st.target_humidity);
                    const currentHumidity = asNum(st.current_humidity);
                    const minHumidity = asNum(st.min_humidity) ?? 30;
                    const maxHumidity = asNum(st.max_humidity) ?? 80;
                    const isFanLike = appType === "air_purifier" || appType === "fan";
                    const isHumidifierLike = appType === "dehumidifier" || appType === "humidifier";
                    const isSoundMachine = hasCap(a, "sound_machine") || appType === "sound_machine";
                    const isSwitchable = hasCap(a, "switchable");
                    const hasEnergy = hasCap(a, "energy_monitoring");
                    const powerW = asNum(st.power_w) ?? asNum(st.power_watts);
                    const energyKwh = asNum(st.energy_kwh);
                    const soundVolume = asNum(st.volume) ?? 0;
                    const soundName = asStr(st.sound_name) ?? "Off";
                    const deviceBattery = asNum(st.battery_pct) ?? asNum(st.battery_level);
                    const isOn = asBool(st.on) ?? isRunningState(opState);
                    const running =
                        isFanLike || isHumidifierLike || isSoundMachine || isSwitchable
                            ? isOn
                            : isRunningState(opState);
                    const busy = pendingCmdId === a.id && cmdPending;

                    const statusLine = isSoundMachine
                        ? isOn
                            ? program || `${soundName} · ${Math.round(soundVolume)}%`
                            : "Standby"
                        : isFanLike
                          ? isOn
                              ? [
                                    presetMode
                                        ? `${presetMode.charAt(0).toUpperCase()}${presetMode.slice(1)}`
                                        : null,
                                    fanPct !== null ? `${Math.round(fanPct)}%` : null,
                                ]
                                    .filter(Boolean)
                                    .join(" · ") || "Running"
                              : "Off"
                          : isHumidifierLike
                            ? [
                                  currentHumidity !== null ? `${currentHumidity}% RH` : null,
                                  isOn ? "Running" : "Off",
                              ]
                                  .filter(Boolean)
                                  .join(" · ")
                            : [program, opState].filter(Boolean).join(" · ");

                    return (
                        <div
                            key={a.id}
                            className={`sentinel-surface-card flex flex-col justify-between rounded-[22px] p-4 transition-all ${
                                running ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/20" : ""
                            }`}
                        >
                            <div>
                                <div className="flex items-center justify-between gap-3">
                                    <Link
                                        to="/resources/$resourceId"
                                        params={{ resourceId: a.id }}
                                        className="group/app flex min-w-0 flex-1 items-center gap-3"
                                    >
                                        <div
                                            className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                                                running
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            {isSoundMachine ? (
                                                <Moon className="h-5 w-5" />
                                            ) : isFanLike ? (
                                                <Fan className="h-5 w-5" />
                                            ) : isHumidifierLike ? (
                                                <Droplets className="h-5 w-5" />
                                            ) : (
                                                <WashingMachine className="h-5 w-5" />
                                            )}
                                        </div>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1">
                                                <span className="truncate text-[15.5px] font-semibold tracking-tight text-[var(--text-primary)] group-hover/app:text-[var(--accent)]">
                                                    {a.name}
                                                </span>
                                                <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)] opacity-60" />
                                            </div>
                                            <div className="mt-0.5 truncate text-[12.5px] text-[var(--text-muted)]">
                                                {statusLine}
                                            </div>
                                            <div className="mt-1">
                                                <AssignedMembersPills
                                                    resource={a}
                                                    members={householdMembers}
                                                />
                                            </div>
                                        </div>
                                    </Link>

                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {deviceBattery !== null && (
                                            <Badge tone="neutral">
                                                <Battery className="mr-1 inline h-3 w-3" />
                                                <span className="tabular-nums">
                                                    {Math.round(deviceBattery)}%
                                                </span>
                                            </Badge>
                                        )}
                                        <button
                                            type="button"
                                            onClick={() => onAssignDevice(a)}
                                            title={`Assign ${a.name} to a family member`}
                                            aria-label={`Assign ${a.name} to a family member`}
                                            className={`flex h-8 w-8 cursor-pointer items-center justify-center rounded-xl border transition ${
                                                readAssignedUserIds(a).length > 0
                                                    ? "border-[var(--accent)]/45 bg-[var(--accent-soft)]/50 text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-muted)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <UserCheck className="h-3.5 w-3.5" />
                                        </button>
                                        {doorOpen && <Badge tone="warn">Door Open</Badge>}
                                        {isFanLike || isHumidifierLike || isSoundMachine || isSwitchable ? (
                                            <IosSwitch
                                                checked={isOn}
                                                disabled={busy}
                                                ariaLabel={`Toggle ${a.name}`}
                                                onChange={(next) =>
                                                    onCommand({
                                                        command_name: "switch.set_state",
                                                        resource_id: a.id,
                                                        input: { on: next },
                                                    })
                                                }
                                            />
                                        ) : (
                                            <Badge tone={running ? "ok" : "neutral"}>{opState}</Badge>
                                        )}
                                    </div>
                                </div>

                                {isSoundMachine && (
                                    <HatchControlPanel
                                        state={st}
                                        busy={busy}
                                        onCommand={(command_name, input) =>
                                            onCommand({
                                                command_name,
                                                resource_id: a.id,
                                                input,
                                            })
                                        }
                                    />
                                )}

                                {isFanLike && (
                                    <div className="mt-4 space-y-2.5">
                                        <div className="grid grid-cols-4 gap-1.5 rounded-2xl bg-[var(--bg-subtle)]/80 p-1">
                                            {[25, 50, 75, 100].map((pct) => {
                                                const active =
                                                    isOn && fanPct !== null && Math.abs(fanPct - pct) <= 10;
                                                return (
                                                    <button
                                                        key={pct}
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() =>
                                                            onCommand({
                                                                command_name: "appliance.control",
                                                                resource_id: a.id,
                                                                input: {
                                                                    action: "set_percentage",
                                                                    percentage: pct,
                                                                },
                                                            })
                                                        }
                                                        className={`min-h-[36px] cursor-pointer rounded-xl font-mono text-[12px] font-semibold transition active:scale-[0.97] ${
                                                            active
                                                                ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-sm"
                                                                : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                        }`}
                                                    >
                                                        {pct}%
                                                    </button>
                                                );
                                            })}
                                        </div>
                                        {presetModes.length > 0 && (
                                            <div className="flex flex-wrap gap-1.5">
                                                {presetModes.map((pm) => (
                                                    <button
                                                        key={pm}
                                                        type="button"
                                                        disabled={busy}
                                                        onClick={() =>
                                                            onCommand({
                                                                command_name: "appliance.control",
                                                                resource_id: a.id,
                                                                input: {
                                                                    action: "set_preset_mode",
                                                                    mode: pm,
                                                                },
                                                            })
                                                        }
                                                        className={`min-h-[34px] cursor-pointer rounded-full px-3.5 text-[12px] font-semibold capitalize transition active:scale-[0.97] ${
                                                            presetMode === pm
                                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                                        }`}
                                                    >
                                                        {pm}
                                                    </button>
                                                ))}
                                            </div>
                                        )}
                                    </div>
                                )}

                                {isHumidifierLike && targetHumidity !== null && (
                                    <div className="mt-4 flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/75 px-3.5 py-2.5">
                                        <span className="text-[13px] font-medium text-[var(--text-secondary)]">
                                            Target Humidity
                                        </span>
                                        <div className="inline-flex items-center gap-2">
                                            <button
                                                type="button"
                                                disabled={busy}
                                                aria-label="Decrease target humidity"
                                                onClick={() =>
                                                    onCommand({
                                                        command_name: "appliance.control",
                                                        resource_id: a.id,
                                                        input: {
                                                            action: "set_humidity",
                                                            humidity: Math.max(
                                                                minHumidity,
                                                                targetHumidity - 5,
                                                            ),
                                                        },
                                                    })
                                                }
                                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition active:scale-95"
                                            >
                                                <Minus className="h-4 w-4" />
                                            </button>
                                            <span className="min-w-[46px] text-center font-mono text-[14px] font-semibold text-[var(--accent)]">
                                                {targetHumidity}%
                                            </span>
                                            <button
                                                type="button"
                                                disabled={busy}
                                                aria-label="Increase target humidity"
                                                onClick={() =>
                                                    onCommand({
                                                        command_name: "appliance.control",
                                                        resource_id: a.id,
                                                        input: {
                                                            action: "set_humidity",
                                                            humidity: Math.min(
                                                                maxHumidity,
                                                                targetHumidity + 5,
                                                            ),
                                                        },
                                                    })
                                                }
                                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-sm transition active:scale-95"
                                            >
                                                <Plus className="h-4 w-4" />
                                            </button>
                                        </div>
                                    </div>
                                )}

                                {progress !== null && (
                                    <div className="mt-4 space-y-1.5">
                                        <div className="flex items-center justify-between text-[12px] text-[var(--text-secondary)]">
                                            <span>{program ?? "Cycle"}</span>
                                            <span className="font-mono font-semibold text-[var(--text-primary)]">
                                                {progress}%
                                            </span>
                                        </div>
                                        <div className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                                            <div
                                                className="h-full rounded-full bg-[var(--accent)] transition-all duration-300"
                                                style={{
                                                    width: `${Math.min(100, Math.max(0, progress))}%`,
                                                }}
                                            />
                                        </div>
                                    </div>
                                )}

                                {(asBool(st.bucket_full) ||
                                    asBool(st.filter_needs_attention) ||
                                    asNum(st.pm25) !== null ||
                                    asNum(st.filter_usage_pct) !== null ||
                                    (hasEnergy && (powerW !== null || energyKwh !== null)) ||
                                    (remSecs !== null && remSecs > 0) ||
                                    fridgeTemp !== null ||
                                    freezerTemp !== null) && (
                                    <div className="mt-3 flex flex-wrap items-center gap-1.5">
                                        {hasEnergy && powerW !== null && (
                                            <Badge tone="accent" className="font-mono tabular-nums">
                                                <Zap className="h-3 w-3" />
                                                {powerW.toFixed(1)} W
                                            </Badge>
                                        )}
                                        {hasEnergy && energyKwh !== null && (
                                            <Badge tone="neutral" className="font-mono tabular-nums">
                                                {energyKwh.toFixed(2)} kWh
                                            </Badge>
                                        )}
                                        {asBool(st.bucket_full) && <Badge tone="warn">Bucket Full</Badge>}
                                        {asBool(st.filter_needs_attention) && (
                                            <Badge tone="warn">Check Filter</Badge>
                                        )}
                                        {asNum(st.pm25) !== null && (
                                            <Badge tone="info">PM2.5 {Math.round(asNum(st.pm25) ?? 0)}</Badge>
                                        )}
                                        {asNum(st.filter_usage_pct) !== null && (
                                            <Badge tone="neutral">
                                                Filter{" "}
                                                {Math.max(
                                                    0,
                                                    100 - Math.round(asNum(st.filter_usage_pct) ?? 0),
                                                )}
                                                %
                                            </Badge>
                                        )}
                                        {remSecs !== null && remSecs > 0 && (
                                            <Badge tone="accent">
                                                <Timer className="h-3 w-3" />
                                                {formatDuration(remSecs)} left
                                            </Badge>
                                        )}
                                        {fridgeTemp !== null && (
                                            <Badge tone="info">Fridge {fridgeTemp}°</Badge>
                                        )}
                                        {freezerTemp !== null && (
                                            <Badge tone="info">Freezer {freezerTemp}°</Badge>
                                        )}
                                    </div>
                                )}
                            </div>

                            {!isFanLike && !isHumidifierLike && (
                                <div className="mt-4 flex items-center gap-2 border-t border-[var(--border-subtle)]/60 pt-3">
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={busy}
                                        onClick={() =>
                                            onCommand({
                                                command_name: "appliance.control",
                                                resource_id: a.id,
                                                input: { action: running ? "pause" : "start" },
                                            })
                                        }
                                    >
                                        {running ? (
                                            <>
                                                <Pause className="h-3.5 w-3.5" />
                                                Pause
                                            </>
                                        ) : (
                                            <>
                                                <Play className="h-3.5 w-3.5" />
                                                Resume
                                            </>
                                        )}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        disabled={busy}
                                        onClick={() =>
                                            onCommand({
                                                command_name: "appliance.control",
                                                resource_id: a.id,
                                                input: { action: "stop" },
                                            })
                                        }
                                    >
                                        <Square className="h-3 w-3" />
                                        Stop
                                    </Button>
                                </div>
                            )}
                        </div>
                    );
                })}
            </div>
        </section>
    );
}
