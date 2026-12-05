import { useEffect, useRef, useState } from "react";
import { hapticTap } from "../pwa/nativeCapabilities";

export interface EdgeSwipeBackState {
    active: boolean;
    offsetX: number;
    progress: number;
    armed: boolean;
}

const EDGE_ZONE_PX = 26;
const COMMIT_PX = 76;
const MAX_OFFSET_PX = 108;

/**
 * Native iOS left-edge swipe-back gesture for one-handed navigation in standalone PWAs.
 * Starts only when touch begins within 26px of the left screen edge and drags clearly right.
 */
export function useEdgeSwipeBack({
    enabled,
    onBack,
}: {
    enabled: boolean;
    onBack: () => void;
}): EdgeSwipeBackState {
    const [offsetX, setOffsetX] = useState(0);
    const onBackRef = useRef(onBack);
    useEffect(() => {
        onBackRef.current = onBack;
    }, [onBack]);

    const dragRef = useRef<{
        startX: number;
        startY: number;
        active: boolean;
        aborted: boolean;
        armed: boolean;
    } | null>(null);

    useEffect(() => {
        if (typeof window === "undefined" || !enabled) {
            return;
        }

        const onTouchStart = (e: TouchEvent) => {
            if (window.innerWidth >= 768 || e.touches.length !== 1) return;
            const t = e.touches[0];
            if (!t || t.clientX > EDGE_ZONE_PX) return;
            const target = e.target instanceof Element ? e.target : null;
            if (target?.closest("[role='dialog'], [role='slider'], [data-edge-back-ignore='true']")) {
                return;
            }
            dragRef.current = {
                startX: t.clientX,
                startY: t.clientY,
                active: false,
                aborted: false,
                armed: false,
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
                if (dx < -4 || (Math.abs(dy) > 14 && Math.abs(dy) > dx)) {
                    drag.aborted = true;
                    return;
                }
                if (dx < 14) return;
                if (dx < Math.abs(dy) * 1.35) return;
                drag.active = true;
            }

            const clamped = Math.min(MAX_OFFSET_PX, Math.max(0, dx * 0.85));
            const nowArmed = clamped >= COMMIT_PX;
            if (nowArmed && !drag.armed) {
                drag.armed = true;
                hapticTap("light");
            } else if (!nowArmed && drag.armed) {
                drag.armed = false;
            }
            setOffsetX(clamped);
        };

        const finish = (cancelled: boolean) => {
            const drag = dragRef.current;
            dragRef.current = null;
            if (!drag || !drag.active) {
                setOffsetX(0);
                return;
            }
            const shouldCommit = !cancelled && drag.armed;
            setOffsetX(0);
            if (shouldCommit) {
                hapticTap("medium");
                onBackRef.current();
            }
        };

        const onEnd = () => finish(false);
        const onCancel = () => finish(true);

        window.addEventListener("touchstart", onTouchStart, { passive: true });
        window.addEventListener("touchmove", onTouchMove, { passive: true });
        window.addEventListener("touchend", onEnd, { passive: true });
        window.addEventListener("touchcancel", onCancel, { passive: true });

        return () => {
            window.removeEventListener("touchstart", onTouchStart);
            window.removeEventListener("touchmove", onTouchMove);
            window.removeEventListener("touchend", onEnd);
            window.removeEventListener("touchcancel", onCancel);
        };
    }, [enabled]);

    const effectiveOffset = enabled ? offsetX : 0;

    return {
        active: effectiveOffset > 0,
        offsetX: effectiveOffset,
        progress: Math.min(1, effectiveOffset / COMMIT_PX),
        armed: effectiveOffset >= COMMIT_PX,
    };
}
