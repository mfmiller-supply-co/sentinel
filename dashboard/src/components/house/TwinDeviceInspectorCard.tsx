import { Suspense, lazy, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Crosshair,
    ExternalLink,
    Eye,
    EyeOff,
    Lightbulb,
    Lock,
    LockOpen,
    MapPin,
    Power,
    Radar,
    Target,
    Trash2,
    Video,
    Volume2,
    VolumeX,
    Wifi,
    X,
} from "lucide-react";
import { api, type Resource } from "../../api/client";
import { toast } from "../../store/toastStore";
import { applyOptimisticLightCommand } from "../LightControls";
import { cameraSnapshotUrl } from "../SmoothCameraSnapshot";
import type { LiveTransportMode } from "../LiveCameraPlayer";
import { Badge, Button } from "../ui";
import type { TwinDetectionKind, TwinLiveCameraDetection } from "./twinCameraPresence";
import {
    cardinalDirection,
    classifyNetworkRole,
    describeResourceLiveState,
    extractSmartLightState,
    isCameraLikeResource,
    isLightResource,
    isWifiApResource,
    type TwinDevicePin,
} from "./twinDevices";

const LiveCameraPlayer = lazy(() =>
    import("../LiveCameraPlayer").then((m) => ({ default: m.LiveCameraPlayer })),
);

const FOV_PRESETS: ReadonlyArray<{ label: string; hfovDeg: number; vfovDeg: number }> = [
    { label: "85° Bullet", hfovDeg: 85, vfovDeg: 48 },
    { label: "105° Turret", hfovDeg: 105, vfovDeg: 58 },
    { label: "138° Doorbell", hfovDeg: 138, vfovDeg: 95 },
    { label: "160° Wide", hfovDeg: 160, vfovDeg: 90 },
];

const WIFI_BAND_PRESETS: ReadonlyArray<{
    label: string;
    band: "2.4" | "5" | "6";
    rangeM: number;
}> = [
    { label: "6 GHz · 8m", band: "6", rangeM: 8 },
    { label: "5 GHz · 12m", band: "5", rangeM: 12 },
    { label: "2.4 GHz · 18m", band: "2.4", rangeM: 18 },
];

export function TwinDeviceInspectorCard({
    resource,
    pin,
    linkedModelName,
    activeDetections = [],
    fullscreen = false,
    onUpdatePin,
    onSimulateDetection,
    onClearSimulatedDetections,
    onStartGroundCalibration,
    onClearGroundCalibration,
    onOpenModelSpecs,
    onFocus,
    onMovePin,
    onRemovePin,
    onClose,
}: {
    resource: Resource;
    pin: TwinDevicePin;
    linkedModelName?: string | null;
    activeDetections?: ReadonlyArray<TwinLiveCameraDetection>;
    fullscreen?: boolean;
    onUpdatePin: (patch: Partial<TwinDevicePin>) => void;
    onSimulateDetection?: (kind: TwinDetectionKind) => void;
    onClearSimulatedDetections?: () => void;
    onStartGroundCalibration?: (imagePoints: Array<[number, number]>) => void;
    onClearGroundCalibration?: () => void;
    onOpenModelSpecs?: () => void;
    onFocus: () => void;
    onMovePin: () => void;
    onRemovePin: () => void;
    onClose: () => void;
}) {
    const queryClient = useQueryClient();
    const isCamera = isCameraLikeResource(resource);
    const isWifiAp = isWifiApResource(resource);
    const isLight = isLightResource(resource);
    const netRole = classifyNetworkRole(resource);
    const kind = String(resource.kind);
    const isToggleable = kind === "light" || kind === "light_group" || kind === "switch" || kind === "outlet";
    const isLock = kind === "lock";
    const stateObj = (resource.state ?? {}) as Record<string, unknown>;
    const isLocked = stateObj.locked === true || stateObj.state === "locked";
    const lightVisual = extractSmartLightState(resource);
    const isOn = lightVisual.isOn;
    const [briDraft, setBriDraft] = useState<number | null>(null);
    const displayedBri = briDraft ?? Math.round(lightVisual.brightnessPct);
    const mountStyle: "ceiling" | "wall" = pin.mountStyle ?? (netRole === "wall_ap" ? "wall" : "ceiling");
    const connectedClients =
        typeof stateObj.connected_clients === "number"
            ? stateObj.connected_clients
            : typeof stateObj.num_sta === "number"
              ? stateObj.num_sta
              : null;
    const deviceIp = typeof stateObj.ip === "string" ? stateObj.ip : null;
    const poeWatts = typeof stateObj.poe_watts === "number" ? stateObj.poe_watts : null;

    const [muted, setMuted] = useState(true);
    const [transport, setTransport] = useState<LiveTransportMode>("connecting");
    const [toggling, setToggling] = useState(false);
    const [pickingImagePts, setPickingImagePts] = useState(false);
    const [draftImagePts, setDraftImagePts] = useState<Array<[number, number]>>([]);
    const hasCalibration = Boolean(pin.groundCalibration && pin.groundCalibration.pairs.length >= 4);

    const handleQuickToggle = async () => {
        if (toggling) return;
        const nextOn = !isOn;
        setToggling(true);
        void queryClient.cancelQueries({ queryKey: ["resources"] });
        const previous = queryClient.getQueryData<Resource[]>(["resources"]);
        queryClient.setQueryData<Resource[]>(["resources"], (old) =>
            applyOptimisticLightCommand(old, {
                command_name: "switch.set_state",
                resource_id: resource.id,
                input: { on: nextOn },
            }),
        );
        try {
            await api.executeCommand({
                command_name: "switch.set_state",
                resource_id: resource.id,
                input: { on: nextOn },
            });
            toast.ok(`${resource.name} turned ${nextOn ? "on" : "off"}`);
        } catch (err) {
            if (previous) {
                queryClient.setQueryData(["resources"], previous);
            }
            toast.err(err instanceof Error ? err.message : "Could not send command");
            void queryClient.invalidateQueries({ queryKey: ["resources"] });
        } finally {
            setToggling(false);
        }
    };

    const handleCommitBrightness = async (nextBri: number) => {
        setBriDraft(null);
        void queryClient.cancelQueries({ queryKey: ["resources"] });
        const previous = queryClient.getQueryData<Resource[]>(["resources"]);
        queryClient.setQueryData<Resource[]>(["resources"], (old) =>
            applyOptimisticLightCommand(old, {
                command_name: "light.set_brightness",
                resource_id: resource.id,
                input: { brightness: nextBri },
            }),
        );
        try {
            await api.executeCommand({
                command_name: "light.set_brightness",
                resource_id: resource.id,
                input: { brightness: nextBri },
            });
        } catch (err) {
            if (previous) {
                queryClient.setQueryData(["resources"], previous);
            }
            toast.err(err instanceof Error ? err.message : "Could not adjust brightness");
            void queryClient.invalidateQueries({ queryKey: ["resources"] });
        }
    };

    const handleToggleLock = async () => {
        if (toggling) return;
        setToggling(true);
        try {
            await api.executeCommand({
                command_name: isLocked ? "lock.unlock" : "lock.lock",
                resource_id: resource.id,
                input: {},
            });
            void queryClient.invalidateQueries({ queryKey: ["resources"] });
            toast.ok(`${resource.name} ${isLocked ? "unlocked" : "locked"}`);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Could not send lock command");
        } finally {
            setToggling(false);
        }
    };

    return (
        <aside
            aria-label={`Inspect ${resource.name}`}
            className={`sentinel-glass-sheet pointer-events-auto absolute inset-x-2.5 z-30 flex max-h-[62dvh] flex-col overflow-hidden rounded-2xl border border-[var(--border-strong)]/80 shadow-2xl md:inset-x-auto md:top-[60px] md:bottom-4 md:max-h-none md:w-[376px] ${
                fullscreen
                    ? "bottom-[max(0.75rem,env(safe-area-inset-bottom))] md:right-4"
                    : "bottom-[calc(env(safe-area-inset-bottom,0px)+5.25rem)] md:right-16"
            }`}
        >
            {/* Mobile Sheet Handle */}
            <div className="flex shrink-0 justify-center pt-2 pb-0.5 md:hidden" aria-hidden="true">
                <span className="h-1 w-9 rounded-full bg-[var(--text-muted)]/35" />
            </div>

            {/* Header */}
            <div className="flex shrink-0 items-start justify-between gap-2.5 border-b border-[var(--border-subtle)]/80 px-4 py-3">
                <div className="min-w-0 flex-1">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Badge tone={isCamera ? "ok" : "accent"}>{kind.replaceAll("_", " ")}</Badge>
                        <Badge tone="neutral">{describeResourceLiveState(resource)}</Badge>
                    </div>
                    <h2 className="mt-1 truncate text-[15px] font-semibold text-[var(--text-primary)]">
                        {resource.name}
                    </h2>
                </div>

                <div className="flex shrink-0 items-center gap-1">
                    <Button size="sm" variant="secondary" onClick={onFocus} title="Focus 3D camera">
                        <Crosshair className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Focus
                    </Button>
                    <button
                        type="button"
                        onClick={onClose}
                        aria-label="Close device inspector"
                        className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <X className="h-4 w-4" />
                    </button>
                </div>
            </div>

            {/* Scrollable Body */}
            <div className="min-h-0 flex-1 space-y-3.5 overflow-y-auto px-4 py-3.5">
                {/* Inline Live Camera Stream right on the 3D map (or 4-point Ground Calibration Picker) */}
                {isCamera && (
                    <div className="space-y-2">
                        <div className="relative aspect-video w-full overflow-hidden rounded-xl border border-[var(--border-subtle)] bg-black">
                            <img
                                src={cameraSnapshotUrl(resource.id, "main")}
                                alt=""
                                aria-hidden="true"
                                className="absolute inset-0 h-full w-full object-cover opacity-90"
                            />
                            {!pickingImagePts && (
                                <Suspense fallback={null}>
                                    <LiveCameraPlayer
                                        cameraId={resource.id}
                                        lens="main"
                                        alt={`${resource.name} live feed`}
                                        muted={muted}
                                        fallbackQuality="mobile"
                                        fit="cover"
                                        compact
                                        onTransportChange={setTransport}
                                    />
                                </Suspense>
                            )}

                            {pickingImagePts && (
                                <button
                                    type="button"
                                    aria-label="Click 4 ground landmarks on camera image"
                                    onClick={(e) => {
                                        if (draftImagePts.length >= 4) return;
                                        const rect = e.currentTarget.getBoundingClientRect();
                                        const u = Math.max(
                                            0,
                                            Math.min(1, (e.clientX - rect.left) / Math.max(1, rect.width)),
                                        );
                                        const v = Math.max(
                                            0,
                                            Math.min(1, (e.clientY - rect.top) / Math.max(1, rect.height)),
                                        );
                                        setDraftImagePts((prev) => [
                                            ...prev,
                                            [Number(u.toFixed(4)), Number(v.toFixed(4))],
                                        ]);
                                    }}
                                    className="absolute inset-0 z-10 cursor-crosshair bg-black/15"
                                >
                                    {draftImagePts.map(([u, v], idx) => (
                                        <span
                                            key={idx}
                                            style={{ left: `${u * 100}%`, top: `${v * 100}%` }}
                                            className="pointer-events-none absolute flex h-5 w-5 -translate-x-1/2 -translate-y-1/2 items-center justify-center rounded-full border-2 border-white bg-orange-500 text-[10px] font-bold text-white shadow-md"
                                        >
                                            {idx + 1}
                                        </span>
                                    ))}
                                </button>
                            )}

                            {/* Stream Overlay Controls */}
                            <div className="pointer-events-none absolute inset-x-2 top-2 flex items-center justify-between gap-2">
                                <span className="inline-flex items-center gap-1.5 rounded-full bg-black/75 px-2 py-0.5 text-[10px] font-semibold text-white">
                                    <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-[var(--status-ok)]" />
                                    <span>
                                        {transport === "h264"
                                            ? "LIVE · H.264"
                                            : transport === "mjpeg"
                                              ? "LIVE · MJPEG"
                                              : "CONNECTING…"}
                                    </span>
                                </span>
                                <button
                                    type="button"
                                    onClick={() => setMuted((m) => !m)}
                                    aria-label={muted ? "Unmute camera audio" : "Mute camera audio"}
                                    className="pointer-events-auto flex h-7 w-7 cursor-pointer items-center justify-center rounded-full bg-black/75 text-white transition hover:bg-black/90"
                                >
                                    {muted ? (
                                        <VolumeX className="h-3.5 w-3.5" />
                                    ) : (
                                        <Volume2 className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    )}
                                </button>
                            </div>
                        </div>

                        <div className="flex items-center justify-between gap-2">
                            <Link
                                to="/security"
                                className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
                            >
                                <Video className="h-3.5 w-3.5" />
                                <span>Open in Cameras</span>
                                <ExternalLink className="h-3 w-3" />
                            </Link>
                            <button
                                type="button"
                                onClick={() => onUpdatePin({ showFov: !pin.showFov })}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-2 py-1 text-[11px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                {pin.showFov ? (
                                    <Eye className="h-3 w-3 text-[var(--status-ok)]" />
                                ) : (
                                    <EyeOff className="h-3 w-3" />
                                )}
                                <span>{pin.showFov ? "FOV Visible" : "FOV Hidden"}</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Wi-Fi AP / Wall AP Live Telemetry & 3D RF Coverage Controls */}
                {isWifiAp && (
                    <div className="space-y-3 rounded-xl border border-[var(--status-info)]/35 bg-[var(--status-info-bg)] p-3">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--status-info)]">
                                <Wifi className="h-3.5 w-3.5" />
                                <span>3D Wi-Fi Coverage</span>
                            </div>
                            <button
                                type="button"
                                onClick={() => onUpdatePin({ showFov: !pin.showFov })}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            >
                                {pin.showFov ? (
                                    <Eye className="h-3 w-3 text-[var(--status-info)]" />
                                ) : (
                                    <EyeOff className="h-3 w-3" />
                                )}
                                <span>{pin.showFov ? "Dome Visible" : "Dome Hidden"}</span>
                            </button>
                        </div>

                        <div className="grid grid-cols-2 gap-2 text-xs">
                            {connectedClients !== null && (
                                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                        Clients
                                    </div>
                                    <div className="font-mono font-semibold text-[var(--text-primary)]">
                                        {connectedClients}
                                    </div>
                                </div>
                            )}
                            {deviceIp && (
                                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                        IP Address
                                    </div>
                                    <div className="truncate font-mono font-semibold text-[var(--text-primary)]">
                                        {deviceIp}
                                    </div>
                                </div>
                            )}
                            {resource.model && (
                                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                        Model
                                    </div>
                                    <div className="truncate font-medium text-[var(--text-primary)]">
                                        {resource.model}
                                    </div>
                                </div>
                            )}
                            {poeWatts !== null && poeWatts > 0 && (
                                <div className="rounded-lg bg-[var(--bg-canvas)]/70 px-2.5 py-1.5">
                                    <div className="text-[10px] uppercase tracking-wider text-[var(--text-muted)]">
                                        PoE Draw
                                    </div>
                                    <div className="font-mono font-semibold text-[var(--text-primary)]">
                                        {poeWatts.toFixed(1)} W
                                    </div>
                                </div>
                            )}
                        </div>

                        <div className="grid grid-cols-2 gap-1 rounded-lg bg-[var(--bg-canvas)]/70 p-1">
                            <button
                                type="button"
                                onClick={() => onUpdatePin({ mountStyle: "ceiling", showFov: true })}
                                className={`h-7 cursor-pointer rounded-md text-[11px] font-semibold transition ${
                                    mountStyle === "ceiling"
                                        ? "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                Ceiling AP (360°)
                            </button>
                            <button
                                type="button"
                                onClick={() => onUpdatePin({ mountStyle: "wall", showFov: true })}
                                className={`h-7 cursor-pointer rounded-md text-[11px] font-semibold transition ${
                                    mountStyle === "wall"
                                        ? "bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                        : "text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                }`}
                            >
                                Wall AP (180°)
                            </button>
                        </div>

                        <div className="flex flex-wrap gap-1">
                            {WIFI_BAND_PRESETS.map((preset) => {
                                const active = (pin.wifiBand ?? "5") === preset.band;
                                return (
                                    <button
                                        key={preset.band}
                                        type="button"
                                        onClick={() =>
                                            onUpdatePin({
                                                wifiBand: preset.band,
                                                rangeM: preset.rangeM,
                                                showFov: true,
                                            })
                                        }
                                        className={`cursor-pointer rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                                            active
                                                ? "border-[var(--status-info)]/70 bg-[var(--status-info-bg)] text-[var(--status-info)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </div>

                        <div className="space-y-2.5 text-xs">
                            <label className="block space-y-1">
                                <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Signal Radius</span>
                                    <span className="font-mono">{pin.rangeM.toFixed(1)} m</span>
                                </div>
                                <input
                                    type="range"
                                    min={3}
                                    max={22}
                                    step={0.5}
                                    value={pin.rangeM}
                                    onChange={(e) => onUpdatePin({ rangeM: Number(e.target.value) })}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            {mountStyle === "wall" && (
                                <label className="block space-y-1">
                                    <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                        <span>Wall Facing Direction</span>
                                        <span className="font-mono">
                                            {Math.round(pin.yawDeg)}° ({cardinalDirection(pin.yawDeg)})
                                        </span>
                                    </div>
                                    <input
                                        type="range"
                                        min={0}
                                        max={359}
                                        step={1}
                                        value={Math.round(pin.yawDeg)}
                                        onChange={(e) => onUpdatePin({ yawDeg: Number(e.target.value) })}
                                        className="w-full accent-[var(--accent)]"
                                    />
                                </label>
                            )}
                        </div>

                        <Link
                            to="/network"
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--status-info)] hover:underline"
                        >
                            <Wifi className="h-3.5 w-3.5" />
                            <span>Open in Network</span>
                            <ExternalLink className="h-3 w-3" />
                        </Link>
                    </div>
                )}

                {/* Quick Control & Live Color / Brightness Readout for Smart Lights / Switches */}
                {isToggleable && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                            <div className="flex min-w-0 items-center gap-2.5">
                                {isLight && (
                                    <span
                                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-white/15"
                                        style={{
                                            backgroundColor: isOn
                                                ? `${lightVisual.colorHex}33`
                                                : "var(--bg-canvas)",
                                            boxShadow: isOn
                                                ? `0 0 14px ${lightVisual.colorHex}55`
                                                : undefined,
                                        }}
                                    >
                                        <Lightbulb
                                            className="h-4 w-4"
                                            style={{
                                                color: isOn ? lightVisual.colorHex : "var(--text-muted)",
                                            }}
                                        />
                                    </span>
                                )}
                                <div className="min-w-0">
                                    <div className="text-xs font-semibold text-[var(--text-primary)]">
                                        Live 3D Illumination
                                    </div>
                                    <div className="truncate text-[11px] text-[var(--text-muted)]">
                                        {isOn
                                            ? `On · ${displayedBri}%${lightVisual.colorTempK ? ` · ${Math.round(lightVisual.colorTempK)}K` : ""}`
                                            : "Off"}
                                    </div>
                                </div>
                            </div>
                            <Button
                                size="sm"
                                variant={isOn ? "primary" : "secondary"}
                                disabled={toggling}
                                onClick={() => void handleQuickToggle()}
                            >
                                <Power className="h-3.5 w-3.5" />
                                {isOn ? "Off" : "On"}
                            </Button>
                        </div>
                        {isLight && (
                            <label className="block space-y-1">
                                <div className="flex justify-between text-[10.5px] text-[var(--text-muted)]">
                                    <span>Brightness</span>
                                    <span className="font-mono">{displayedBri}%</span>
                                </div>
                                <input
                                    type="range"
                                    aria-label={`Brightness for ${resource.name}`}
                                    min={1}
                                    max={100}
                                    step={1}
                                    value={displayedBri}
                                    onChange={(e) => setBriDraft(Number(e.target.value))}
                                    onMouseUp={(e) =>
                                        void handleCommitBrightness(
                                            Number((e.target as HTMLInputElement).value),
                                        )
                                    }
                                    onTouchEnd={(e) =>
                                        void handleCommitBrightness(
                                            Number((e.target as HTMLInputElement).value),
                                        )
                                    }
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>
                        )}
                    </div>
                )}

                {/* 1-Tap Smart Lock Control */}
                {isLock && (
                    <div className="flex items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 px-3 py-2.5">
                        <div className="flex items-center gap-2.5">
                            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--bg-canvas)]">
                                {isLocked ? (
                                    <Lock className="h-4 w-4 text-[var(--status-ok)]" />
                                ) : (
                                    <LockOpen className="h-4 w-4 text-[var(--status-warn)]" />
                                )}
                            </span>
                            <div>
                                <div className="text-xs font-semibold text-[var(--text-primary)]">
                                    {isLocked ? "Locked" : "Unlocked"}
                                </div>
                                <div className="text-[11px] text-[var(--text-muted)]">
                                    Direct smart lock control
                                </div>
                            </div>
                        </div>
                        <Button
                            size="sm"
                            variant={isLocked ? "secondary" : "primary"}
                            disabled={toggling}
                            onClick={() => void handleToggleLock()}
                        >
                            {isLocked ? "Unlock" : "Lock"}
                        </Button>
                    </div>
                )}

                {/* Camera 3D FOV & Aim Controls */}
                {isCamera && (
                    <div className="space-y-3 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/35 p-3">
                        <div className="flex items-center justify-between">
                            <span className="text-[10.5px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                3D Field of View (FOV)
                            </span>
                            <span className="font-mono text-[11px] text-[var(--text-secondary)]">
                                {Math.round(pin.yawDeg)}° {cardinalDirection(pin.yawDeg)} · {pin.hfovDeg}°
                            </span>
                        </div>

                        {/* Lens Presets */}
                        <div className="flex flex-wrap gap-1">
                            {FOV_PRESETS.map((preset) => {
                                const active = pin.hfovDeg === preset.hfovDeg;
                                return (
                                    <button
                                        key={preset.label}
                                        type="button"
                                        onClick={() =>
                                            onUpdatePin({
                                                hfovDeg: preset.hfovDeg,
                                                vfovDeg: preset.vfovDeg,
                                                showFov: true,
                                            })
                                        }
                                        className={`cursor-pointer rounded-lg border px-2 py-1 text-[10.5px] font-medium transition ${
                                            active
                                                ? "border-[var(--status-ok)]/70 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                        }`}
                                    >
                                        {preset.label}
                                    </button>
                                );
                            })}
                        </div>

                        {/* Sliders */}
                        <div className="space-y-2.5 text-xs">
                            <label className="block space-y-1">
                                <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Aim Azimuth (Yaw)</span>
                                    <span className="font-mono">
                                        {Math.round(pin.yawDeg)}° ({cardinalDirection(pin.yawDeg)})
                                    </span>
                                </div>
                                <input
                                    type="range"
                                    min={0}
                                    max={359}
                                    step={1}
                                    value={Math.round(pin.yawDeg)}
                                    onChange={(e) => onUpdatePin({ yawDeg: Number(e.target.value) })}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            <label className="block space-y-1">
                                <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Vertical Tilt (Pitch)</span>
                                    <span className="font-mono">{Math.round(pin.pitchDeg)}°</span>
                                </div>
                                <input
                                    type="range"
                                    min={-75}
                                    max={15}
                                    step={1}
                                    value={Math.round(pin.pitchDeg)}
                                    onChange={(e) => onUpdatePin({ pitchDeg: Number(e.target.value) })}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            <label className="block space-y-1">
                                <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Horizontal FOV</span>
                                    <span className="font-mono">{Math.round(pin.hfovDeg)}°</span>
                                </div>
                                <input
                                    type="range"
                                    min={45}
                                    max={170}
                                    step={1}
                                    value={Math.round(pin.hfovDeg)}
                                    onChange={(e) => {
                                        const h = Number(e.target.value);
                                        onUpdatePin({
                                            hfovDeg: h,
                                            vfovDeg: Math.max(25, Math.min(120, Math.round(h * 0.56))),
                                        });
                                    }}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>

                            <label className="block space-y-1">
                                <div className="flex justify-between text-[11px] text-[var(--text-secondary)]">
                                    <span>Coverage Reach</span>
                                    <span className="font-mono">{pin.rangeM.toFixed(1)} m</span>
                                </div>
                                <input
                                    type="range"
                                    min={3}
                                    max={25}
                                    step={0.5}
                                    value={pin.rangeM}
                                    onChange={(e) => onUpdatePin({ rangeM: Number(e.target.value) })}
                                    className="w-full accent-[var(--accent)]"
                                />
                            </label>
                        </div>
                    </div>
                )}

                {/* Live 3D Presence & 4-Point Visual Ground Calibration (No AprilTags) */}
                {isCamera && (
                    <div className="space-y-2.5 rounded-xl border border-[var(--accent)]/30 bg-[var(--accent-soft)] p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold uppercase tracking-wider text-[var(--accent)]">
                                <Radar className="h-3.5 w-3.5" />
                                3D Live Presence
                            </span>
                            {hasCalibration ? (
                                <Badge tone="ok">Calibrated (4 pts)</Badge>
                            ) : (
                                <Badge tone="neutral">Auto FOV Ray</Badge>
                            )}
                        </div>

                        {activeDetections.length > 0 ? (
                            <div className="flex flex-wrap gap-1">
                                {activeDetections.map((det) => (
                                    <span
                                        key={det.id}
                                        style={{ borderColor: `${det.accentHex}70`, color: det.accentHex }}
                                        className="inline-flex items-center gap-1 rounded-full border bg-black/35 px-2 py-0.5 text-[10.5px] font-semibold"
                                    >
                                        <span
                                            className="h-1.5 w-1.5 animate-pulse rounded-full"
                                            style={{ backgroundColor: det.accentHex }}
                                        />
                                        {det.label}
                                        {det.simulated ? " (test)" : ""}
                                    </span>
                                ))}
                            </div>
                        ) : (
                            <p className="text-[11px] leading-snug text-[var(--text-muted)]">
                                Person, vehicle, animal &amp; package detections automatically project onto
                                your 3D yard in real time.
                            </p>
                        )}

                        {pickingImagePts ? (
                            <div className="space-y-2 rounded-lg border border-[var(--accent)]/40 bg-[var(--bg-canvas)]/80 p-2.5">
                                <div className="text-[11px] font-semibold text-[var(--accent)]">
                                    Step 1 of 2: Click 4 ground landmarks on the snapshot (
                                    {draftImagePts.length}/4)
                                </div>
                                <p className="text-[10.5px] text-[var(--text-muted)]">
                                    Pick 4 easy-to-spot ground corners (driveway edge, porch post base,
                                    walkway corner). No AprilTags needed.
                                </p>
                                <div className="flex items-center gap-1.5">
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        disabled={draftImagePts.length < 4}
                                        onClick={() => {
                                            if (draftImagePts.length === 4 && onStartGroundCalibration) {
                                                onStartGroundCalibration(draftImagePts);
                                                setPickingImagePts(false);
                                                setDraftImagePts([]);
                                            }
                                        }}
                                        className="flex-1"
                                    >
                                        Pick 4 on 3D House →
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => {
                                            setPickingImagePts(false);
                                            setDraftImagePts([]);
                                        }}
                                    >
                                        Cancel
                                    </Button>
                                </div>
                            </div>
                        ) : (
                            <div className="space-y-2">
                                {onSimulateDetection && (
                                    <div className="flex flex-wrap items-center gap-1">
                                        <span className="mr-0.5 text-[10px] font-semibold uppercase tracking-wider text-[var(--text-muted)]">
                                            Test:
                                        </span>
                                        {(["person", "vehicle", "package"] as const).map((k) => (
                                            <button
                                                key={k}
                                                type="button"
                                                onClick={() => onSimulateDetection(k)}
                                                className="cursor-pointer rounded-md border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-2 py-0.5 text-[10.5px] font-medium capitalize text-[var(--text-secondary)] transition hover:border-[var(--accent)]/60 hover:text-[var(--text-primary)]"
                                            >
                                                {k}
                                            </button>
                                        ))}
                                        {activeDetections.some((d) => d.simulated) &&
                                            onClearSimulatedDetections && (
                                                <button
                                                    type="button"
                                                    onClick={onClearSimulatedDetections}
                                                    className="cursor-pointer rounded-md px-1.5 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                >
                                                    Clear
                                                </button>
                                            )}
                                    </div>
                                )}

                                {onStartGroundCalibration && (
                                    <div className="flex items-center gap-1.5">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => {
                                                setDraftImagePts([]);
                                                setPickingImagePts(true);
                                            }}
                                            className="flex-1"
                                        >
                                            <Target className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            {hasCalibration
                                                ? "Recalibrate Ground (4 pts)"
                                                : "Calibrate Ground (4 pts)"}
                                        </Button>
                                        {hasCalibration && onClearGroundCalibration && (
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={onClearGroundCalibration}
                                            >
                                                Reset
                                            </Button>
                                        )}
                                    </div>
                                )}
                            </div>
                        )}
                    </div>
                )}

                {/* Position / 3D Model Binding & Actions */}
                <div className="space-y-2 rounded-xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/30 p-3">
                    {linkedModelName ? (
                        <div className="flex items-center justify-between gap-2 text-[11px]">
                            <span className="text-[var(--text-muted)]">3D Model</span>
                            <button
                                type="button"
                                onClick={onOpenModelSpecs}
                                className="cursor-pointer truncate font-semibold text-[var(--accent)] hover:underline"
                            >
                                {linkedModelName} →
                            </button>
                        </div>
                    ) : (
                        <div className="flex items-center justify-between text-[11px]">
                            <span className="text-[var(--text-muted)]">3D Coordinates (E, N, Up)</span>
                            <span className="font-mono text-[var(--text-secondary)]">
                                {pin.positionZUp.map((v) => `${v.toFixed(1)}m`).join(", ")}
                            </span>
                        </div>
                    )}
                    <div className="flex flex-wrap items-center gap-1.5 pt-1">
                        <Button size="sm" variant="secondary" onClick={onMovePin} className="flex-1">
                            <MapPin className="h-3.5 w-3.5" />
                            {linkedModelName ? "Rebind / Move" : "Reposition"}
                        </Button>
                        <Link to="/resources/$id" params={{ id: resource.id }} className="flex-1">
                            <Button size="sm" variant="secondary" className="w-full">
                                <ExternalLink className="h-3.5 w-3.5" />
                                Details
                            </Button>
                        </Link>
                        <button
                            type="button"
                            onClick={onRemovePin}
                            title="Remove pin from 3D house"
                            aria-label="Remove pin from 3D house"
                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg border border-[var(--border-subtle)] text-[var(--text-muted)] transition hover:border-[var(--status-err)]/50 hover:text-[var(--status-err)]"
                        >
                            <Trash2 className="h-3.5 w-3.5" />
                        </button>
                    </div>
                </div>
            </div>
        </aside>
    );
}
