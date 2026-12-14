import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import {
    AlertTriangle,
    Battery,
    Car,
    DoorClosed,
    DoorOpen,
    Droplets,
    Flame,
    Lock,
    Minus,
    Music2,
    Pause,
    Play,
    Plus,
    ShieldAlert,
    ShieldCheck,
    SkipBack,
    SkipForward,
    Square,
    Trash2,
    Unlock,
    Volume2,
    VolumeX,
    Warehouse,
    Zap,
} from "lucide-react";
import {
    api,
    SentinelApiError,
    type IntegrationDescriptor,
    type IntegrationInstance,
    type Resource,
} from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { SchemaConfigForm } from "./SchemaConfigForm";
import { Badge, Button, HapticTapButton } from "./ui";

function hasCap(r: Resource, cap: string): boolean {
    return r.capabilities.some((c) => (c.kind as string) === cap);
}

function asState(r: Resource): Record<string, unknown> {
    return typeof r.state === "object" && r.state !== null ? (r.state as Record<string, unknown>) : {};
}

function asNum(v: unknown): number | null {
    return typeof v === "number" && Number.isFinite(v) ? v : null;
}

function asBool(v: unknown): boolean | null {
    return typeof v === "boolean" ? v : null;
}

function asStr(v: unknown): string | null {
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
}

export interface SetupCardProps {
    descriptor?: IntegrationDescriptor | null;
    providerKey?: string;
    instance: IntegrationInstance | null;
    resourceCount: number;
    onConnected: () => void;
    onRestart: (id: string) => void;
    onDelete: (id: string) => void;
    restarting: boolean;
    deleting: boolean;
}

function ConnectedMiniBanner({
    instance,
    resourceCount,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: Omit<SetupCardProps, "onConnected"> & { instance: IntegrationInstance }) {
    const [confirmDelete, setConfirmDelete] = useState(false);
    return (
        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-3.5">
            <div className="flex items-center justify-between gap-2">
                <div className="min-w-0">
                    <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)]">
                        {instance.name}
                    </div>
                    <div className="text-[11px] text-[var(--text-muted)]">
                        {resourceCount} {resourceCount === 1 ? "device" : "devices"} synced ·{" "}
                        {instance.enabled ? String(instance.status || "active") : "paused"}
                    </div>
                </div>
                <Badge tone={instance.last_error ? "err" : "ok"}>
                    {instance.enabled ? "Connected" : "Paused"}
                </Badge>
            </div>
            {instance.last_error && (
                <div className="rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-2.5 py-1.5 text-[11px] text-[var(--status-err)]">
                    {instance.last_error}
                </div>
            )}
            <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={restarting}
                    onClick={() => onRestart(instance.id)}
                >
                    Sync Now
                </Button>
                {confirmDelete ? (
                    <div className="flex items-center gap-1.5">
                        <Button
                            size="sm"
                            variant="danger"
                            disabled={deleting}
                            onClick={() => onDelete(instance.id)}
                        >
                            Remove
                        </Button>
                        <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(false)}>
                            Cancel
                        </Button>
                    </div>
                ) : (
                    <Button size="sm" variant="ghost" onClick={() => setConfirmDelete(true)}>
                        <Trash2 className="h-3.5 w-3.5" /> Disconnect
                    </Button>
                )}
            </div>
        </div>
    );
}

export function SchemaHardwareSetupCard({
    descriptor: providedDescriptor,
    providerKey,
    instance,
    resourceCount,
    onConnected,
    onRestart,
    onDelete,
    restarting,
    deleting,
}: SetupCardProps) {
    const { data: descriptors = [] } = useQuery({
        queryKey: ["integration-descriptors"],
        queryFn: api.listIntegrationDescriptors,
        enabled: !providedDescriptor && Boolean(providerKey) && !instance,
    });

    if (instance) {
        return (
            <ConnectedMiniBanner
                instance={instance}
                resourceCount={resourceCount}
                onRestart={onRestart}
                onDelete={onDelete}
                restarting={restarting}
                deleting={deleting}
            />
        );
    }

    const descriptor =
        providedDescriptor ??
        (providerKey ? descriptors.find((d) => d.provider_key === providerKey) : undefined);

    if (!descriptor) {
        return (
            <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3 text-xs text-[var(--text-muted)]">
                Loading integration schema…
            </div>
        );
    }

    return (
        <div className="space-y-3">
            <div className="rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)]/25 p-3 text-xs text-[var(--text-secondary)]">
                {descriptor.description}
            </div>
            <SchemaConfigForm
                descriptor={descriptor}
                onConnected={(inst) => {
                    toast.ok(`Connected ${inst?.name ?? descriptor.display_name}`);
                    onConnected();
                }}
            />
        </div>
    );
}

// ── 5. Tactile Mobile Control Cards ──────────────────────────────────────────

export function LockControlCard({ resource, onRefresh }: { resource: Resource; onRefresh: () => void }) {
    const st = asState(resource);
    const isLocked = asBool(st.locked) ?? true;
    const battery = asNum(st.battery_pct);
    const autoLockSecs = asNum((resource.metadata as Record<string, unknown> | undefined)?.auto_lock_seconds);
    const [pendingConfirmToken, setPendingConfirmToken] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const runCmd = async (commandName: "lock.lock" | "lock.unlock", confirmationToken?: string) => {
        setBusy(true);
        try {
            await api.executeCommand({
                command_name: commandName,
                resource_id: resource.id,
                input: {},
                confirmation_token: confirmationToken,
            });
            setPendingConfirmToken(null);
            hapticTap("success");
            toast.ok(commandName === "lock.lock" ? `Locked ${resource.name}` : `Unlocked ${resource.name}`);
            onRefresh();
        } catch (err) {
            if (err instanceof SentinelApiError && err.confirmationToken) {
                setPendingConfirmToken(err.confirmationToken);
                hapticTap("medium");
            } else {
                hapticTap("error");
                toast.err(err instanceof Error ? err.message : "Lock command failed");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            className={`sentinel-surface-card space-y-3 rounded-[22px] border p-4 ${
                isLocked
                    ? "border-[var(--border-subtle)]"
                    : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/35"
            }`}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isLocked
                                ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                    >
                        {isLocked ? <Lock className="h-5 w-5" /> : <Unlock className="h-5 w-5" />}
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span
                                className={
                                    isLocked
                                        ? "font-semibold text-[var(--status-ok)]"
                                        : "font-semibold text-[var(--status-warn)]"
                                }
                            >
                                {isLocked ? "Locked" : "Unlocked"}
                            </span>
                            {battery !== null && (
                                <span className="inline-flex items-center gap-0.5 font-mono">
                                    · <Battery className="h-3 w-3" /> {Math.round(battery)}%
                                </span>
                            )}
                            {autoLockSecs !== null && autoLockSecs > 0 && (
                                <span>· Auto-lock {Math.round(autoLockSecs / 60)}m</span>
                            )}
                        </div>
                    </div>
                </div>
                <Badge tone={isLocked ? "ok" : "warn"}>{isLocked ? "Secured" : "Open"}</Badge>
            </div>

            {pendingConfirmToken ? (
                <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warn)]">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        Confirm unlock for {resource.name}?
                    </div>
                    <div className="flex gap-2">
                        <HapticTapButton
                            disabled={busy}
                            onClick={() => void runCmd("lock.unlock", pendingConfirmToken)}
                            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--status-warn)] text-xs font-bold text-[var(--accent-fg)] shadow-sm"
                        >
                            <Unlock className="h-3.5 w-3.5" /> Confirm Unlock
                        </HapticTapButton>
                        <Button size="sm" variant="ghost" onClick={() => setPendingConfirmToken(null)}>
                            Cancel
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("lock.lock")}
                        className={`flex h-11 items-center justify-center gap-1.5 rounded-xl text-xs font-bold transition ${
                            isLocked
                                ? "border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "bg-[var(--status-ok)] text-[var(--accent-fg)] shadow-sm"
                        }`}
                    >
                        <Lock className="h-3.5 w-3.5" /> Lock
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("lock.unlock")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <Unlock className="h-3.5 w-3.5" /> Unlock
                    </HapticTapButton>
                </div>
            )}
        </div>
    );
}

export function GarageDoorControlCard({
    resource,
    onRefresh,
}: {
    resource: Resource;
    onRefresh: () => void;
}) {
    const st = asState(resource);
    const doorState = asStr(st.door_state) ?? (asBool(st.is_open) ? "open" : "closed");
    const isOpen = asBool(st.is_open) ?? doorState.toLowerCase().includes("open");
    const obstruction = asBool(st.obstruction) ?? false;
    const [pendingConfirmToken, setPendingConfirmToken] = useState<string | null>(null);
    const [busy, setBusy] = useState(false);

    const runCmd = async (
        commandName: "garage.open" | "garage.close" | "garage.stop",
        confirmationToken?: string,
    ) => {
        setBusy(true);
        try {
            await api.executeCommand({
                command_name: commandName,
                resource_id: resource.id,
                input: {},
                confirmation_token: confirmationToken,
            });
            setPendingConfirmToken(null);
            hapticTap("success");
            toast.ok(`Sent ${commandName.replace("garage.", "")} to ${resource.name}`);
            onRefresh();
        } catch (err) {
            if (err instanceof SentinelApiError && err.confirmationToken) {
                setPendingConfirmToken(err.confirmationToken);
                hapticTap("medium");
            } else {
                hapticTap("error");
                toast.err(err instanceof Error ? err.message : "Garage command failed");
            }
        } finally {
            setBusy(false);
        }
    };

    return (
        <div
            className={`sentinel-surface-card space-y-3 rounded-[22px] border p-4 ${
                obstruction
                    ? "border-[var(--status-err)]/50 bg-[var(--status-err-bg)]/45"
                    : isOpen
                      ? "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/35"
                      : "border-[var(--border-subtle)]"
            }`}
        >
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isOpen
                                ? "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                                : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                        }`}
                    >
                        <Warehouse className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 text-[12px] capitalize text-[var(--text-muted)]">
                            Status:{" "}
                            <span className="font-semibold text-[var(--text-primary)]">{doorState}</span>
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5">
                    {obstruction && <Badge tone="err">Obstruction</Badge>}
                    <Badge tone={isOpen ? "warn" : "ok"}>{isOpen ? "Open" : "Closed"}</Badge>
                </div>
            </div>

            {pendingConfirmToken ? (
                <div className="space-y-2 rounded-2xl border border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)] p-3">
                    <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--status-warn)]">
                        <ShieldAlert className="h-4 w-4 shrink-0" />
                        Confirm opening {resource.name}?
                    </div>
                    <div className="flex gap-2">
                        <HapticTapButton
                            disabled={busy}
                            onClick={() => void runCmd("garage.open", pendingConfirmToken)}
                            className="flex h-10 flex-1 items-center justify-center gap-1.5 rounded-xl bg-[var(--status-warn)] text-xs font-bold text-[var(--accent-fg)]"
                        >
                            Confirm Open
                        </HapticTapButton>
                        <Button size="sm" variant="ghost" onClick={() => setPendingConfirmToken(null)}>
                            Cancel
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-3 gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.close")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-xs font-bold text-[var(--status-ok)]"
                    >
                        Close
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.stop")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <Square className="h-3 w-3" /> Stop
                    </HapticTapButton>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => void runCmd("garage.open")}
                        className="flex h-11 items-center justify-center gap-1.5 rounded-xl border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] text-xs font-semibold text-[var(--status-warn)]"
                    >
                        Open
                    </HapticTapButton>
                </div>
            )}
        </div>
    );
}

export function MediaPlayerControlCard({
    resource,
    busy,
    onCommand,
}: {
    resource: Resource;
    busy: boolean;
    onCommand: (commandName: string, input: Record<string, unknown>) => void;
}) {
    const st = asState(resource);
    const playback = asStr(st.playback_state) ?? "idle";
    const isPlaying = playback.toLowerCase() === "playing";
    const title = asStr(st.track_title) ?? "Nothing playing";
    const artist = asStr(st.artist);
    const volume = Math.round(asNum(st.volume) ?? 25);
    const muted = asBool(st.muted) ?? false;

    return (
        <div className="sentinel-surface-card space-y-3 rounded-[22px] border border-[var(--border-subtle)] p-4">
            <div className="flex items-start justify-between gap-2">
                <div className="flex min-w-0 items-center gap-3">
                    <div
                        className={`flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl ${
                            isPlaying
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                        }`}
                    >
                        <Music2 className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="truncate text-[12px] text-[var(--text-secondary)]">
                            {title}
                            {artist ? ` · ${artist}` : ""}
                        </div>
                    </div>
                </div>
                <Badge tone={isPlaying ? "ok" : "neutral"}>{playback}</Badge>
            </div>

            <div className="grid grid-cols-4 gap-2">
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.previous", {})}
                    className="flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    ariaLabel="Previous track"
                >
                    <SkipBack className="h-4 w-4" />
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand(isPlaying ? "media.pause" : "media.play", {})}
                    className="col-span-2 flex h-10 items-center justify-center gap-1.5 rounded-xl bg-[var(--accent)] text-xs font-bold text-[var(--accent-fg)] shadow-sm"
                >
                    {isPlaying ? <Pause className="h-4 w-4" /> : <Play className="h-4 w-4" />}
                    {isPlaying ? "Pause" : "Play"}
                </HapticTapButton>
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.next", {})}
                    className="flex h-10 items-center justify-center rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    ariaLabel="Next track"
                >
                    <SkipForward className="h-4 w-4" />
                </HapticTapButton>
            </div>

            <div className="flex items-center justify-between gap-2 rounded-2xl bg-[var(--bg-subtle)]/75 px-3 py-2">
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand("media.set_mute", { muted: !muted })}
                    className="flex h-8 w-8 items-center justify-center rounded-lg text-[var(--text-primary)]"
                    ariaLabel={muted ? "Unmute" : "Mute"}
                >
                    {muted ? (
                        <VolumeX className="h-4 w-4 text-[var(--status-err)]" />
                    ) : (
                        <Volume2 className="h-4 w-4" />
                    )}
                </HapticTapButton>
                <div className="flex items-center gap-2">
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => onCommand("media.set_volume", { volume: Math.max(0, volume - 5) })}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        ariaLabel="Volume down"
                    >
                        <Minus className="h-3.5 w-3.5" />
                    </HapticTapButton>
                    <span className="min-w-[40px] text-center font-mono text-xs font-bold text-[var(--text-primary)]">
                        {volume}%
                    </span>
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => onCommand("media.set_volume", { volume: Math.min(100, volume + 5) })}
                        className="flex h-8 w-8 items-center justify-center rounded-full bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                        ariaLabel="Volume up"
                    >
                        <Plus className="h-3.5 w-3.5" />
                    </HapticTapButton>
                </div>
            </div>
        </div>
    );
}

export function EvVehicleControlCard({
    resource,
    busy,
    onCommand,
}: {
    resource: Resource;
    busy: boolean;
    onCommand: (commandName: string, input: Record<string, unknown>) => void;
}) {
    const st = asState(resource);
    const soc = Math.round(asNum(st.battery_pct) ?? 0);
    const rangeMiles = asNum(st.range_miles);
    const isCharging = asBool(st.is_charging) ?? false;
    const chargingState = asStr(st.charging_state) ?? (isCharging ? "Charging" : "Idle");
    const chargerKw =
        asNum(st.charger_kw) ?? (asNum(st.power_w) !== null ? (asNum(st.power_w) ?? 0) / 1000 : null);
    const chargeLimit = Math.round(asNum(st.charge_limit_pct) ?? 80);
    const climateOn = asBool(st.climate_on) ?? false;
    const insideTemp = asNum(st.inside_temp_f);
    const locked = asBool(st.locked) ?? true;
    const offPeakStart = asStr(st.off_peak_start_hhmm);
    const offPeakEnd = asStr(st.off_peak_end_hhmm);
    const hasClimateCap = hasCap(resource, "climate_control") || climateOn || insideTemp !== null;
    const hasLockCap = hasCap(resource, "lock_control") || asBool(st.locked) !== null;

    return (
        <div className="sentinel-surface-card space-y-3.5 rounded-[22px] border border-[var(--border-subtle)] p-4">
            <div className="flex items-start justify-between gap-2">
                <div className="flex items-center gap-3">
                    <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                        <Car className="h-5 w-5" />
                    </div>
                    <div className="min-w-0">
                        <div className="truncate text-[15px] font-semibold text-[var(--text-primary)]">
                            {resource.name}
                        </div>
                        <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                            <span>{chargingState}</span>
                            {chargerKw !== null && chargerKw > 0 && (
                                <span className="font-mono text-[var(--status-ok)]">
                                    · {chargerKw.toFixed(1)} kW
                                </span>
                            )}
                            {insideTemp !== null && <span>· Cabin {Math.round(insideTemp)}°F</span>}
                        </div>
                    </div>
                </div>
                <div className="flex items-center gap-1.5">
                    {locked ? <Badge tone="ok">Locked</Badge> : <Badge tone="warn">Unlocked</Badge>}
                </div>
            </div>

            {/* Battery SoC Progress */}
            <div className="space-y-1.5">
                <div className="flex items-baseline justify-between text-xs">
                    <span className="font-mono text-lg font-bold tabular-nums text-[var(--text-primary)]">
                        {soc}%
                        {rangeMiles !== null && (
                            <span className="ml-1.5 text-xs font-normal tabular-nums text-[var(--text-muted)]">
                                ({Math.round(rangeMiles)} mi)
                            </span>
                        )}
                    </span>
                    <span className="font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                        Limit {chargeLimit}%
                        {offPeakStart && offPeakEnd ? ` · Off-Peak ${offPeakStart}–${offPeakEnd}` : ""}
                    </span>
                </div>
                <div className="h-2.5 overflow-hidden rounded-full bg-[var(--bg-subtle)]">
                    <div
                        className={`h-full rounded-full transition-all ${
                            isCharging
                                ? "bg-[var(--status-ok)]"
                                : soc <= 20
                                  ? "bg-[var(--status-warn)]"
                                  : "bg-[var(--accent)]"
                        }`}
                        style={{ width: `${Math.min(100, Math.max(4, soc))}%` }}
                    />
                </div>
            </div>

            <div className="grid grid-cols-3 gap-2">
                {hasClimateCap && (
                    <HapticTapButton
                        disabled={busy}
                        onClick={() =>
                            onCommand(climateOn ? "vehicle.climate_stop" : "vehicle.climate_start", {})
                        }
                        className={`flex h-10 items-center justify-center gap-1 rounded-xl text-xs font-bold transition ${
                            climateOn
                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                        }`}
                    >
                        <Flame className="h-3.5 w-3.5" />
                        {climateOn ? "Stop AC" : "Pre-Heat"}
                    </HapticTapButton>
                )}
                <HapticTapButton
                    disabled={busy}
                    onClick={() => onCommand(isCharging ? "vehicle.charge_stop" : "vehicle.charge_start", {})}
                    className={`flex h-10 items-center justify-center gap-1 rounded-xl text-xs font-bold transition ${
                        isCharging
                            ? "bg-[var(--status-ok)] text-[var(--accent-fg)]"
                            : "border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-primary)]"
                    }`}
                >
                    <Zap className="h-3.5 w-3.5" />
                    {isCharging ? "Stop Chg" : "Charge"}
                </HapticTapButton>
                {hasLockCap && (
                    <HapticTapButton
                        disabled={busy}
                        onClick={() => onCommand("vehicle.lock", {})}
                        className="flex h-10 items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <Lock className="h-3.5 w-3.5" /> Lock
                    </HapticTapButton>
                )}
            </div>

            <div className="grid grid-cols-4 gap-1.5 rounded-xl bg-[var(--bg-subtle)]/70 p-1">
                {[70, 80, 90, 100].map((pct) => (
                    <button
                        key={pct}
                        type="button"
                        disabled={busy}
                        onClick={() => onCommand("vehicle.set_charge_limit", { percent: pct })}
                        className={`h-8 cursor-pointer rounded-lg font-mono text-[11.5px] font-semibold transition ${
                            chargeLimit === pct
                                ? "bg-[var(--bg-surface)] text-[var(--accent)] shadow-xs"
                                : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                        }`}
                    >
                        {pct}%
                    </button>
                ))}
            </div>
        </div>
    );
}

export function SafetySensorCard({ resource }: { resource: Resource }) {
    const st = asState(resource);
    const isLeak =
        hasCap(resource, "leak_sensing") ||
        typeof st.water_detected === "boolean" ||
        typeof st.leak === "boolean";
    const leakDetected = asBool(st.water_detected) ?? asBool(st.leak) ?? false;
    const contactOpen = asBool(st.contact_open) ?? asBool(st.contact) === false;
    const battery = asNum(st.battery_pct) ?? asNum(st.battery);
    const watts = asNum(st.power_w) ?? asNum(st.power_watts);
    const energyKwh = asNum(st.energy_kwh);

    const alertActive = isLeak ? leakDetected : contactOpen;

    return (
        <div
            className={`sentinel-surface-card flex items-center justify-between gap-3 rounded-[20px] border p-3.5 ${
                alertActive
                    ? isLeak
                        ? "border-[var(--status-err)]/60 bg-[var(--status-err-bg)]/50"
                        : "border-[var(--status-warn)]/45 bg-[var(--status-warn-bg)]/45"
                    : "border-[var(--border-subtle)]"
            }`}
        >
            <div className="flex min-w-0 items-center gap-3">
                <div
                    className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${
                        alertActive
                            ? isLeak
                                ? "bg-[var(--status-err-bg)] text-[var(--status-err)]"
                                : "bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                            : "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                    }`}
                >
                    {isLeak ? (
                        <Droplets className="h-5 w-5" />
                    ) : contactOpen ? (
                        <DoorOpen className="h-5 w-5" />
                    ) : (
                        <DoorClosed className="h-5 w-5" />
                    )}
                </div>
                <div className="min-w-0">
                    <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                        {resource.name}
                    </div>
                    <div className="mt-0.5 flex items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        {isLeak ? (
                            leakDetected ? (
                                <span className="inline-flex items-center gap-1 font-bold text-[var(--status-err)]">
                                    <AlertTriangle className="h-3 w-3" /> Water Leak Detected!
                                </span>
                            ) : (
                                <span className="inline-flex items-center gap-1 text-[var(--status-ok)]">
                                    <ShieldCheck className="h-3 w-3" /> Dry
                                </span>
                            )
                        ) : (
                            <span
                                className={
                                    contactOpen
                                        ? "font-semibold text-[var(--status-warn)]"
                                        : "text-[var(--status-ok)]"
                                }
                            >
                                {contactOpen ? "Open" : "Closed"}
                            </span>
                        )}
                        {battery !== null && (
                            <span className="font-mono tabular-nums">· {Math.round(battery)}%</span>
                        )}
                        {watts !== null && (
                            <span className="font-mono tabular-nums">· {watts.toFixed(1)} W</span>
                        )}
                        {energyKwh !== null && (
                            <span className="font-mono tabular-nums">· {energyKwh.toFixed(2)} kWh</span>
                        )}
                    </div>
                </div>
            </div>
            <Badge tone={alertActive ? (isLeak ? "err" : "warn") : "ok"}>
                {isLeak ? (leakDetected ? "LEAK" : "DRY") : contactOpen ? "OPEN" : "CLOSED"}
            </Badge>
        </div>
    );
}
