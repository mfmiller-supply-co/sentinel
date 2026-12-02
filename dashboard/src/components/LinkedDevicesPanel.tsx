import { useEffect, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRouterState } from "@tanstack/react-router";
import {
    BellOff,
    Camera,
    Check,
    Laptop,
    LogOut,
    Maximize2,
    Minimize2,
    Monitor,
    Pencil,
    Radio,
    Send,
    Smartphone,
    Tablet,
    Trash2,
    Tv,
    X,
} from "lucide-react";
import {
    api,
    type LinkedDeviceSummary,
    type SendDeviceCommandRequest,
    type UpdateLinkedDeviceRequest,
} from "../api/client";
import { useSession } from "../auth/useSession";
import { formatRouteLabel, getLocalDeviceIdentity, type LinkedDeviceKind } from "../pwa/deviceIdentity";
import { toast } from "../store/toastStore";
import { Badge, Button, IosSwitch, SegmentedControl, StatusDot } from "./ui";

const DEVICE_MUTED_STORAGE_KEY = "sentinel.device.push_muted";

const DEVICE_KIND_OPTIONS: ReadonlyArray<{ value: LinkedDeviceKind; label: string }> = [
    { value: "iphone", label: "iPhone" },
    { value: "ipad", label: "iPad" },
    { value: "mac", label: "Mac" },
    { value: "android", label: "Android" },
    { value: "tablet", label: "Tablet" },
    { value: "desktop", label: "Desktop" },
    { value: "tv", label: "Wall Display" },
];

function DeviceIcon({ kind, className = "h-4.5 w-4.5" }: { kind: string; className?: string }) {
    switch (kind) {
        case "iphone":
        case "android":
            return <Smartphone className={className} />;
        case "ipad":
        case "tablet":
            return <Tablet className={className} />;
        case "mac":
            return <Laptop className={className} />;
        case "tv":
            return <Tv className={className} />;
        default:
            return <Monitor className={className} />;
    }
}

function formatLastSeen(iso: string): string {
    const ts = Date.parse(iso);
    if (!Number.isFinite(ts)) return "recently";
    const diffSecs = Math.max(0, Math.floor((Date.now() - ts) / 1000));
    if (diffSecs < 45) return "just now";
    if (diffSecs < 3600) return `${Math.floor(diffSecs / 60)}m ago`;
    if (diffSecs < 86400) return `${Math.floor(diffSecs / 3600)}h ago`;
    const days = Math.floor(diffSecs / 86400);
    if (days < 14) return `${days}d ago`;
    return new Date(ts).toLocaleDateString(undefined, { month: "short", day: "numeric" });
}

function DeviceRowCard({
    device,
    isThisDevice,
    showOwner,
    currentPath,
    senderDeviceName,
    onUpdate,
    onCommand,
    onRevoke,
    onDelete,
    busy,
}: {
    device: LinkedDeviceSummary;
    isThisDevice: boolean;
    showOwner: boolean;
    currentPath: string;
    senderDeviceName: string;
    onUpdate: (deviceId: string, patch: UpdateLinkedDeviceRequest) => Promise<void>;
    onCommand: (deviceId: string, req: SendDeviceCommandRequest) => Promise<void>;
    onRevoke: (deviceId: string) => Promise<void>;
    onDelete: (deviceId: string) => Promise<void>;
    busy: boolean;
}) {
    const [editing, setEditing] = useState(false);
    const [nameDraft, setNameDraft] = useState(device.device_name);
    const [kindDraft, setKindDraft] = useState<string>(device.device_kind);
    const [roomDraft, setRoomDraft] = useState(device.room_context ?? "");
    const [mutedDraft, setMutedDraft] = useState(device.push_muted);
    const [confirmingSignOut, setConfirmingSignOut] = useState(false);

    const openEdit = () => {
        setNameDraft(device.device_name);
        setKindDraft(device.device_kind);
        setRoomDraft(device.room_context ?? "");
        setMutedDraft(device.push_muted);
        setEditing(true);
    };

    const handleSaveEdit = async (e: FormEvent) => {
        e.preventDefault();
        const trimmed = nameDraft.trim();
        if (!trimmed) return;
        await onUpdate(device.id, {
            device_name: trimmed,
            device_kind: kindDraft,
            room_context: roomDraft.trim(),
            push_muted: mutedDraft,
        });
        setEditing(false);
    };

    const isVisible = device.online && device.visibility === "visible";
    const isBackground = device.online && device.visibility !== "visible";
    const statusTone: "ok" | "warn" | "muted" = isVisible ? "ok" : isBackground ? "warn" : "muted";
    const routeLabel = formatRouteLabel(device.current_route);
    const currentPageLabel = formatRouteLabel(currentPath);

    return (
        <div
            className={`min-w-0 overflow-hidden rounded-2xl border p-3.5 transition-colors ${
                isVisible
                    ? "border-[var(--status-ok)]/30 bg-[var(--bg-surface)]"
                    : "border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/45"
            }`}
        >
            <div className="flex min-w-0 items-start gap-3">
                {/* Hardware icon well */}
                <div
                    className={`relative flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
                        isVisible
                            ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                            : isBackground
                              ? "border-[var(--status-warn)]/30 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                              : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-muted)]"
                    }`}
                >
                    <DeviceIcon kind={device.device_kind} className="h-4.5 w-4.5" />
                    {device.online && (
                        <span
                            className={`absolute -right-0.5 -bottom-0.5 h-2.5 w-2.5 rounded-full ring-2 ring-[var(--bg-surface)] ${
                                isVisible ? "bg-[var(--status-ok)]" : "bg-[var(--status-warn)]"
                            }`}
                        />
                    )}
                </div>

                {/* Details */}
                <div className="min-w-0 flex-1">
                    <div className="flex min-w-0 items-center justify-between gap-2">
                        <div className="flex min-w-0 flex-wrap items-center gap-1.5">
                            <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                {device.device_name}
                            </span>
                            {isThisDevice && <Badge tone="accent">This device</Badge>}
                            {device.room_context && <Badge tone="info">{device.room_context}</Badge>}
                            {showOwner && <Badge tone="neutral">{device.user_label}</Badge>}
                            {device.push_muted && (
                                <Badge tone="neutral">
                                    <BellOff className="h-3 w-3" /> Muted
                                </Badge>
                            )}
                        </div>
                        <button
                            type="button"
                            onClick={() => (editing ? setEditing(false) : openEdit())}
                            aria-label={`Edit ${device.device_name}`}
                            className="flex h-7 w-7 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                        >
                            {editing ? <X className="h-3.5 w-3.5" /> : <Pencil className="h-3.5 w-3.5" />}
                        </button>
                    </div>

                    {/* Live Presence Line */}
                    <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 text-[12px]">
                        <span className="inline-flex items-center gap-1.5 font-medium text-[var(--text-secondary)]">
                            <StatusDot tone={statusTone} />
                            {isVisible ? (
                                <>
                                    <span className="text-[var(--status-ok)]">Active now</span>
                                    <span className="text-[var(--text-muted)]">·</span>
                                    <span>Viewing {routeLabel}</span>
                                </>
                            ) : isBackground ? (
                                <>
                                    <span className="text-[var(--status-warn)]">Background</span>
                                    <span className="text-[var(--text-muted)]">·</span>
                                    <span>On {routeLabel}</span>
                                </>
                            ) : (
                                <>
                                    <span className="text-[var(--text-muted)]">Offline</span>
                                    <span className="text-[var(--text-muted)]">·</span>
                                    <span className="text-[var(--text-muted)]">
                                        Last seen {formatLastSeen(device.last_seen_at)}
                                    </span>
                                </>
                            )}
                        </span>
                        {device.online && device.kiosk_mode && <Badge tone="info">Wall Mode</Badge>}
                    </div>

                    {/* Metadata Line */}
                    <div className="mt-1.5 flex min-w-0 flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                        <span className="rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/60 px-1.5 py-0.5 font-medium text-[var(--text-secondary)]">
                            {device.is_pwa ? "Installed App (PWA)" : "Web Browser"}
                        </span>
                        {(device.platform || device.browser) && (
                            <span>{[device.platform, device.browser].filter(Boolean).join(" · ")}</span>
                        )}
                        {device.active_connections > 1 && <span>· {device.active_connections} tabs</span>}
                        {device.last_ip && (
                            <span className="font-mono text-[10.5px] opacity-80">· {device.last_ip}</span>
                        )}
                    </div>
                </div>
            </div>

            {/* Inline Edit Form (Rename, Icon Type, Mute Alerts) */}
            {editing && (
                <form
                    onSubmit={(e) => void handleSaveEdit(e)}
                    className="mt-3 space-y-3 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3"
                >
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        <div>
                            <label
                                htmlFor={`device-name-${device.id}`}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                            >
                                Device Name
                            </label>
                            <input
                                id={`device-name-${device.id}`}
                                type="text"
                                maxLength={64}
                                value={nameDraft}
                                onChange={(e) => setNameDraft(e.target.value)}
                                placeholder="e.g. Kitchen Wall iPad"
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            />
                        </div>
                        <div>
                            <label
                                htmlFor={`device-kind-${device.id}`}
                                className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                            >
                                Device Type
                            </label>
                            <select
                                id={`device-kind-${device.id}`}
                                value={kindDraft}
                                onChange={(e) => setKindDraft(e.target.value)}
                                className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            >
                                {DEVICE_KIND_OPTIONS.map((opt) => (
                                    <option key={opt.value} value={opt.value}>
                                        {opt.label}
                                    </option>
                                ))}
                            </select>
                        </div>
                    </div>

                    <div>
                        <label
                            htmlFor={`device-room-${device.id}`}
                            className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                        >
                            Wall-Mode Room / Zone Context (optional)
                        </label>
                        <input
                            id={`device-room-${device.id}`}
                            type="text"
                            maxLength={64}
                            value={roomDraft}
                            onChange={(e) => setRoomDraft(e.target.value)}
                            placeholder="e.g. Master, Porch, Kitchen (leave blank for All Home)"
                            className="h-9 w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-[13px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>

                    <div className="flex items-center justify-between gap-3 rounded-lg border border-[var(--border-subtle)]/70 bg-[var(--bg-surface)]/70 px-3 py-2">
                        <div className="min-w-0">
                            <div className="text-[12.5px] font-medium text-[var(--text-primary)]">
                                Mute local doorbell alerts on this device
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                                Useful for bedroom iPads or secondary displays
                            </div>
                        </div>
                        <IosSwitch
                            checked={mutedDraft}
                            onChange={setMutedDraft}
                            ariaLabel="Mute local alerts on this device"
                        />
                    </div>

                    <div className="flex justify-end gap-2">
                        <Button type="button" size="sm" variant="ghost" onClick={() => setEditing(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            size="sm"
                            variant="primary"
                            disabled={busy || !nameDraft.trim()}
                        >
                            <Check className="h-3.5 w-3.5" />
                            Save
                        </Button>
                    </div>
                </form>
            )}

            {/* Remote Handoff & Session Controls */}
            {!editing && !isThisDevice && (
                <div className="mt-3 flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                    {device.online ? (
                        <div className="flex flex-wrap items-center gap-1.5">
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                    void onCommand(device.id, {
                                        action: "navigate",
                                        path: currentPath || "/",
                                        from_device_name: senderDeviceName,
                                    })
                                }
                                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2.5 text-[11.5px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)]/50 hover:text-[var(--accent)] disabled:opacity-50"
                            >
                                <Send className="h-3 w-3 text-[var(--accent)]" />
                                Send {currentPageLabel}
                            </button>
                            {currentPath !== "/security" && (
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() =>
                                        void onCommand(device.id, {
                                            action: "navigate",
                                            path: "/security",
                                            from_device_name: senderDeviceName,
                                        })
                                    }
                                    className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                >
                                    <Camera className="h-3 w-3" />
                                    Cameras
                                </button>
                            )}
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                    void onCommand(device.id, {
                                        action: "wall_mode",
                                        enabled: !device.kiosk_mode,
                                        from_device_name: senderDeviceName,
                                    })
                                }
                                className="inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2.5 text-[11.5px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                            >
                                {device.kiosk_mode ? (
                                    <>
                                        <Minimize2 className="h-3 w-3" />
                                        Exit Wall
                                    </>
                                ) : (
                                    <>
                                        <Maximize2 className="h-3 w-3" />
                                        Wall Mode
                                    </>
                                )}
                            </button>
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() =>
                                    void onCommand(device.id, {
                                        action: "ping",
                                        from_device_name: senderDeviceName,
                                    })
                                }
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/80 px-2 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:border-[var(--border-strong)] hover:text-[var(--text-primary)] disabled:opacity-50"
                                title="Send a visual ping notification to this device"
                            >
                                <Radio className="h-3 w-3" />
                                Ping
                            </button>
                        </div>
                    ) : (
                        <span className="text-[11px] text-[var(--text-muted)]">
                            Remote handoff available when online
                        </span>
                    )}

                    <div className="flex items-center gap-1.5">
                        {confirmingSignOut ? (
                            <>
                                <button
                                    type="button"
                                    disabled={busy}
                                    onClick={() => {
                                        setConfirmingSignOut(false);
                                        void (device.online ? onRevoke(device.id) : onDelete(device.id));
                                    }}
                                    className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg bg-[var(--status-err)] px-2.5 text-[11.5px] font-semibold text-white transition hover:opacity-90"
                                >
                                    {device.online ? "Confirm Sign Out" : "Confirm Remove"}
                                </button>
                                <button
                                    type="button"
                                    onClick={() => setConfirmingSignOut(false)}
                                    className="inline-flex h-7 cursor-pointer items-center rounded-lg px-2 text-[11.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                >
                                    Cancel
                                </button>
                            </>
                        ) : device.online ? (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmingSignOut(true)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                            >
                                <LogOut className="h-3 w-3" />
                                Sign Out
                            </button>
                        ) : (
                            <button
                                type="button"
                                disabled={busy}
                                onClick={() => setConfirmingSignOut(true)}
                                className="inline-flex h-7 cursor-pointer items-center gap-1 rounded-lg px-2 text-[11.5px] font-medium text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                            >
                                <Trash2 className="h-3 w-3" />
                                Remove
                            </button>
                        )}
                    </div>
                </div>
            )}
        </div>
    );
}

export function LinkedDevicesPanel({
    showHouseholdToggle = false,
    compact = false,
}: {
    showHouseholdToggle?: boolean;
    compact?: boolean;
}) {
    const queryClient = useQueryClient();
    const { session } = useSession();
    const pathname = useRouterState({ select: (s) => s.location.pathname });
    const isAdmin = Boolean(session?.scopes.includes("admin"));
    const [scope, setScope] = useState<"mine" | "household">("mine");
    const effectiveScope = showHouseholdToggle && isAdmin ? scope : "mine";

    const localIdentity = getLocalDeviceIdentity();
    const localDeviceId = localIdentity.device_id;

    const { data: devices = [], isLoading } = useQuery({
        queryKey: ["linked-devices", effectiveScope],
        queryFn: () => api.listLinkedDevices(effectiveScope),
        staleTime: 10_000,
    });

    const thisDevice = devices.find((d) => d.id === localDeviceId);
    const senderDeviceName = thisDevice?.device_name || localIdentity.device_name;

    // Mirror this device's push_muted setting locally so local doorbell notifications respect it
    useEffect(() => {
        if (!thisDevice || typeof window === "undefined") return;
        try {
            window.localStorage.setItem(DEVICE_MUTED_STORAGE_KEY, thisDevice.push_muted ? "1" : "0");
        } catch {
            // ignore storage errors
        }
    }, [thisDevice]);

    const updateMut = useMutation({
        mutationFn: ({ id, patch }: { id: string; patch: UpdateLinkedDeviceRequest }) =>
            api.updateLinkedDevice(id, patch),
        onSuccess: (updated) => {
            void queryClient.invalidateQueries({ queryKey: ["linked-devices"] });
            toast.ok(`Updated ${updated.device_name}`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to update device");
        },
    });

    const commandMut = useMutation({
        mutationFn: ({ id, req }: { id: string; req: SendDeviceCommandRequest }) =>
            api.sendLinkedDeviceCommand(id, req),
        onSuccess: (resp, vars) => {
            const target = devices.find((d) => d.id === vars.id);
            const targetName = target?.device_name ?? "device";
            if (!resp.delivered_live) {
                toast.info(`${targetName} went offline before receiving the action.`);
                return;
            }
            if (vars.req.action === "navigate") {
                toast.ok(`Sent ${formatRouteLabel(vars.req.path)} to ${targetName}`);
            } else if (vars.req.action === "wall_mode") {
                toast.ok(
                    vars.req.enabled
                        ? `Enabled Wall Mode on ${targetName}`
                        : `Closed Wall Mode on ${targetName}`,
                );
            } else if (vars.req.action === "ping") {
                toast.ok(`Pinged ${targetName}`);
            }
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to send command");
        },
    });

    const revokeMut = useMutation({
        mutationFn: (id: string) => api.revokeLinkedDevice(id),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: ["linked-devices"] });
            toast.ok("Device signed out remotely");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to sign out device");
        },
    });

    const deleteMut = useMutation({
        mutationFn: (id: string) => api.deleteLinkedDevice(id),
        onSuccess: () => {
            void queryClient.invalidateQueries({ queryKey: ["linked-devices"] });
            toast.ok("Removed device");
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to remove device");
        },
    });

    const onlineCount = devices.filter((d) => d.online).length;
    const busy = updateMut.isPending || commandMut.isPending || revokeMut.isPending || deleteMut.isPending;

    return (
        <div
            className={
                compact
                    ? "space-y-3"
                    : "sentinel-surface-card space-y-4 overflow-hidden rounded-2xl p-4 sm:p-5"
            }
        >
            <div className="flex flex-wrap items-center justify-between gap-2.5">
                <div className="min-w-0">
                    <div className="flex items-center gap-2">
                        <h3 className="text-[14.5px] font-semibold text-[var(--text-primary)]">
                            Linked Devices
                        </h3>
                        <Badge tone={onlineCount > 0 ? "ok" : "neutral"}>{onlineCount} online</Badge>
                    </div>
                    <p className="mt-0.5 text-[12px] text-[var(--text-muted)]">
                        See which iPhones, iPads, and browsers are active in Sentinel, hand off views, or sign
                        out remotely.
                    </p>
                </div>

                {showHouseholdToggle && isAdmin && (
                    <SegmentedControl
                        size="xs"
                        ariaLabel="Linked devices scope"
                        value={scope}
                        onChange={setScope}
                        options={[
                            { value: "mine", label: "My Devices" },
                            { value: "household", label: "All Household" },
                        ]}
                    />
                )}
            </div>

            {isLoading ? (
                <div className="space-y-2.5">
                    <div className="h-20 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/70" />
                    <div className="h-20 animate-pulse rounded-2xl bg-[var(--bg-subtle)]/50" />
                </div>
            ) : devices.length === 0 ? (
                <div className="rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/30 p-5 text-center text-[12.5px] text-[var(--text-muted)]">
                    No linked devices recorded yet. Once connected, each iPhone, iPad, or browser will appear
                    here automatically.
                </div>
            ) : (
                <div className="space-y-2.5">
                    {devices.map((dev) => (
                        <DeviceRowCard
                            key={dev.id}
                            device={dev}
                            isThisDevice={dev.id === localDeviceId}
                            showOwner={effectiveScope === "household"}
                            currentPath={pathname}
                            senderDeviceName={senderDeviceName}
                            onUpdate={async (id, patch) => {
                                await updateMut.mutateAsync({ id, patch });
                            }}
                            onCommand={async (id, req) => {
                                await commandMut.mutateAsync({ id, req });
                            }}
                            onRevoke={async (id) => {
                                await revokeMut.mutateAsync(id);
                            }}
                            onDelete={async (id) => {
                                await deleteMut.mutateAsync(id);
                            }}
                            busy={busy}
                        />
                    ))}
                </div>
            )}
        </div>
    );
}
