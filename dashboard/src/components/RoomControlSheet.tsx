import { useEffect, useMemo, useRef, useState } from "react";
import { Link } from "@tanstack/react-router";
import {
    ChevronDown,
    ChevronLeft,
    ChevronRight,
    ChevronUp,
    ExternalLink,
    Lamp,
    Layers,
    MapPin,
    Pencil,
    Plus,
    Sparkles,
    Trash2,
    WifiOff,
} from "lucide-react";
import type { IntegrationDescriptor, Resource } from "../api/client";
import {
    DEFAULT_FLOOR_PRESETS,
    suggestFixtureGroups,
    type LightFixtureGroup,
} from "../lib/lightOrganization";
import { presetOrbBackground, type CustomLightPreset } from "../lib/lightPresets";
import { hapticTap } from "../pwa/nativeCapabilities";
import { isAssistantOrApiRoute, useAppContextStore } from "../store/appContextStore";
import { toast } from "../store/toastStore";
import {
    COLOR_SWATCHES,
    COLOR_TEMP_PRESETS,
    ColorWheelPad,
    KelvinTempBar,
    LuminousBrightnessBar,
    QUICK_BRIGHTNESS,
    asBool,
    asNum,
    asState,
    hasCap,
    isLightReachable,
    resolveLightRgb,
    rgbToHsv,
    supportsCommand,
} from "./LightControls";
import { Badge, Button, IosSwitch, ModalDialog, SegmentedControl } from "./ui";

export interface SheetRoomScene {
    key: string;
    name: string;
    colors?: string[];
    targets: Array<{ roomId: string; sceneId: string }>;
}

export interface SheetUnifiedRoom {
    id: string;
    key: string;
    name: string;
    primaryRoom: Resource;
    rooms: Resource[];
    memberLights: Resource[];
    providers: string[];
    scenes: SheetRoomScene[];
}

export function RoomControlSheet({
    open,
    unified,
    floorName,
    allFloors,
    fixtures,
    customPresets,
    descriptorByInstance,
    onClose,
    onCommand,
    onRoomCommand,
    onApplyCustomPreset,
    onOpenSavePreset,
    onSetFloor,
    onSaveFixture,
    onRemoveFixture,
    onConfigureLight,
}: {
    open: boolean;
    unified: SheetUnifiedRoom | null;
    floorName: string;
    allFloors: string[];
    fixtures: LightFixtureGroup[];
    customPresets: CustomLightPreset[];
    descriptorByInstance: Map<string, IntegrationDescriptor>;
    onClose: () => void;
    onCommand: (resourceId: string, cmd: string, input: Record<string, unknown>) => void;
    onRoomCommand: (cmd: string, input: Record<string, unknown>, requireCap?: string) => void;
    onApplyCustomPreset: (preset: CustomLightPreset) => void;
    onOpenSavePreset: () => void;
    onSetFloor: (floor: string) => Promise<void>;
    onSaveFixture: (name: string, lightIds: string[]) => Promise<void>;
    onRemoveFixture: (fixtureId: string) => Promise<void>;
    onConfigureLight: (light: Resource) => void;
}) {
    const [activeBulbId, setActiveBulbId] = useState<string | null>(null);
    const [expandedFixtures, setExpandedFixtures] = useState<Set<string>>(() => new Set());
    const [showOffline, setShowOffline] = useState(false);
    const [showFloorPicker, setShowFloorPicker] = useState(false);
    const [customFloorInput, setCustomFloorInput] = useState("");
    const [groupingMode, setGroupingMode] = useState(false);
    const [selectedForGroup, setSelectedForGroup] = useState<Set<string>>(() => new Set());
    const [newGroupName, setNewGroupName] = useState("");
    const [bulbTab, setBulbTab] = useState<"color" | "white">("color");
    const [blinkingId, setBlinkingId] = useState<string | null>(null);

    const memberLights = useMemo(() => unified?.memberLights ?? [], [unified]);
    const reachableLights = useMemo(() => memberLights.filter((l) => isLightReachable(l)), [memberLights]);
    const offlineLights = useMemo(() => memberLights.filter((l) => !isLightReachable(l)), [memberLights]);
    const litLights = useMemo(
        () => reachableLights.filter((l) => asBool(asState(l).on) === true),
        [reachableLights],
    );

    const suggestions = useMemo(
        () => suggestFixtureGroups(reachableLights, fixtures),
        [fixtures, reachableLights],
    );

    const floorChoices = useMemo(() => {
        const seen = new Set<string>();
        const out: string[] = [];
        for (const f of [...DEFAULT_FLOOR_PRESETS, ...allFloors, floorName]) {
            const clean = f.trim();
            if (!clean) continue;
            const k = clean.toLowerCase();
            if (seen.has(k)) continue;
            seen.add(k);
            out.push(clean);
        }
        return out;
    }, [allFloors, floorName]);

    const unifiedId = unified?.id ?? null;
    const unifiedName = unified?.name ?? null;
    const wasOpenRef = useRef(false);

    useEffect(() => {
        if (open && unifiedId && unifiedName) {
            wasOpenRef.current = true;
            useAppContextStore.getState().setEntity({
                kind: "room",
                id: unifiedId,
                label: unifiedName,
                subtitle: floorName || undefined,
            });
        } else if (wasOpenRef.current) {
            wasOpenRef.current = false;
            useAppContextStore.getState().setEntity(null);
        }
    }, [floorName, open, unifiedId, unifiedName]);

    useEffect(() => {
        return () => {
            if (!wasOpenRef.current) return;
            wasOpenRef.current = false;
            if (typeof window !== "undefined" && isAssistantOrApiRoute(window.location.pathname)) return;
            useAppContextStore.getState().setEntity(null);
        };
    }, []);

    if (!open || !unified) return null;

    const activeBulb = activeBulbId ? (memberLights.find((l) => l.id === activeBulbId) ?? null) : null;

    const roomOn =
        memberLights.length > 0
            ? litLights.length > 0
            : unified.rooms.some((rm) => asBool(asState(rm).on) === true);
    const roomBri =
        litLights.length > 0
            ? Math.round(
                  litLights.reduce((sum, l) => sum + (asNum(asState(l).brightness) ?? 100), 0) /
                      litLights.length,
              )
            : Math.round(asNum(asState(unified.primaryRoom).brightness) ?? (roomOn ? 100 : 0));

    const colorSample =
        litLights.find((l) => hasCap(l, "color_control")) ?? litLights[0] ?? reachableLights[0];
    const roomRgb = colorSample ? resolveLightRgb(colorSample) : ([250, 189, 47] as [number, number, number]);

    // Map fixtures to live member resources (only keep fixtures that have >= 2 live lights in this room)
    const liveFixtures = fixtures
        .map((f) => ({
            fixture: f,
            members: f.light_ids
                .map((id) => reachableLights.find((l) => l.id === id))
                .filter((x): x is Resource => Boolean(x)),
        }))
        .filter((x) => x.members.length >= 2);
    const bundledIds = new Set(liveFixtures.flatMap((x) => x.members.map((m) => m.id)));
    const standaloneReachable = reachableLights.filter((l) => !bundledIds.has(l.id));

    const toggleFixtureExpanded = (id: string) => {
        hapticTap("light");
        setExpandedFixtures((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const toggleGroupSelect = (id: string) => {
        hapticTap("light");
        setSelectedForGroup((prev) => {
            const next = new Set(prev);
            if (next.has(id)) next.delete(id);
            else next.add(id);
            return next;
        });
    };

    const handleCreateFixture = async () => {
        const clean = newGroupName.trim();
        if (!clean || selectedForGroup.size < 2) {
            toast.err("Pick at least 2 lights and enter a fixture name");
            return;
        }
        await onSaveFixture(clean, Array.from(selectedForGroup));
        toast.ok(`Grouped ${selectedForGroup.size} lights into "${clean}"`);
        setGroupingMode(false);
        setSelectedForGroup(new Set());
        setNewGroupName("");
    };

    const handlePickFloor = async (nextFloor: string) => {
        const clean = nextFloor.trim();
        if (!clean) return;
        hapticTap("light");
        await onSetFloor(clean);
        toast.ok(`${unified.name} → ${clean}`);
        setShowFloorPicker(false);
        setCustomFloorInput("");
    };

    // ── Inline Individual Bulb Sheet (#5) ──────────────────────────────────────
    if (activeBulb) {
        const bst = asState(activeBulb);
        const bReachable = isLightReachable(activeBulb);
        const bOn = bReachable && asBool(bst.on) === true;
        const bBri = Math.round(asNum(bst.brightness) ?? (bOn ? 100 : 0));
        const bCt = asNum(bst.color_temp_k);
        const [br, bg, bb] = resolveLightRgb(activeBulb);
        const [derivedHue, derivedSat] = rgbToHsv(br, bg, bb);
        const curHue = asNum(bst.hue) ?? derivedHue;
        const curSat = asNum(bst.saturation) ?? derivedSat;
        const supportsDim = hasCap(activeBulb, "dimmable");
        const supportsColor = hasCap(activeBulb, "color_control");
        const supportsCt = hasCap(activeBulb, "color_temp_control");
        const bDesc = descriptorByInstance.get(activeBulb.integration_instance_id);
        const canIdentify = supportsCommand(activeBulb, "light.identify", bDesc);
        const canEdit =
            supportsCommand(activeBulb, "light.set_label", bDesc) ||
            supportsCommand(activeBulb, "light.set_room", bDesc);
        const resolvedTab: "color" | "white" =
            bulbTab === "color" && supportsColor ? "color" : supportsCt ? "white" : "color";

        return (
            <ModalDialog
                open={open}
                size="md"
                onOpenChange={(isOpen) => {
                    if (!isOpen) onClose();
                }}
                title={activeBulb.name}
                description={`${unified.name} · ${activeBulb.manufacturer ?? activeBulb.model ?? "Smart Light"}`}
            >
                <div className="space-y-4">
                    {/* Back to Room Pill */}
                    <div className="flex items-center justify-between gap-2">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setActiveBulbId(null);
                            }}
                            className="inline-flex h-8 cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 pr-3 pl-2 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--accent)] active:scale-95"
                        >
                            <ChevronLeft className="h-3.5 w-3.5" />
                            <span>{unified.name}</span>
                        </button>
                        <IosSwitch
                            checked={bOn}
                            disabled={!bReachable}
                            ariaLabel={`Toggle ${activeBulb.name}`}
                            onChange={(next) => {
                                hapticTap("light");
                                onCommand(activeBulb.id, "switch.set_state", { on: next });
                            }}
                        />
                    </div>

                    {/* Illuminated Bulb Hero Bar */}
                    <div
                        className="flex items-center justify-between gap-3 rounded-2xl border p-3.5"
                        style={{
                            borderColor: !bReachable
                                ? "color-mix(in srgb, var(--status-warn) 42%, transparent)"
                                : bOn
                                  ? `rgba(${br},${bg},${bb},0.55)`
                                  : "var(--border-subtle)",
                            background: bOn
                                ? `radial-gradient(ellipse at 12% 0%, rgba(${br},${bg},${bb},0.24), transparent 70%), var(--bg-canvas)`
                                : "var(--bg-canvas)",
                        }}
                    >
                        <div className="flex items-center gap-3">
                            <span
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border"
                                style={
                                    bOn
                                        ? {
                                              borderColor: `rgba(${br},${bg},${bb},0.65)`,
                                              backgroundColor: `rgba(${br},${bg},${bb},0.22)`,
                                              color: `rgb(${br},${bg},${bb})`,
                                              boxShadow: `0 0 18px rgba(${br},${bg},${bb},0.35)`,
                                          }
                                        : {
                                              borderColor: "var(--border-subtle)",
                                              backgroundColor: "var(--bg-subtle)",
                                              color: "var(--text-muted)",
                                          }
                                }
                            >
                                {bReachable ? <Lamp className="h-5 w-5" /> : <WifiOff className="h-5 w-5" />}
                            </span>
                            <div>
                                <div className="font-mono text-xl font-bold tabular-nums text-[var(--text-primary)]">
                                    {!bReachable ? "Offline" : bOn ? `${bBri || 100}%` : "Off"}
                                </div>
                                <div className="text-xs text-[var(--text-muted)]">
                                    {[activeBulb.manufacturer, activeBulb.model]
                                        .filter(Boolean)
                                        .join(" · ") || "Light"}
                                </div>
                            </div>
                        </div>
                        {bCt !== null && bOn && bst.color_mode !== "hs" && (
                            <Badge tone="neutral">{Math.round(bCt)}K</Badge>
                        )}
                    </div>

                    {/* Brightness Slider + Quick Steps */}
                    {supportsDim && bReachable && (
                        <div className="space-y-2">
                            <LuminousBrightnessBar
                                value={bBri}
                                isOn={bOn}
                                label={activeBulb.name}
                                rgb={[br, bg, bb]}
                                onCommit={(next) =>
                                    onCommand(activeBulb.id, "light.set_brightness", { brightness: next })
                                }
                            />
                            <div className="grid grid-cols-4 gap-1.5">
                                {QUICK_BRIGHTNESS.map((pct) => (
                                    <button
                                        key={pct}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            onCommand(activeBulb.id, "light.set_brightness", {
                                                brightness: pct,
                                            });
                                        }}
                                        className={`h-8 cursor-pointer rounded-full border font-mono text-xs font-semibold transition active:scale-95 ${
                                            bOn && Math.abs((bBri || 100) - pct) <= 4
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {pct}%
                                    </button>
                                ))}
                            </div>
                        </div>
                    )}

                    {/* Color / White Controls */}
                    {bReachable && (supportsColor || supportsCt) && (
                        <div className="space-y-3 border-t border-[var(--border-subtle)]/70 pt-3">
                            {supportsColor && supportsCt && (
                                <SegmentedControl<"color" | "white">
                                    ariaLabel="Bulb tone mode"
                                    value={resolvedTab}
                                    onChange={setBulbTab}
                                    tone="accent"
                                    className="w-full"
                                    options={[
                                        { value: "color", label: "Color" },
                                        { value: "white", label: "White" },
                                    ]}
                                />
                            )}
                            {resolvedTab === "color" && supportsColor && (
                                <div className="space-y-3">
                                    <ColorWheelPad
                                        currentHue={curHue}
                                        currentSat={curSat}
                                        label={activeBulb.name}
                                        onCommit={(hue, saturation) =>
                                            onCommand(activeBulb.id, "light.set_color", { hue, saturation })
                                        }
                                    />
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {COLOR_SWATCHES.map((sw) => (
                                            <button
                                                key={sw.name}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    onCommand(activeBulb.id, "light.set_color", {
                                                        hue: sw.hue,
                                                        saturation: sw.sat,
                                                    });
                                                }}
                                                className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 text-[11px] font-medium text-[var(--text-secondary)] transition hover:border-[var(--accent)] active:scale-95"
                                            >
                                                <span
                                                    className="h-5 w-5 rounded-full border border-white/25"
                                                    style={{ backgroundColor: sw.hex }}
                                                />
                                                <span className="max-w-full truncate px-1">{sw.name}</span>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                            {resolvedTab === "white" && supportsCt && (
                                <div className="space-y-2.5">
                                    <KelvinTempBar
                                        currentK={bCt}
                                        label={activeBulb.name}
                                        onCommitK={(k) =>
                                            onCommand(activeBulb.id, "light.set_color_temp", {
                                                color_temp_k: k,
                                            })
                                        }
                                    />
                                    <div className="grid grid-cols-2 gap-1.5">
                                        {COLOR_TEMP_PRESETS.map((ct) => (
                                            <button
                                                key={ct.k}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    onCommand(activeBulb.id, "light.set_color_temp", {
                                                        color_temp_k: ct.k,
                                                    });
                                                }}
                                                className="flex min-h-[44px] cursor-pointer items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 text-left text-xs transition hover:border-[var(--accent)] active:scale-95"
                                            >
                                                <span
                                                    className="h-5 w-5 shrink-0 rounded-full border border-black/15"
                                                    style={{ backgroundColor: ct.swatch }}
                                                />
                                                <div className="min-w-0">
                                                    <div className="truncate font-semibold text-[var(--text-primary)]">
                                                        {ct.label}
                                                    </div>
                                                    <div className="font-mono text-[10.5px] text-[var(--text-muted)]">
                                                        {ct.k}K
                                                    </div>
                                                </div>
                                            </button>
                                        ))}
                                    </div>
                                </div>
                            )}
                        </div>
                    )}

                    {/* Quick Bulb Footer Actions */}
                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/70 pt-3">
                        <div className="flex flex-wrap items-center gap-1.5">
                            {canIdentify && (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    disabled={blinkingId === activeBulb.id}
                                    onClick={() => {
                                        setBlinkingId(activeBulb.id);
                                        hapticTap("light");
                                        onCommand(activeBulb.id, "light.identify", {});
                                        toast.ok(`Blinked "${activeBulb.name}"`);
                                        window.setTimeout(() => setBlinkingId(null), 900);
                                    }}
                                >
                                    <Sparkles className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Identify
                                </Button>
                            )}
                            {canEdit && (
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        onClose();
                                        onConfigureLight(activeBulb);
                                    }}
                                >
                                    <Pencil className="h-3.5 w-3.5" />
                                    Name &amp; Room
                                </Button>
                            )}
                        </div>
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: activeBulb.id }}
                            onClick={onClose}
                            className="inline-flex items-center gap-1 text-xs font-semibold text-[var(--accent)] hover:underline"
                        >
                            <span>Full details</span>
                            <ExternalLink className="h-3 w-3" />
                        </Link>
                    </div>
                </div>
            </ModalDialog>
        );
    }

    // ── Room Control Sheet View ────────────────────────────────────────────────
    return (
        <ModalDialog
            open={open}
            size="lg"
            onOpenChange={(isOpen) => {
                if (!isOpen) onClose();
            }}
            title={unified.name}
            description={`${floorName} · ${litLights.length}/${reachableLights.length} active${offlineLights.length > 0 ? ` · ${offlineLights.length} off at switch` : ""}`}
        >
            <div className="space-y-4">
                {/* Room Master Controls Row: Floor Pill + Power Switch + Detail Link */}
                <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-1.5">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setShowFloorPicker((v) => !v);
                            }}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 text-xs font-semibold text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                        >
                            <MapPin className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>{floorName}</span>
                        </button>
                        {unified.rooms.length > 0 && (
                            <Link
                                to="/resources/$resourceId"
                                params={{ resourceId: unified.primaryRoom.id }}
                                onClick={onClose}
                                className="inline-flex h-8 items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-semibold text-[var(--text-secondary)] hover:border-[var(--accent)] hover:text-[var(--text-primary)]"
                            >
                                <span>Room page</span>
                                <ExternalLink className="h-3 w-3" />
                            </Link>
                        )}
                    </div>
                    <IosSwitch
                        checked={roomOn}
                        disabled={reachableLights.length === 0 && unified.rooms.length === 0}
                        ariaLabel={`Toggle ${unified.name}`}
                        onChange={(next) => {
                            hapticTap("light");
                            onRoomCommand("switch.set_state", { on: next });
                        }}
                    />
                </div>

                {/* Inline Floor Picker */}
                {showFloorPicker && (
                    <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3">
                        <div className="text-xs font-semibold text-[var(--text-primary)]">
                            Assign {unified.name} to a Floor / Area
                        </div>
                        <div className="flex flex-wrap gap-1.5">
                            {floorChoices.map((fl) => {
                                const active = fl.toLowerCase() === floorName.toLowerCase();
                                return (
                                    <button
                                        key={fl}
                                        type="button"
                                        onClick={() => void handlePickFloor(fl)}
                                        className={`h-8 cursor-pointer rounded-full border px-3 text-xs font-semibold transition active:scale-95 ${
                                            active
                                                ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)]"
                                        }`}
                                    >
                                        {fl}
                                    </button>
                                );
                            })}
                        </div>
                        <div className="flex gap-1.5">
                            <input
                                value={customFloorInput}
                                onChange={(e) => setCustomFloorInput(e.target.value)}
                                placeholder="Custom floor or zone (e.g. Guest Wing)"
                                className="h-9 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <Button
                                size="sm"
                                variant="secondary"
                                disabled={!customFloorInput.trim()}
                                onClick={() => void handlePickFloor(customFloorInput)}
                            >
                                Set
                            </Button>
                        </div>
                    </div>
                )}

                {/* Room Master Brightness Bar */}
                {reachableLights.length > 0 && (
                    <LuminousBrightnessBar
                        value={roomBri}
                        isOn={roomOn}
                        label={unified.name}
                        rgb={roomRgb}
                        onCommit={(next) => onRoomCommand("light.set_brightness", { brightness: next })}
                    />
                )}

                {/* Custom Presets + Native Scenes Strip */}
                {(customPresets.length > 0 || unified.scenes.length > 0 || reachableLights.length > 0) && (
                    <div className="space-y-1.5">
                        <div className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                            Presets &amp; Scenes
                        </div>
                        <div className="no-scrollbar -mx-1 flex flex-nowrap items-center gap-1.5 overflow-x-auto px-1 py-0.5">
                            {customPresets.map((preset) => (
                                <button
                                    key={`sheet-preset-${preset.id}`}
                                    type="button"
                                    onClick={() => {
                                        hapticTap("light");
                                        onApplyCustomPreset(preset);
                                    }}
                                    className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                >
                                    <span
                                        className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                                        style={{ background: presetOrbBackground(preset.stops) }}
                                    />
                                    <span>{preset.name}</span>
                                </button>
                            ))}
                            {unified.scenes.map((sc) => {
                                const palette = Array.isArray(sc.colors) ? sc.colors.slice(0, 2) : [];
                                const orbBg =
                                    palette.length >= 2
                                        ? `linear-gradient(135deg, ${palette[0]} 0%, ${palette[1]} 100%)`
                                        : palette[0];
                                return (
                                    <button
                                        key={`sheet-scene-${sc.key}`}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            for (const t of sc.targets) {
                                                onCommand(t.roomId, "scene.activate", {
                                                    scene_id: t.sceneId,
                                                });
                                            }
                                        }}
                                        className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs font-semibold whitespace-nowrap text-[var(--text-secondary)] transition hover:border-[var(--accent)] hover:text-[var(--text-primary)] active:scale-95"
                                    >
                                        {orbBg ? (
                                            <span
                                                className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                                                style={{ background: orbBg }}
                                            />
                                        ) : (
                                            <Sparkles className="h-3 w-3 text-[var(--accent)]" />
                                        )}
                                        <span>{sc.name}</span>
                                    </button>
                                );
                            })}
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    onOpenSavePreset();
                                }}
                                className="inline-flex h-8 shrink-0 cursor-pointer items-center gap-1 rounded-full border border-dashed border-[var(--border-strong)] px-2.5 text-xs font-semibold whitespace-nowrap text-[var(--text-muted)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                            >
                                <Plus className="h-3.5 w-3.5" />
                                <span>Save Preset</span>
                            </button>
                        </div>
                    </div>
                )}

                {/* Fixtures & Individual Lights Section (#3 + #5) */}
                <div className="space-y-2.5">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <span className="text-[11px] font-semibold uppercase tracking-wide text-[var(--text-muted)]">
                            Fixtures &amp; Lights ({reachableLights.length})
                        </span>
                        {reachableLights.length >= 2 && (
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setGroupingMode((v) => !v);
                                    setSelectedForGroup(new Set());
                                    setNewGroupName("");
                                }}
                                className={`inline-flex h-7 cursor-pointer items-center gap-1 rounded-full border px-2.5 text-xs font-semibold transition ${
                                    groupingMode
                                        ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] text-[var(--text-secondary)] hover:border-[var(--accent)]"
                                }`}
                            >
                                <Layers className="h-3 w-3" />
                                <span>{groupingMode ? "Cancel Group" : "Group Fixture"}</span>
                            </button>
                        )}
                    </div>

                    {/* 1-Tap Auto-Suggested Fixture Bundles (e.g. "Can 1..6") */}
                    {!groupingMode && suggestions.length > 0 && (
                        <div className="flex flex-wrap gap-1.5">
                            {suggestions.slice(0, 2).map((sug) => (
                                <button
                                    key={sug.name}
                                    type="button"
                                    onClick={async () => {
                                        hapticTap("medium");
                                        await onSaveFixture(sug.name, sug.light_ids);
                                        toast.ok(`Grouped ${sug.light_ids.length} lights as "${sug.name}"`);
                                    }}
                                    className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/40 bg-[var(--accent-soft)]/25 px-3 text-xs font-semibold text-[var(--accent)] transition hover:bg-[var(--accent-soft)]/45 active:scale-95"
                                >
                                    <Layers className="h-3.5 w-3.5" />
                                    <span>
                                        Bundle {sug.light_ids.length} &ldquo;{sug.name}&rdquo; lights?
                                    </span>
                                </button>
                            ))}
                        </div>
                    )}

                    {/* Manual Fixture Bundling Builder */}
                    {groupingMode && (
                        <div className="space-y-2.5 rounded-2xl border border-[var(--accent)]/45 bg-[var(--accent-soft)]/15 p-3">
                            <div className="text-xs font-medium text-[var(--text-primary)]">
                                Check 2+ lights below to bundle them into one fixture slider:
                            </div>
                            <div className="flex gap-2">
                                <input
                                    value={newGroupName}
                                    onChange={(e) => setNewGroupName(e.target.value)}
                                    placeholder="Fixture name (e.g. Ceiling Cans, Island Pendants)"
                                    className="h-9 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                                <Button
                                    size="sm"
                                    variant="primary"
                                    disabled={selectedForGroup.size < 2 || !newGroupName.trim()}
                                    onClick={() => void handleCreateFixture()}
                                >
                                    Save ({selectedForGroup.size})
                                </Button>
                            </div>
                        </div>
                    )}

                    {/* Grouped Fixtures (#3) */}
                    {liveFixtures.map(({ fixture, members }) => {
                        const litMembers = members.filter((m) => asBool(asState(m).on) === true);
                        const fixOn = litMembers.length > 0;
                        const fixBri =
                            litMembers.length > 0
                                ? Math.round(
                                      litMembers.reduce(
                                          (s, m) => s + (asNum(asState(m).brightness) ?? 100),
                                          0,
                                      ) / litMembers.length,
                                  )
                                : 0;
                        const [fr, fg, fb] = resolveLightRgb(litMembers[0] ?? members[0]!);
                        const isExpanded = expandedFixtures.has(fixture.id);

                        return (
                            <div
                                key={fixture.id}
                                className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3"
                            >
                                <div className="flex items-center justify-between gap-2">
                                    <button
                                        type="button"
                                        onClick={() => toggleFixtureExpanded(fixture.id)}
                                        className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                    >
                                        <span
                                            className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border font-mono text-xs font-bold"
                                            style={
                                                fixOn
                                                    ? {
                                                          borderColor: `rgba(${fr},${fg},${fb},0.6)`,
                                                          backgroundColor: `rgba(${fr},${fg},${fb},0.2)`,
                                                          color: `rgb(${fr},${fg},${fb})`,
                                                      }
                                                    : {
                                                          borderColor: "var(--border-subtle)",
                                                          backgroundColor: "var(--bg-subtle)",
                                                          color: "var(--text-muted)",
                                                      }
                                            }
                                        >
                                            {members.length}
                                        </span>
                                        <div className="min-w-0">
                                            <div className="flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)]">
                                                <span className="truncate">{fixture.name}</span>
                                                <span className="shrink-0 text-[var(--text-muted)]">
                                                    ({members.length})
                                                </span>
                                                {isExpanded ? (
                                                    <ChevronUp className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                ) : (
                                                    <ChevronDown className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                )}
                                            </div>
                                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                                {fixOn ? `On · ${fixBri}%` : "Off"} · Grouped fixture
                                            </div>
                                        </div>
                                    </button>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <button
                                            type="button"
                                            title="Ungroup fixture"
                                            aria-label={`Ungroup ${fixture.name}`}
                                            onClick={async () => {
                                                hapticTap("light");
                                                await onRemoveFixture(fixture.id);
                                                toast.ok(`Ungrouped "${fixture.name}"`);
                                            }}
                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--bg-subtle)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                        <IosSwitch
                                            size="sm"
                                            checked={fixOn}
                                            ariaLabel={`Toggle ${fixture.name}`}
                                            onChange={(next) => {
                                                hapticTap("light");
                                                for (const m of members) {
                                                    onCommand(m.id, "switch.set_state", { on: next });
                                                }
                                            }}
                                        />
                                    </div>
                                </div>

                                {fixOn && (
                                    <LuminousBrightnessBar
                                        compact
                                        value={fixBri}
                                        isOn={fixOn}
                                        label={fixture.name}
                                        rgb={[fr, fg, fb]}
                                        onCommit={(next) => {
                                            for (const m of members) {
                                                onCommand(m.id, "light.set_brightness", { brightness: next });
                                            }
                                        }}
                                    />
                                )}

                                {isExpanded && (
                                    <div className="grid grid-cols-1 gap-1.5 border-t border-[var(--border-subtle)]/70 pt-2 sm:grid-cols-2">
                                        {members.map((m) => {
                                            const mOn = asBool(asState(m).on) === true;
                                            const mBri = Math.round(asNum(asState(m).brightness) ?? 0);
                                            const [mr, mg, mb] = resolveLightRgb(m);
                                            return (
                                                <button
                                                    key={m.id}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        setActiveBulbId(m.id);
                                                    }}
                                                    className="flex cursor-pointer items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-2 text-xs transition hover:border-[var(--accent)]"
                                                >
                                                    <div className="flex min-w-0 items-center gap-2">
                                                        <span
                                                            className="h-2.5 w-2.5 shrink-0 rounded-full"
                                                            style={{
                                                                backgroundColor: mOn
                                                                    ? `rgb(${mr},${mg},${mb})`
                                                                    : "var(--text-muted)",
                                                                opacity: mOn ? 1 : 0.4,
                                                            }}
                                                        />
                                                        <span className="truncate font-medium text-[var(--text-primary)]">
                                                            {m.name}
                                                        </span>
                                                    </div>
                                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                        {mOn ? `${mBri || 100}%` : "Off"}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                )}
                            </div>
                        );
                    })}

                    {/* Standalone Reachable Lights (or all reachable lights while in Grouping Mode) */}
                    {(groupingMode ? reachableLights : standaloneReachable).map((light) => {
                        const lst = asState(light);
                        const lOn = asBool(lst.on) === true;
                        const lBri = Math.round(asNum(lst.brightness) ?? (lOn ? 100 : 0));
                        const [lr, lg, lb] = resolveLightRgb(light);
                        const checked = selectedForGroup.has(light.id);

                        return (
                            <div
                                key={light.id}
                                className={`flex items-center justify-between gap-2 rounded-2xl border px-3 py-2.5 transition ${
                                    groupingMode && checked
                                        ? "border-[var(--accent)] bg-[var(--accent-soft)]/20"
                                        : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75"
                                }`}
                            >
                                {groupingMode ? (
                                    <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5">
                                        <input
                                            type="checkbox"
                                            checked={checked}
                                            onChange={() => toggleGroupSelect(light.id)}
                                            className="h-4 w-4 accent-[var(--accent)]"
                                        />
                                        <span
                                            className="h-3.5 w-3.5 shrink-0 rounded-full"
                                            style={{
                                                backgroundColor: lOn
                                                    ? `rgb(${lr},${lg},${lb})`
                                                    : "var(--text-muted)",
                                            }}
                                        />
                                        <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                            {light.name}
                                        </span>
                                    </label>
                                ) : (
                                    <>
                                        <button
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                setActiveBulbId(light.id);
                                            }}
                                            className="group flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                        >
                                            <span
                                                className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl border"
                                                style={
                                                    lOn
                                                        ? {
                                                              borderColor: `rgba(${lr},${lg},${lb},0.6)`,
                                                              backgroundColor: `rgba(${lr},${lg},${lb},0.22)`,
                                                              color: `rgb(${lr},${lg},${lb})`,
                                                          }
                                                        : {
                                                              borderColor: "var(--border-subtle)",
                                                              backgroundColor: "var(--bg-subtle)",
                                                              color: "var(--text-muted)",
                                                          }
                                                }
                                            >
                                                <Lamp className="h-4 w-4" />
                                            </span>
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1 text-xs font-semibold text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                                                    <span className="truncate">{light.name}</span>
                                                    <ChevronRight className="h-3.5 w-3.5 shrink-0 opacity-50" />
                                                </div>
                                                <div className="text-[11.5px] text-[var(--text-muted)]">
                                                    {light.manufacturer ?? "Light"} ·{" "}
                                                    {lOn ? `On · ${lBri || 100}%` : "Off"}
                                                </div>
                                            </div>
                                        </button>
                                        <IosSwitch
                                            size="sm"
                                            checked={lOn}
                                            ariaLabel={`Toggle ${light.name}`}
                                            onChange={(next) => {
                                                hapticTap("light");
                                                onCommand(light.id, "switch.set_state", { on: next });
                                            }}
                                        />
                                    </>
                                )}
                            </div>
                        );
                    })}
                </div>

                {/* Collapsed "Off at wall switch" Pill (#6) */}
                {offlineLights.length > 0 && (
                    <div className="border-t border-[var(--border-subtle)]/70 pt-3">
                        <button
                            type="button"
                            onClick={() => {
                                hapticTap("light");
                                setShowOffline((v) => !v);
                            }}
                            className="inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] px-3 text-xs font-semibold text-[var(--status-warn)] transition active:scale-95"
                        >
                            <WifiOff className="h-3.5 w-3.5" />
                            <span>{offlineLights.length} off at wall switch</span>
                            {showOffline ? (
                                <ChevronUp className="h-3.5 w-3.5" />
                            ) : (
                                <ChevronDown className="h-3.5 w-3.5" />
                            )}
                        </button>
                        {showOffline && (
                            <div className="mt-2 space-y-1.5">
                                {offlineLights.map((ol) => (
                                    <div
                                        key={ol.id}
                                        className="flex items-center justify-between gap-2 rounded-xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 px-3 py-2 text-xs"
                                    >
                                        <button
                                            type="button"
                                            onClick={() => setActiveBulbId(ol.id)}
                                            className="min-w-0 flex-1 cursor-pointer truncate text-left font-medium text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                        >
                                            {ol.name}
                                            <span className="ml-1.5 text-[var(--text-muted)]">
                                                ({ol.manufacturer ?? "Light"})
                                            </span>
                                        </button>
                                        <Badge tone="warn">No Power</Badge>
                                    </div>
                                ))}
                            </div>
                        )}
                    </div>
                )}
            </div>
        </ModalDialog>
    );
}
