import { useEffect, useMemo, useState } from "react";
import { createPortal } from "react-dom";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, ArrowUpRight, ChevronRight, Lightbulb, Palette, Sparkles, Sun, X } from "lucide-react";
import { api, type Resource } from "../api/client";
import { useSwipeToDismiss } from "../hooks/useSwipeToDismiss";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import {
    COLOR_SWATCHES,
    COLOR_TEMP_PRESETS,
    ColorWheelPad,
    KelvinTempBar,
    LuminousBrightnessBar,
    QUICK_BRIGHTNESS,
    applyOptimisticLightCommand,
    asBool,
    asNum,
    asState,
    getLightBadgeContrastInk,
    getLightGroupMembers,
    hasCap,
    isLightGroupReachable,
    isLightReachable,
    resolveLightRgb,
    rgbToHsv,
    type HueScene,
} from "./LightControls";
import { IosSwitch } from "./ui";

export interface LightControlDrawerProps {
    /** Currently opened light or room (`light_group`) ID, or null when closed. */
    resourceId: string | null;
    /** Full resources list (live from React Query cache). */
    resources: Resource[];
    onClose: () => void;
}

/**
 * Tactile iOS detent bottom drawer for adjusting a Room (`light_group`) or individual Light:
 * - Instant power switch + live-colored header orb (matching real bulb RGB/Kelvin)
 * - Full-width LuminousBrightnessBar + quick-dim percentage pills
 * - Hue Scenes (when present on a room)
 * - White Temperature presets + continuous Kelvin bar, and Color swatches + 2D Hue×Sat canvas
 * - Member bulbs drill-down when adjusting a Room (tap any lamp to dial it in individually)
 */
export function LightControlDrawer({ resourceId, resources, onClose }: LightControlDrawerProps) {
    const qc = useQueryClient();
    const [drilledLightId, setDrilledLightId] = useState<string | null>(null);
    const [colorTab, setColorTab] = useState<"white" | "color">("white");

    // Reset drill-down whenever the root drawer target changes or closes
    const [prevRootId, setPrevRootId] = useState<string | null>(resourceId);
    if (prevRootId !== resourceId) {
        setPrevRootId(resourceId);
        setDrilledLightId(null);
    }

    const individualLights = useMemo(
        () => resources.filter((r) => String(r.kind) === "light" || String(r.kind) === "floodlight"),
        [resources],
    );

    const rootResource = useMemo(
        () => (resourceId ? (resources.find((r) => r.id === resourceId) ?? null) : null),
        [resourceId, resources],
    );

    const activeResource = useMemo(() => {
        if (!rootResource) return null;
        if (drilledLightId) {
            return resources.find((r) => r.id === drilledLightId) ?? rootResource;
        }
        return rootResource;
    }, [rootResource, drilledLightId, resources]);

    const open = activeResource !== null;

    const swipe = useSwipeToDismiss({
        onDismiss: onClose,
        enabled: open,
        enableDetents: true,
        initialDetent: "large",
        mediumPeekRatio: 0.14,
        mobileOnly: false,
    });

    useEffect(() => {
        if (!open) return;
        const onKeyDown = (e: KeyboardEvent) => {
            if (e.key === "Escape") {
                e.preventDefault();
                onClose();
            }
        };
        window.addEventListener("keydown", onKeyDown);
        return () => window.removeEventListener("keydown", onKeyDown);
    }, [open, onClose]);

    const cmdMut = useMutation({
        mutationFn: ({
            targetId,
            command,
            input,
        }: {
            targetId: string;
            command: string;
            input: Record<string, unknown>;
        }) =>
            api.executeCommand({
                resource_id: targetId,
                command_name: command,
                input,
            }),
        onMutate: (vars) => {
            void qc.cancelQueries({ queryKey: ["resources"] });
            const previous = qc.getQueryData<Resource[]>(["resources"]);
            qc.setQueryData<Resource[]>(["resources"], (old) =>
                applyOptimisticLightCommand(old, {
                    command_name: vars.command,
                    resource_id: vars.targetId,
                    input: vars.input,
                }),
            );
            return { previous };
        },
        onError: (err, _vars, ctx) => {
            if (ctx?.previous) {
                qc.setQueryData(["resources"], ctx.previous);
            }
            toast.err(err instanceof Error ? err.message : "Light command failed");
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    if (!activeResource) return null;

    const isGroup = String(activeResource.kind) === "light_group";
    const memberLights = isGroup ? getLightGroupMembers(activeResource, individualLights) : [];
    const reachable = isGroup
        ? isLightGroupReachable(activeResource, individualLights)
        : isLightReachable(activeResource);
    const st = asState(activeResource);
    const litMembers = memberLights.filter((m) => isLightReachable(m) && asBool(asState(m).on) === true);
    const isOn = !reachable
        ? false
        : memberLights.length > 0
          ? litMembers.length > 0
          : asBool(st.on) === true;

    const brightness =
        memberLights.length > 0 && litMembers.length > 0
            ? Math.round(
                  litMembers.reduce((sum, m) => sum + (asNum(asState(m).brightness) ?? 100), 0) /
                      litMembers.length,
              )
            : Math.round(asNum(st.brightness) ?? (isOn ? 100 : 0));

    const rgb = resolveLightRgb(activeResource, individualLights);
    const [r, g, b] = rgb;
    const badgeInk = getLightBadgeContrastInk(rgb);
    const [derivedHue, derivedSat] = rgbToHsv(r, g, b);

    const activeColorSource =
        litMembers.find((m) => hasCap(m, "color_control")) ??
        litMembers[0] ??
        memberLights.find((m) => hasCap(m, "color_control")) ??
        memberLights[0] ??
        activeResource;
    const srcState = asState(activeColorSource);
    const currentK = asNum(st.color_temp_k) ?? asNum(srcState.color_temp_k);
    const currentHue = asNum(st.hue) ?? asNum(srcState.hue) ?? derivedHue;
    const currentSat = asNum(st.saturation) ?? asNum(srcState.saturation) ?? derivedSat;
    const colorMode =
        (typeof st.color_mode === "string" ? st.color_mode : null) ??
        (typeof srcState.color_mode === "string" ? srcState.color_mode : null);

    const supportsDim =
        hasCap(activeResource, "dimmable") || memberLights.some((m) => hasCap(m, "dimmable")) || isGroup;
    const supportsCT =
        hasCap(activeResource, "color_temp_control") ||
        memberLights.some((m) => hasCap(m, "color_temp_control"));
    const supportsColor =
        hasCap(activeResource, "color_control") || memberLights.some((m) => hasCap(m, "color_control"));

    const scenes = Array.isArray(st.scenes) ? (st.scenes as HueScene[]) : [];
    const activeSceneId = typeof st.active_scene === "string" ? st.active_scene : null;
    const effectiveTab: "white" | "color" =
        supportsCT && supportsColor ? colorTab : supportsColor ? "color" : "white";

    const dispatch = (command: string, input: Record<string, unknown>, targetId = activeResource.id) => {
        if (targetId === activeResource.id && isGroup && memberLights.length > 0) {
            const reqCap =
                command === "light.set_color"
                    ? "color_control"
                    : command === "light.set_color_temp"
                      ? "color_temp_control"
                      : null;
            if (reqCap && !hasCap(activeResource, reqCap)) {
                const capableMembers = memberLights.filter((m) => hasCap(m, reqCap));
                for (const m of capableMembers) {
                    cmdMut.mutate({ targetId: m.id, command, input });
                }
                return;
            }
        }
        cmdMut.mutate({ targetId, command, input });
    };

    const statusLine = !reachable
        ? "Offline · Off at switch"
        : isOn
          ? [
                supportsDim ? `${brightness || 100}%` : "On",
                currentK !== null && colorMode === "ct" ? `${Math.round(currentK)}K` : null,
                isGroup && memberLights.length > 0
                    ? `${litMembers.length} of ${memberLights.length} on`
                    : null,
            ]
                .filter(Boolean)
                .join(" · ")
          : isGroup && memberLights.length > 0
            ? `Off · ${memberLights.length} ${memberLights.length === 1 ? "light" : "lights"}`
            : "Off";

    const content = (
        <div
            className="fixed inset-0 z-[85]"
            role="dialog"
            aria-modal="true"
            aria-label={`Adjust ${activeResource.name}`}
        >
            <div
                ref={swipe.overlayRef}
                className="sentinel-backdrop-in fixed inset-0 bg-black/55"
                onClick={swipe.dismissAnimated}
                aria-hidden="true"
            />
            <div
                ref={swipe.sheetRef}
                className="sentinel-glass-sheet fixed inset-x-0 bottom-0 z-10 mx-auto flex max-h-[88dvh] w-full max-w-[520px] flex-col rounded-t-[24px] pb-[max(1.25rem,env(safe-area-inset-bottom,0px))]"
                style={
                    isOn
                        ? {
                              backgroundImage: `radial-gradient(ellipse at 18% 0%, rgba(${r},${g},${b},0.16), transparent 58%)`,
                          }
                        : undefined
                }
            >
                {/* Drag Handle + Header */}
                <div
                    ref={swipe.handleRef}
                    style={{ touchAction: "none" }}
                    className="shrink-0 cursor-grab select-none"
                >
                    <div className="flex justify-center pt-2.5 pb-1" aria-hidden="true">
                        <span className="h-1.5 w-10 rounded-full bg-[var(--border-strong)]" />
                    </div>

                    {drilledLightId && rootResource && (
                        <div className="px-5 pt-1">
                            <button
                                type="button"
                                onClick={() => {
                                    hapticTap("light");
                                    setDrilledLightId(null);
                                }}
                                className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-2.5 py-1 text-[11.5px] font-semibold text-[var(--text-secondary)] active:scale-95"
                            >
                                <ArrowLeft className="h-3 w-3" />
                                <span>Back to {rootResource.name}</span>
                            </button>
                        </div>
                    )}

                    <div className="flex items-center justify-between gap-3 border-b border-[var(--border-subtle)]/70 px-5 py-3">
                        <div className="flex min-w-0 flex-1 items-center gap-3">
                            <span
                                className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl border transition-all"
                                style={
                                    isOn
                                        ? {
                                              borderColor: `rgba(${r},${g},${b},0.75)`,
                                              backgroundColor: `rgb(${r},${g},${b})`,
                                              color: badgeInk,
                                              boxShadow: `0 0 22px rgba(${r},${g},${b},0.42)`,
                                          }
                                        : {
                                              borderColor: "var(--border-subtle)",
                                              backgroundColor: "var(--bg-subtle)",
                                              color: "var(--text-muted)",
                                          }
                                }
                            >
                                <Lightbulb className="h-5 w-5" />
                            </span>
                            <div className="min-w-0 flex-1">
                                <div className="truncate text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                    {activeResource.name}
                                </div>
                                <div className="truncate font-mono text-[11.5px] tabular-nums text-[var(--text-muted)]">
                                    {statusLine}
                                </div>
                            </div>
                        </div>

                        <div className="flex shrink-0 items-center gap-2.5">
                            <IosSwitch
                                checked={isOn}
                                disabled={!reachable}
                                ariaLabel={`Toggle ${activeResource.name}`}
                                onChange={(next) => {
                                    hapticTap("light");
                                    dispatch("switch.set_state", { on: next });
                                }}
                            />
                            <button
                                type="button"
                                onClick={swipe.dismissAnimated}
                                aria-label="Close light controls"
                                className="flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl bg-[var(--bg-subtle)] text-[var(--text-muted)] active:scale-95"
                            >
                                <X className="h-4.5 w-4.5" />
                            </button>
                        </div>
                    </div>
                </div>

                {/* Scrollable Body */}
                <div
                    ref={swipe.bodyRef}
                    className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-5 pt-4 pb-10"
                >
                    {/* Brightness Slider + Quick Dim Pills */}
                    {supportsDim && reachable && (
                        <div className="space-y-2.5">
                            <LuminousBrightnessBar
                                value={brightness}
                                isOn={isOn}
                                label={activeResource.name}
                                rgb={rgb}
                                onCommit={(pct) => dispatch("light.set_brightness", { brightness: pct })}
                            />
                            <div className="grid grid-cols-4 gap-1.5">
                                {QUICK_BRIGHTNESS.map((pct) => {
                                    const active = isOn && Math.abs(brightness - pct) <= 4;
                                    return (
                                        <button
                                            key={pct}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                dispatch("light.set_brightness", { brightness: pct });
                                            }}
                                            className={`h-9 cursor-pointer rounded-xl border font-mono text-[12px] font-semibold tabular-nums transition active:scale-95 ${
                                                active
                                                    ? "border-[var(--border-strong)] bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 text-[var(--text-secondary)]"
                                            }`}
                                            style={
                                                active
                                                    ? {
                                                          borderColor: `rgba(${r},${g},${b},0.65)`,
                                                          backgroundColor: `rgba(${r},${g},${b},0.16)`,
                                                      }
                                                    : undefined
                                            }
                                        >
                                            {pct}%
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* Room Scenes (Hue / LIFX) */}
                    {scenes.length > 0 && reachable && (
                        <div className="space-y-2">
                            <div className="flex items-center gap-1.5 text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                                <Sparkles className="h-3 w-3" />
                                <span>Scenes</span>
                            </div>
                            <div className="no-scrollbar -mx-1 flex flex-nowrap gap-1.5 overflow-x-auto px-1 pb-0.5">
                                {scenes.slice(0, 12).map((sc) => {
                                    const isActive = activeSceneId === sc.id;
                                    return (
                                        <button
                                            key={sc.id}
                                            type="button"
                                            onClick={() => {
                                                hapticTap("light");
                                                dispatch("scene.activate", { scene_id: sc.id });
                                            }}
                                            className={`inline-flex h-9 shrink-0 cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[12px] font-semibold transition active:scale-95 ${
                                                isActive
                                                    ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {sc.colors && sc.colors.length > 0 && (
                                                <span className="flex -space-x-1" aria-hidden="true">
                                                    {sc.colors.slice(0, 3).map((c, idx) => (
                                                        <span
                                                            key={`${sc.id}-${idx}`}
                                                            className="h-2.5 w-2.5 rounded-full border border-[var(--bg-surface)]"
                                                            style={{ backgroundColor: c }}
                                                        />
                                                    ))}
                                                </span>
                                            )}
                                            <span>{sc.name}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    )}

                    {/* White Temperature & Color Picker */}
                    {(supportsCT || supportsColor) && reachable && (
                        <div className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 p-3.5">
                            {supportsCT && supportsColor && (
                                <div className="grid grid-cols-2 gap-1 rounded-xl bg-[var(--bg-subtle)] p-1">
                                    <button
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setColorTab("white");
                                        }}
                                        className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12px] font-semibold transition ${
                                            effectiveTab === "white"
                                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                                : "text-[var(--text-muted)]"
                                        }`}
                                    >
                                        <Sun className="h-3.5 w-3.5" />
                                        <span>White</span>
                                    </button>
                                    <button
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setColorTab("color");
                                        }}
                                        className={`inline-flex h-8 cursor-pointer items-center justify-center gap-1.5 rounded-lg text-[12px] font-semibold transition ${
                                            effectiveTab === "color"
                                                ? "bg-[var(--bg-surface)] text-[var(--text-primary)] shadow-xs"
                                                : "text-[var(--text-muted)]"
                                        }`}
                                    >
                                        <Palette className="h-3.5 w-3.5" />
                                        <span>Color</span>
                                    </button>
                                </div>
                            )}

                            {effectiveTab === "white" && supportsCT && (
                                <div className="space-y-3">
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {COLOR_TEMP_PRESETS.map((preset) => {
                                            const active =
                                                colorMode === "ct" &&
                                                currentK !== null &&
                                                Math.abs(currentK - preset.k) <= 220;
                                            return (
                                                <button
                                                    key={preset.label}
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        dispatch("light.set_color_temp", {
                                                            color_temp_k: preset.k,
                                                        });
                                                    }}
                                                    className={`flex cursor-pointer flex-col items-center gap-1 rounded-xl border px-2 py-2 transition active:scale-95 ${
                                                        active
                                                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50"
                                                            : "border-[var(--border-subtle)] bg-[var(--bg-surface)]"
                                                    }`}
                                                >
                                                    <span
                                                        className="h-5 w-5 rounded-full border border-black/15 shadow-xs"
                                                        style={{ backgroundColor: preset.swatch }}
                                                    />
                                                    <span className="text-[11px] font-semibold text-[var(--text-primary)]">
                                                        {preset.label}
                                                    </span>
                                                </button>
                                            );
                                        })}
                                    </div>
                                    <KelvinTempBar
                                        currentK={currentK}
                                        label={activeResource.name}
                                        onCommitK={(k) =>
                                            dispatch("light.set_color_temp", { color_temp_k: k })
                                        }
                                    />
                                </div>
                            )}

                            {effectiveTab === "color" && supportsColor && (
                                <div className="space-y-3">
                                    <div className="grid grid-cols-4 gap-1.5">
                                        {COLOR_SWATCHES.map((sw) => (
                                            <button
                                                key={sw.name}
                                                type="button"
                                                onClick={() => {
                                                    hapticTap("light");
                                                    dispatch("light.set_color", {
                                                        hue: sw.hue,
                                                        saturation: sw.sat,
                                                    });
                                                }}
                                                className="flex cursor-pointer flex-col items-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-1.5 py-2 text-center transition active:scale-95"
                                            >
                                                <span
                                                    className="h-5 w-5 shrink-0 rounded-full border border-black/15 shadow-xs"
                                                    style={{ backgroundColor: sw.hex }}
                                                />
                                                <span className="max-w-full truncate text-[10.5px] font-semibold text-[var(--text-primary)]">
                                                    {sw.name === "Warm White" ? "Warm" : sw.name}
                                                </span>
                                            </button>
                                        ))}
                                    </div>
                                    <ColorWheelPad
                                        currentHue={currentHue}
                                        currentSat={currentSat}
                                        label={activeResource.name}
                                        onCommit={(hue, saturation) =>
                                            dispatch("light.set_color", { hue, saturation })
                                        }
                                    />
                                </div>
                            )}
                        </div>
                    )}

                    {/* Room Member Bulbs (drill-in to individual lamps) */}
                    {isGroup && memberLights.length > 0 && (
                        <div className="space-y-2">
                            <div className="text-[11px] font-semibold uppercase tracking-[0.09em] text-[var(--text-muted)]">
                                Lights in {activeResource.name} ({memberLights.length})
                            </div>
                            <div className="space-y-1.5">
                                {[...memberLights]
                                    .sort((left, right) => left.name.localeCompare(right.name))
                                    .map((bulb) => {
                                        const bst = asState(bulb);
                                        const bReachable = isLightReachable(bulb);
                                        const bOn = bReachable && asBool(bst.on) === true;
                                        const bBri = asNum(bst.brightness);
                                        const bRgb = resolveLightRgb(bulb);
                                        const [br, bg, bb] = bRgb;
                                        const bInk = getLightBadgeContrastInk(bRgb);
                                        return (
                                            <div
                                                key={bulb.id}
                                                className="flex items-center justify-between gap-2.5 rounded-2xl border px-3 py-2.5 transition"
                                                style={
                                                    bOn
                                                        ? {
                                                              borderColor: `rgba(${br},${bg},${bb},0.42)`,
                                                              background: `linear-gradient(95deg, rgba(${br},${bg},${bb},0.12), transparent 68%), var(--bg-canvas)`,
                                                          }
                                                        : {
                                                              borderColor: "var(--border-subtle)",
                                                              backgroundColor: "var(--bg-canvas)",
                                                          }
                                                }
                                            >
                                                <button
                                                    type="button"
                                                    onClick={() => {
                                                        hapticTap("light");
                                                        setDrilledLightId(bulb.id);
                                                    }}
                                                    className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 text-left"
                                                >
                                                    <span
                                                        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border"
                                                        style={
                                                            bOn
                                                                ? {
                                                                      borderColor: `rgba(${br},${bg},${bb},0.7)`,
                                                                      backgroundColor: `rgb(${br},${bg},${bb})`,
                                                                      color: bInk,
                                                                  }
                                                                : {
                                                                      borderColor: "var(--border-subtle)",
                                                                      backgroundColor: "var(--bg-subtle)",
                                                                      color: "var(--text-muted)",
                                                                  }
                                                        }
                                                    >
                                                        <Lightbulb className="h-4 w-4" />
                                                    </span>
                                                    <span className="min-w-0 flex-1">
                                                        <span className="flex items-center gap-1">
                                                            <span className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                                                {bulb.name}
                                                            </span>
                                                            <ChevronRight className="h-3.5 w-3.5 shrink-0 text-[var(--text-muted)]" />
                                                        </span>
                                                        <span className="block truncate font-mono text-[11px] tabular-nums text-[var(--text-muted)]">
                                                            {!bReachable
                                                                ? "No Power"
                                                                : bOn
                                                                  ? bBri !== null
                                                                      ? `On · ${Math.round(bBri)}%`
                                                                      : "On"
                                                                  : "Off"}
                                                        </span>
                                                    </span>
                                                </button>
                                                <IosSwitch
                                                    size="sm"
                                                    checked={bOn}
                                                    disabled={!bReachable}
                                                    ariaLabel={`Toggle ${bulb.name}`}
                                                    onChange={(next) => {
                                                        hapticTap("light");
                                                        dispatch("switch.set_state", { on: next }, bulb.id);
                                                    }}
                                                />
                                            </div>
                                        );
                                    })}
                            </div>
                        </div>
                    )}

                    {/* Quiet Footer Link */}
                    <div className="flex items-center justify-between border-t border-[var(--border-subtle)]/70 pt-3">
                        <Link
                            to="/resources/$resourceId"
                            params={{ resourceId: activeResource.id }}
                            onClick={onClose}
                            className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--text-secondary)] hover:text-[var(--accent)]"
                        >
                            <span>Device Details</span>
                            <ArrowUpRight className="h-3.5 w-3.5" />
                        </Link>
                        <Link
                            to="/lights"
                            onClick={onClose}
                            className="inline-flex items-center gap-1 text-[12px] font-semibold text-[var(--accent)]"
                        >
                            <span>All Lights</span>
                            <ChevronRight className="h-3.5 w-3.5" />
                        </Link>
                    </div>
                </div>
            </div>
        </div>
    );

    if (typeof document === "undefined") return content;
    return createPortal(content, document.body);
}
