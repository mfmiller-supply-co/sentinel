import type { MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent } from "react";

let lastScrollAt = -Infinity;
let listenerAttached = false;

function ensureScrollListener(): void {
    if (listenerAttached || typeof window === "undefined") return;
    listenerAttached = true;
    window.addEventListener(
        "scroll",
        () => {
            lastScrollAt = performance.now();
        },
        { capture: true, passive: true },
    );
}

/**
 * Returns true when the viewport or any scrollable container scrolled within `windowMs`.
 * Prevents touch tap-to-stop-momentum-scroll from accidentally activating light cards,
 * toggles, or brightness bars on mobile iOS/Android.
 */
export function wasRecentlyScrolling(windowMs = 180): boolean {
    ensureScrollListener();
    return performance.now() - lastScrollAt < windowMs;
}

/**
 * Computes the cumulative vertical scroll offset of the window plus all scrollable ancestors.
 * Comparing snapshots between `pointerdown` and `pointermove`/`pointerup` reliably detects
 * container scrolling even when `clientY` barely moves.
 */
export function getScrollOffsetSum(el: Element | null): number {
    ensureScrollListener();
    let total = typeof window !== "undefined" ? window.scrollY : 0;
    let cur: Element | null = el;
    while (cur) {
        total += cur.scrollTop;
        cur = cur.parentElement;
    }
    return total;
}

interface TouchTapState {
    x: number;
    y: number;
    scrollSum: number;
    startedWhileScrolling: boolean;
    moved: boolean;
}

const activeTouchState = new WeakMap<EventTarget, TouchTapState>();

/**
 * Call on `onPointerDown` of mobile-scrollable buttons/links to record touch start coordinates
 * and scroll state. Pair with `shouldSuppressTouchClick(e)` in `onClick`.
 */
export function recordTouchTapStart(e: ReactPointerEvent<HTMLElement>): void {
    if (e.pointerType !== "touch") return;
    activeTouchState.set(e.currentTarget, {
        x: e.clientX,
        y: e.clientY,
        scrollSum: getScrollOffsetSum(e.currentTarget),
        startedWhileScrolling: wasRecentlyScrolling(200),
        moved: false,
    });
}

export function trackTouchTapMove(e: ReactPointerEvent<HTMLElement>): void {
    if (e.pointerType !== "touch") return;
    const st = activeTouchState.get(e.currentTarget);
    if (!st || st.moved) return;
    if (Math.hypot(e.clientX - st.x, e.clientY - st.y) > 8) {
        st.moved = true;
    }
}

/**
 * Returns true if the click came right after a scroll, a touch drag > 8px, or a tap
 * that stopped an active momentum scroll.
 */
export function shouldSuppressTouchClick(e: ReactMouseEvent<HTMLElement>): boolean {
    const st = activeTouchState.get(e.currentTarget);
    if (st) {
        activeTouchState.delete(e.currentTarget);
        const scrollDelta = Math.abs(getScrollOffsetSum(e.currentTarget) - st.scrollSum);
        if (st.startedWhileScrolling || st.moved || scrollDelta >= 2) {
            return true;
        }
    }
    return wasRecentlyScrolling(160);
}
