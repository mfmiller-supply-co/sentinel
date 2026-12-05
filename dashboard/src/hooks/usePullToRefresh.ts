import { useEffect, useRef, useState, type RefObject } from "react";
import { hapticTap } from "../pwa/nativeCapabilities";

export interface PullToRefreshState {
    pullPx: number;
    progress: number;
    armed: boolean;
    refreshing: boolean;
}

const THRESHOLD_PX = 64;
const MAX_PULL_PX = 96;

/**
 * Native-style rubber-band Pull-to-Refresh for standalone iOS/Android PWAs
 * (where `overscroll-behavior-y: none` disables the browser's built-in reload gesture).
 */
export function usePullToRefresh({
    scrollRef,
    enabled,
    onRefresh,
}: {
    scrollRef: RefObject<HTMLElement | null>;
    enabled: boolean;
    onRefresh: () => Promise<void> | void;
}): PullToRefreshState {
    const [pullPx, setPullPx] = useState(0);
    const [refreshing, setRefreshing] = useState(false);
    const onRefreshRef = useRef(onRefresh);
    useEffect(() => {
        onRefreshRef.current = onRefresh;
    }, [onRefresh]);

    const refreshingRef = useRef(false);
    const dragRef = useRef<{
        startX: number;
        startY: number;
        active: boolean;
        aborted: boolean;
        armed: boolean;
        pullPx: number;
    } | null>(null);

    useEffect(() => {
        const el = scrollRef.current;
        if (!el || !enabled) {
            return;
        }

        const onTouchStart = (e: TouchEvent) => {
            if (refreshingRef.current || e.touches.length !== 1) return;
            if (el.scrollTop > 2) return;
            // Don't hijack touches inside modals, drawers, range sliders, or scroll-locked controls
            const target = e.target instanceof Element ? e.target : null;
            if (
                target?.closest(
                    "[role='dialog'], [role='slider'], input, textarea, select, [data-ptr-ignore='true']",
                )
            ) {
                return;
            }
            const t = e.touches[0];
            if (!t) return;
            dragRef.current = {
                startX: t.clientX,
                startY: t.clientY,
                active: false,
                aborted: false,
                armed: false,
                pullPx: 0,
            };
        };

        const onTouchMove = (e: TouchEvent) => {
            const drag = dragRef.current;
            if (!drag || drag.aborted || e.touches.length !== 1) return;
            const t = e.touches[0];
            if (!t) return;
            const dx = t.clientX - drag.startX;
            const dy = t.clientY - drag.startY;

            if (!drag.active) {
                if (el.scrollTop > 2 || dy < -4) {
                    drag.aborted = true;
                    return;
                }
                if (Math.abs(dx) > 12 && Math.abs(dx) > Math.abs(dy)) {
                    drag.aborted = true;
                    return;
                }
                if (dy < 10) return;
                drag.active = true;
            }

            const damped = Math.min(MAX_PULL_PX, Math.max(0, (dy - 8) * 0.48));
            drag.pullPx = damped;
            const nowArmed = damped >= THRESHOLD_PX;
            if (nowArmed && !drag.armed) {
                drag.armed = true;
                hapticTap("medium");
            } else if (!nowArmed && drag.armed) {
                drag.armed = false;
            }
            setPullPx(damped);
        };

        const finishPull = () => {
            const drag = dragRef.current;
            dragRef.current = null;
            if (!drag || !drag.active) {
                setPullPx(0);
                return;
            }
            if (drag.armed && !refreshingRef.current) {
                refreshingRef.current = true;
                setRefreshing(true);
                setPullPx(52);
                const startedAt = Date.now();
                void Promise.resolve(onRefreshRef.current())
                    .catch(() => undefined)
                    .finally(() => {
                        const wait = Math.max(0, 420 - (Date.now() - startedAt));
                        window.setTimeout(() => {
                            hapticTap("success");
                            refreshingRef.current = false;
                            setRefreshing(false);
                            setPullPx(0);
                        }, wait);
                    });
            } else {
                setPullPx(0);
            }
        };

        el.addEventListener("touchstart", onTouchStart, { passive: true });
        el.addEventListener("touchmove", onTouchMove, { passive: true });
        el.addEventListener("touchend", finishPull, { passive: true });
        el.addEventListener("touchcancel", finishPull, { passive: true });

        return () => {
            el.removeEventListener("touchstart", onTouchStart);
            el.removeEventListener("touchmove", onTouchMove);
            el.removeEventListener("touchend", finishPull);
            el.removeEventListener("touchcancel", finishPull);
        };
    }, [scrollRef, enabled]);

    const effectivePull = enabled ? pullPx : 0;
    const effectiveRefreshing = enabled ? refreshing : false;

    return {
        pullPx: effectivePull,
        progress: Math.min(1, effectivePull / THRESHOLD_PX),
        armed: effectivePull >= THRESHOLD_PX,
        refreshing: effectiveRefreshing,
    };
}
