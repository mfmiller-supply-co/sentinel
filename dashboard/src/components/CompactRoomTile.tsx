import { memo, useRef, useState } from "react";
import { ChevronRight, Lightbulb, WifiOff } from "lucide-react";
import type { Resource } from "../api/client";
import { useOptimisticValue } from "../hooks/useOptimisticValue";
import { hapticTap } from "../pwa/nativeCapabilities";
import { asBool, asNum, asState, hasCap, isLightReachable, resolveLightRgb } from "./LightControls";

export interface CompactRoomTileData {
    id: string;
    key: string;
    name: string;
    primaryRoom: Resource;
    rooms: Resource[];
    memberLights: Resource[];
    providers: string[];
}

/**
 * High-density 2-up mobile room tile with direct horizontal slide-to-dim,
 * instant luminous power orb toggle, and 1-tap open into the Room Control Sheet.
 */
export const CompactRoomTile = memo(function CompactRoomTile({
    unified,
    floorLabel,
    fixtureCount = 0,
    onTogglePower,
    onSetBrightness,
    onOpenSheet,
}: {
    unified: CompactRoomTileData;
    floorLabel?: string;
    fixtureCount?: number;
    onTogglePower: (next: boolean) => void;
    onSetBrightness: (pct: number) => void;
    onOpenSheet: () => void;
}) {
    const memberLights = unified.memberLights;
    const reachableMembers = memberLights.filter((l) => isLightReachable(l));
    const litMembers = reachableMembers.filter((l) => asBool(asState(l).on) === true);
    const offlineCount = memberLights.length - reachableMembers.length;
    const allOffline = memberLights.length > 0 && offlineCount === memberLights.length;

    const serverOn =
        memberLights.length > 0
            ? litMembers.length > 0
            : unified.rooms.some((rm) => asBool(asState(rm).on) === true);
    const serverBri =
        litMembers.length > 0
            ? Math.round(
                  litMembers.reduce((sum, l) => sum + (asNum(asState(l).brightness) ?? 100), 0) /
                      litMembers.length,
              )
            : Math.round(asNum(asState(unified.primaryRoom).brightness) ?? (serverOn ? 100 : 0));

    const [isOn, setOptOn] = useOptimisticValue<boolean>(serverOn, 2500);
    const [brightness, setOptBri] = useOptimisticValue<number>(serverBri, 2500);
    const [dragPct, setDragPct] = useState<number | null>(null);
    const orbLongPressRef = useRef<number | null>(null);
    const orbLongPressTriggeredRef = useRef(false);

    const tileRef = useRef<HTMLDivElement | null>(null);
    const dragRef = useRef<{
        pointerId: number;
        startX: number;
        startY: number;
        active: boolean;
        aborted: boolean;
        lastTickBucket: number;
        latestPct: number;
    } | null>(null);
    const suppressNextClickRef = useRef(false);

    const activeColorMember =
        litMembers.find((l) => hasCap(l, "color_control")) ??
        litMembers[0] ??
        memberLights.find((l) => hasCap(l, "color_control")) ??
        memberLights[0];
    const [r, g, b] = activeColorMember
        ? resolveLightRgb(activeColorMember)
        : ([250, 189, 47] as [number, number, number]);

    const effectiveOn = allOffline ? false : dragPct !== null ? dragPct > 0 : isOn;
    const displayBri = dragPct ?? (effectiveOn ? brightness || 100 : 0);

    const handlePointerDown = (e: React.PointerEvent<HTMLDivElement>) => {
        if (allOffline) return;
        const target = e.target as HTMLElement | null;
        if (target?.closest("[data-room-orb]")) return;
        dragRef.current = {
            pointerId: e.pointerId,
            startX: e.clientX,
            startY: e.clientY,
            active: false,
            aborted: false,
            lastTickBucket: Math.floor(displayBri / 10),
            latestPct: displayBri || 50,
        };
    };

    const handlePointerMove = (e: React.PointerEvent<HTMLDivElement>) => {
        const d = dragRef.current;
        if (!d || d.aborted || d.pointerId !== e.pointerId) return;
        const dx = e.clientX - d.startX;
        const dy = e.clientY - d.startY;

        if (!d.active) {
            if (Math.abs(dy) > 10 && Math.abs(dy) > Math.abs(dx)) {
                d.aborted = true;
                return;
            }
            if (Math.abs(dx) >= 10 && Math.abs(dx) > Math.abs(dy) * 1.2) {
                d.active = true;
                try {
                    tileRef.current?.setPointerCapture(e.pointerId);
                } catch {
                    // Pointer capture may fail if synthetic event
                }
            } else {
                return;
            }
        }

        const rect = tileRef.current?.getBoundingClientRect();
        if (!rect || rect.width <= 0) return;
        const pct = Math.max(5, Math.min(100, Math.round(((e.clientX - rect.left) / rect.width) * 100)));
        d.latestPct = pct;
        setDragPct(pct);
        const bucket = Math.floor(pct / 10);
        if (bucket !== d.lastTickBucket) {
            d.lastTickBucket = bucket;
            hapticTap("light");
        }
    };

    const finishDrag = (e: React.PointerEvent<HTMLDivElement>, cancelled: boolean) => {
        const d = dragRef.current;
        dragRef.current = null;
        if (!d) return;
        if (d.active) {
            try {
                if (tileRef.current?.hasPointerCapture(e.pointerId)) {
                    tileRef.current.releasePointerCapture(e.pointerId);
                }
            } catch {
                // ignore
            }
            suppressNextClickRef.current = true;
            window.setTimeout(() => {
                suppressNextClickRef.current = false;
            }, 80);
            const committed = d.latestPct;
            setDragPct(null);
            if (!cancelled) {
                setOptOn(true);
                setOptBri(committed);
                hapticTap("light");
                onSetBrightness(committed);
            }
        }
    };

    return (
        <div
            ref={tileRef}
            data-light-tile={unified.primaryRoom.id}
            data-light-rgb={`${r},${g},${b}`}
            onPointerDown={handlePointerDown}
            onPointerMove={handlePointerMove}
            onPointerUp={(e) => finishDrag(e, false)}
            onPointerCancel={(e) => finishDrag(e, true)}
            style={{
                touchAction: "pan-y",
                borderColor: allOffline
                    ? "color-mix(in srgb, var(--status-warn) 38%, transparent)"
                    : effectiveOn
                      ? `rgba(${r},${g},${b},0.52)`
                      : "var(--border-subtle)",
                backgroundColor: "var(--bg-surface)",
            }}
            className={`group relative flex min-h-[112px] min-w-0 select-none flex-col justify-between overflow-hidden rounded-[22px] border p-3.5 shadow-[var(--shadow-sm)] transition-colors ${
                allOffline ? "border-dashed opacity-80" : ""
            }`}
        >
            {/* Direct Slide-to-Dim Luminous Fill */}
            <div
                aria-hidden="true"
                className="pointer-events-none absolute inset-y-0 left-0 transition-[width] duration-75"
                style={{
                    width: `${effectiveOn ? displayBri : 0}%`,
                    background: `linear-gradient(90deg, rgba(${r},${g},${b},0.28) 0%, rgba(${r},${g},${b},0.10) 100%)`,
                }}
            />

            {/* Top Row: Power Orb + Live Percentage */}
            <div className="relative z-10 flex items-start justify-between gap-2">
                <button
                    type="button"
                    data-room-orb="true"
                    aria-pressed={effectiveOn}
                    disabled={allOffline}
                    onPointerDown={(e) => {
                        e.stopPropagation();
                        if (allOffline) return;
                        orbLongPressTriggeredRef.current = false;
                        if (orbLongPressRef.current !== null) {
                            window.clearTimeout(orbLongPressRef.current);
                        }
                        orbLongPressRef.current = window.setTimeout(() => {
                            orbLongPressRef.current = null;
                            orbLongPressTriggeredRef.current = true;
                            hapticTap("medium");
                            onOpenSheet();
                        }, 400);
                    }}
                    onPointerUp={() => {
                        if (orbLongPressRef.current !== null) {
                            window.clearTimeout(orbLongPressRef.current);
                            orbLongPressRef.current = null;
                        }
                    }}
                    onPointerCancel={() => {
                        if (orbLongPressRef.current !== null) {
                            window.clearTimeout(orbLongPressRef.current);
                            orbLongPressRef.current = null;
                        }
                    }}
                    onClick={(e) => {
                        e.stopPropagation();
                        if (orbLongPressTriggeredRef.current) {
                            orbLongPressTriggeredRef.current = false;
                            return;
                        }
                        if (allOffline) return;
                        const next = !effectiveOn;
                        hapticTap("light");
                        setOptOn(next);
                        if (next && brightness === 0) setOptBri(100);
                        onTogglePower(next);
                    }}
                    aria-label={effectiveOn ? `Turn off ${unified.name}` : `Turn on ${unified.name}`}
                    className="flex h-10 w-10 shrink-0 cursor-pointer items-center justify-center rounded-2xl border transition active:scale-95 disabled:cursor-default"
                    style={
                        allOffline
                            ? {
                                  borderColor: "color-mix(in srgb, var(--status-warn) 42%, transparent)",
                                  backgroundColor: "var(--status-warn-bg)",
                                  color: "var(--status-warn)",
                              }
                            : effectiveOn
                              ? {
                                    borderColor: `rgba(${r},${g},${b},0.65)`,
                                    backgroundColor: `rgba(${r},${g},${b},0.24)`,
                                    color: `rgb(${r},${g},${b})`,
                                    boxShadow: `0 0 18px rgba(${r},${g},${b},0.35)`,
                                }
                              : {
                                    borderColor: "var(--border-subtle)",
                                    backgroundColor: "var(--bg-subtle)",
                                    color: "var(--text-muted)",
                                }
                    }
                >
                    {allOffline ? <WifiOff className="h-4.5 w-4.5" /> : <Lightbulb className="h-5 w-5" />}
                </button>

                <span
                    className={`font-mono text-xs font-bold tabular-nums ${
                        effectiveOn ? "text-[var(--text-primary)]" : "text-[var(--text-muted)]"
                    }`}
                >
                    {allOffline ? "Offline" : effectiveOn ? `${displayBri}%` : "Off"}
                </span>
            </div>

            {/* Bottom Row: Room Name + Compact Status -> Tap Opens Room Control Sheet */}
            <button
                type="button"
                onClick={() => {
                    if (suppressNextClickRef.current) return;
                    hapticTap("light");
                    onOpenSheet();
                }}
                aria-label={`Adjust ${unified.name}`}
                className="relative z-10 mt-2.5 flex w-full cursor-pointer items-end justify-between gap-1 text-left focus:outline-none"
            >
                <div className="min-w-0">
                    <div className="truncate text-[14.5px] leading-tight font-semibold tracking-tight text-[var(--text-primary)] group-hover:text-[var(--accent)]">
                        {unified.name}
                    </div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-muted)]">
                        <span className="font-mono tabular-nums">
                            {memberLights.length > 0
                                ? `${litMembers.length}/${reachableMembers.length}`
                                : effectiveOn
                                  ? "On"
                                  : "Off"}
                        </span>
                        {fixtureCount > 0 && (
                            <span className="rounded bg-[var(--bg-canvas)]/75 px-1.5 py-0.5 text-[10px] font-semibold">
                                {fixtureCount} {fixtureCount === 1 ? "grp" : "grps"}
                            </span>
                        )}
                        {offlineCount > 0 && (
                            <span className="text-[var(--status-warn)]">· {offlineCount} off</span>
                        )}
                        {floorLabel && offlineCount === 0 && fixtureCount === 0 && (
                            <span className="hidden truncate sm:inline">· {floorLabel}</span>
                        )}
                    </div>
                </div>
                <ChevronRight className="h-4 w-4 shrink-0 text-[var(--text-muted)] opacity-60 transition-transform group-hover:translate-x-0.5 group-hover:text-[var(--accent)]" />
            </button>
        </div>
    );
});
