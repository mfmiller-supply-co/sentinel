import { useCallback, useEffect, useMemo, useRef, useState } from "react";

export type SheetDetent = "medium" | "large";

export interface UseSwipeToDismissOptions {
    onDismiss: () => void;
    thresholdPx?: number;
    velocityThreshold?: number;
    enabled?: boolean;
    /** Enables two iOS-style detents (`medium` <-> `large`) when swiping up and down on mobile. */
    enableDetents?: boolean;
    /** Starting detent when `enableDetents` is true. Defaults to `"large"`. */
    initialDetent?: SheetDetent;
    /** Fraction of sheet height offset from top when resting in `"medium"` detent (0.12 - 0.35). */
    mediumPeekRatio?: number;
    /** Only engage vertical sheet physics on mobile viewports (`< 640px`). Defaults to true. */
    mobileOnly?: boolean;
}

const IOS_SHEET_CURVE = "cubic-bezier(0.32, 0.72, 0, 1)";

function isMobileSheetViewport(): boolean {
    if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
        return true;
    }
    return window.matchMedia("(max-width: 639px)").matches;
}

/**
 * Logarithmic iOS rubber-band resistance for pulling upward past the top detent.
 */
function rubberBandUp(overshootPx: number, maxStretch = 22): number {
    if (overshootPx >= 0) {
        return 0;
    }
    const distance = Math.abs(overshootPx);
    return -maxStretch * (1 - Math.exp(-distance / 115));
}

/**
 * 120fps compositor-only iOS bottom-sheet gesture engine (swiping UP and DOWN).
 *
 * Adapted from M.F. Miller Supply Co.'s production drawer physics for iOS Safari & PWAs:
 * - Zero React re-renders during drag, detent snap, rubber-band, or dismissal.
 * - Non-passive native `touchmove` listeners with `preventDefault()` so iOS Safari never hijacks
 *   the gesture or rubber-bands the page behind the sheet.
 * - Bidirectional UP & DOWN detents (`medium` <-> `large`) plus logarithmic iOS rubber-band
 *   elasticity when pulling past full height.
 * - Velocity-matched dismissal with Apple's `cubic-bezier(0.32, 0.72, 0, 1)` curve, keeping the
 *   sheet parked off-screen until unmount (zero snap-back flash).
 */
export function useSwipeToDismiss({
    onDismiss,
    thresholdPx = 88,
    velocityThreshold = 0.42,
    enabled = true,
    enableDetents = false,
    initialDetent = "large",
    mediumPeekRatio = 0.18,
    mobileOnly = true,
}: UseSwipeToDismissOptions) {
    const [mountTick, setMountTick] = useState(0);

    const sheetNodeRef = useRef<HTMLElement | null>(null);
    const overlayNodeRef = useRef<HTMLElement | null>(null);
    const handleNodeRef = useRef<HTMLElement | null>(null);
    const bodyNodeRef = useRef<HTMLElement | null>(null);

    const onDismissRef = useRef(onDismiss);
    useEffect(() => {
        onDismissRef.current = onDismiss;
    }, [onDismiss]);

    const dismissingRef = useRef(false);
    const dismissTimerRef = useRef<number | null>(null);
    const hasOpenedRef = useRef(false);

    const sheetRef = useCallback((node: HTMLElement | null) => {
        const changed = sheetNodeRef.current !== node;
        sheetNodeRef.current = node;
        if (changed && node !== null) {
            setMountTick((t) => t + 1);
        }
    }, []);

    const overlayRef = useCallback((node: HTMLElement | null) => {
        overlayNodeRef.current = node;
    }, []);

    const handleRef = useCallback((node: HTMLElement | null) => {
        handleNodeRef.current = node;
    }, []);

    const bodyRef = useCallback((node: HTMLElement | null) => {
        bodyNodeRef.current = node;
    }, []);

    const dismissAnimated = useCallback(() => {
        if (dismissingRef.current) {
            return;
        }
        const sheetEl = sheetNodeRef.current;
        const overlayEl = overlayNodeRef.current;
        if (!sheetEl) {
            onDismissRef.current();
            return;
        }

        const isMobile = isMobileSheetViewport();
        if (mobileOnly && !isMobile) {
            onDismissRef.current();
            return;
        }

        dismissingRef.current = true;
        if (dismissTimerRef.current !== null) {
            window.clearTimeout(dismissTimerRef.current);
        }

        const sheetHeight = Math.max(280, sheetEl.getBoundingClientRect().height || 460);
        const durationMs = 260;

        sheetEl.style.animation = "none";
        sheetEl.style.transition = `transform ${durationMs}ms ${IOS_SHEET_CURVE}`;
        sheetEl.style.transform = `translate3d(0, ${Math.ceil(sheetHeight + 40)}px, 0)`;

        if (overlayEl) {
            overlayEl.style.animation = "none";
            overlayEl.style.transition = `opacity ${durationMs - 20}ms ease-out`;
            overlayEl.style.opacity = "0";
        }

        dismissTimerRef.current = window.setTimeout(() => {
            dismissTimerRef.current = null;
            onDismissRef.current();
        }, durationMs);
    }, [mobileOnly]);

    useEffect(() => {
        const sheetEl = sheetNodeRef.current;
        const overlayEl = overlayNodeRef.current;
        const handleEl = handleNodeRef.current;
        const bodyEl = bodyNodeRef.current;

        if (!enabled || mountTick < 0 || !sheetEl) {
            dismissingRef.current = false;
            if (!enabled) {
                hasOpenedRef.current = false;
            }
            return;
        }

        const isMobile = isMobileSheetViewport();
        if (mobileOnly && !isMobile) {
            // Leave desktop centered dialog positioning (e.g. sm:-translate-x-1/2) completely untouched.
            hasOpenedRef.current = false;
            sheetEl.style.animation = "";
            sheetEl.style.transform = "";
            sheetEl.style.opacity = "";
            sheetEl.style.transition = "";
            if (overlayEl) {
                overlayEl.style.animation = "";
                overlayEl.style.opacity = "";
                overlayEl.style.transition = "";
            }
            return;
        }

        dismissingRef.current = false;
        let cachedSheetHeight = Math.max(280, sheetEl.offsetHeight || 480);
        const getMediumOffset = () =>
            enableDetents ? Math.round(Math.min(180, cachedSheetHeight * mediumPeekRatio)) : 0;

        let currentDetent: SheetDetent = enableDetents ? initialDetent : "large";
        let baseOffset = currentDetent === "medium" ? getMediumOffset() : 0;

        const prefersReducedMotion =
            typeof window !== "undefined" &&
            typeof window.matchMedia === "function" &&
            window.matchMedia("(prefers-reduced-motion: reduce)").matches;

        let openRaf: number | null = null;
        if (!hasOpenedRef.current) {
            if (prefersReducedMotion) {
                hasOpenedRef.current = true;
                sheetEl.style.animation = "none";
                sheetEl.style.transition = "none";
                sheetEl.style.transform = `translate3d(0, ${baseOffset}px, 0)`;
                if (overlayEl) {
                    overlayEl.style.animation = "none";
                    overlayEl.style.transition = "none";
                    overlayEl.style.opacity = "1";
                }
            } else {
                // Smoothly glide from off-screen into initial detent on open.
                // Mark `hasOpenedRef` inside the RAF callback so an effect re-run (e.g. mountTick flush)
                // that cancels a pending openRaf never leaves the sheet parked off-screen.
                sheetEl.style.animation = "none";
                sheetEl.style.transition = "none";
                sheetEl.style.transform = `translate3d(0, ${Math.ceil(cachedSheetHeight + 36)}px, 0)`;
                if (overlayEl) {
                    overlayEl.style.animation = "none";
                    overlayEl.style.transition = "none";
                    overlayEl.style.opacity = "0";
                }

                openRaf = window.requestAnimationFrame(() => {
                    openRaf = null;
                    hasOpenedRef.current = true;
                    cachedSheetHeight = Math.max(280, sheetEl.offsetHeight || cachedSheetHeight);
                    baseOffset = currentDetent === "medium" ? getMediumOffset() : 0;
                    sheetEl.style.transition = `transform 340ms ${IOS_SHEET_CURVE}`;
                    sheetEl.style.transform = `translate3d(0, ${baseOffset}px, 0)`;
                    if (overlayEl) {
                        overlayEl.style.transition = "opacity 260ms ease-out";
                        overlayEl.style.opacity = "1";
                    }
                });
            }
        }

        let startY = 0;
        let startX = 0;
        let lastY = 0;
        let lastTime = 0;
        let velocityY = 0;
        let dragStartBase = baseOffset;
        let pendingOffset = baseOffset;
        let latestRawOffset = baseOffset;
        let rafId: number | null = null;
        let active = false;
        let fromHandle = false;
        let lockedScroll = false;
        let dragging = false;
        let mouseTracking = false;
        let cleanupTimer: number | null = null;

        const clearPendingWork = () => {
            if (openRaf !== null) {
                window.cancelAnimationFrame(openRaf);
                openRaf = null;
            }
            if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
            }
            if (cleanupTimer !== null) {
                window.clearTimeout(cleanupTimer);
                cleanupTimer = null;
            }
            if (dismissTimerRef.current !== null) {
                window.clearTimeout(dismissTimerRef.current);
                dismissTimerRef.current = null;
            }
        };

        // Pure compositor write — ZERO layout reads!
        const commitDragFrame = () => {
            rafId = null;
            const rawOffset = pendingOffset;
            const visualY = rawOffset < 0 ? rubberBandUp(rawOffset) : rawOffset;
            sheetEl.style.transform = `translate3d(0, ${visualY.toFixed(1)}px, 0)`;
            if (overlayEl) {
                const dismissSpan = Math.max(200, cachedSheetHeight - getMediumOffset());
                const overMedium = Math.max(0, rawOffset - getMediumOffset());
                const progress = Math.min(1, overMedium / (dismissSpan * 0.85));
                overlayEl.style.opacity = (1 - progress * 0.92).toFixed(3);
            }
        };

        const scheduleDrag = (nextOffset: number) => {
            pendingOffset = nextOffset;
            latestRawOffset = nextOffset;
            if (rafId === null) {
                rafId = window.requestAnimationFrame(commitDragFrame);
            }
        };

        const engageDrag = () => {
            if (cleanupTimer !== null) {
                window.clearTimeout(cleanupTimer);
                cleanupTimer = null;
            }
            cachedSheetHeight = Math.max(280, sheetEl.offsetHeight || cachedSheetHeight);
            if (document.activeElement instanceof HTMLElement) {
                document.activeElement.blur();
            }
            dragging = true;
            sheetEl.style.animation = "none";
            sheetEl.style.transition = "none";
            if (overlayEl) {
                overlayEl.style.animation = "none";
                overlayEl.style.transition = "none";
            }
        };

        const snapToDetent = (target: SheetDetent) => {
            currentDetent = target;
            baseOffset = target === "medium" ? getMediumOffset() : 0;
            sheetEl.style.transition = `transform 340ms ${IOS_SHEET_CURVE}`;
            sheetEl.style.transform = `translate3d(0, ${baseOffset}px, 0)`;
            if (overlayEl) {
                overlayEl.style.transition = "opacity 260ms ease-out";
                overlayEl.style.opacity = "1";
            }
            cleanupTimer = window.setTimeout(() => {
                cleanupTimer = null;
                sheetEl.style.transition = "";
                if (overlayEl) {
                    overlayEl.style.transition = "";
                }
            }, 350);
        };

        const finishGesture = () => {
            if (!active && !dragging) {
                return;
            }
            if (rafId !== null) {
                window.cancelAnimationFrame(rafId);
                rafId = null;
            }

            const wasDragging = dragging;
            const finalOffset = latestRawOffset;
            const finalVelocity = velocityY;
            const draggedDelta = finalOffset - dragStartBase;

            active = false;
            lockedScroll = false;
            dragging = false;
            velocityY = 0;

            if (!wasDragging || dismissingRef.current) {
                return;
            }

            const mediumOffset = getMediumOffset();
            const dynamicThreshold = Math.min(thresholdPx, cachedSheetHeight * 0.22);

            let shouldDismiss = false;
            let nextDetent: SheetDetent = currentDetent;

            if (enableDetents && mediumOffset > 20) {
                if (currentDetent === "medium") {
                    if (
                        finalOffset >= mediumOffset + dynamicThreshold ||
                        (draggedDelta > 24 && finalVelocity >= velocityThreshold)
                    ) {
                        shouldDismiss = true;
                    } else if (
                        finalOffset <= mediumOffset * 0.55 ||
                        (draggedDelta < -20 && finalVelocity <= -0.32)
                    ) {
                        nextDetent = "large";
                    } else {
                        nextDetent = "medium";
                    }
                } else {
                    // Started in "large" detent (baseOffset === 0)
                    const fastFullFlick = finalOffset > 44 && finalVelocity >= velocityThreshold + 0.1;
                    const draggedPastDismiss = finalOffset >= mediumOffset + dynamicThreshold * 0.72;
                    if (fastFullFlick || draggedPastDismiss) {
                        shouldDismiss = true;
                    } else if (
                        finalOffset >= mediumOffset * 0.45 ||
                        (draggedDelta > 24 && finalVelocity >= 0.3)
                    ) {
                        nextDetent = "medium";
                    } else {
                        nextDetent = "large";
                    }
                }
            } else {
                shouldDismiss =
                    finalOffset >= dynamicThreshold ||
                    (finalOffset > 24 && finalVelocity >= velocityThreshold);
            }

            if (shouldDismiss) {
                dismissingRef.current = true;
                const remaining = Math.max(80, cachedSheetHeight - Math.max(0, finalOffset));
                const speed = Math.max(1.25, finalVelocity * 1.15);
                const durationMs = Math.round(Math.min(300, Math.max(180, remaining / speed)));

                sheetEl.style.transition = `transform ${durationMs}ms ${IOS_SHEET_CURVE}`;
                sheetEl.style.transform = `translate3d(0, ${Math.ceil(cachedSheetHeight + 40)}px, 0)`;

                if (overlayEl) {
                    overlayEl.style.transition = `opacity ${Math.max(150, durationMs - 20)}ms ease-out`;
                    overlayEl.style.opacity = "0";
                }

                dismissTimerRef.current = window.setTimeout(() => {
                    dismissTimerRef.current = null;
                    onDismissRef.current();
                }, durationMs);
            } else {
                snapToDetent(nextDetent);
            }
        };

        const beginTouch = (event: TouchEvent, startedOnHandle: boolean) => {
            if (dismissingRef.current || event.touches.length !== 1) {
                return;
            }
            const touch = event.touches[0];
            if (!touch) {
                return;
            }

            startY = touch.clientY;
            startX = touch.clientX;
            lastY = touch.clientY;
            lastTime = performance.now();
            velocityY = 0;
            dragStartBase = baseOffset;
            pendingOffset = baseOffset;
            latestRawOffset = baseOffset;
            fromHandle = startedOnHandle;
            lockedScroll = false;
            dragging = false;

            const scrollTop = bodyEl?.scrollTop ?? 0;
            // In "medium" detent, touching the body can pull UP to expand or DOWN to dismiss!
            active = startedOnHandle || scrollTop <= 1 || (enableDetents && currentDetent === "medium");
        };

        const moveTouch = (event: TouchEvent) => {
            if (!active || lockedScroll || dismissingRef.current) {
                return;
            }
            const touch = event.touches[0];
            if (!touch) {
                return;
            }

            const now = performance.now();
            const dy = touch.clientY - startY;
            const dx = Math.abs(touch.clientX - startX);

            if (!dragging) {
                const startThreshold = fromHandle ? 4 : 6;
                if (dx > Math.abs(dy) && dx > 6 && !fromHandle) {
                    lockedScroll = true;
                    active = false;
                    return;
                }

                if (!fromHandle) {
                    const scrollTop = bodyEl?.scrollTop ?? 0;
                    const pullingUpInMedium =
                        enableDetents && currentDetent === "medium" && dy < -startThreshold;
                    const pullingDownAtTop = scrollTop <= 1 && dy > startThreshold;

                    if (dy < -startThreshold && !pullingUpInMedium) {
                        // Normal upward scroll inside expanded sheet body
                        lockedScroll = true;
                        active = false;
                        return;
                    }
                    if (!pullingUpInMedium && !pullingDownAtTop) {
                        return;
                    }
                } else if (Math.abs(dy) < startThreshold) {
                    return;
                }

                engageDrag();
            }

            if (event.cancelable) {
                event.preventDefault();
            }

            const dt = now - lastTime;
            if (dt >= 4) {
                const instVelocity = (touch.clientY - lastY) / dt;
                velocityY = velocityY * 0.35 + instVelocity * 0.65;
                lastY = touch.clientY;
                lastTime = now;
            }

            scheduleDrag(dragStartBase + dy);
        };

        const onHandleTouchStart = (e: TouchEvent) => beginTouch(e, true);
        const onBodyTouchStart = (e: TouchEvent) => beginTouch(e, false);

        const onHandleMouseDown = (e: MouseEvent) => {
            if (dismissingRef.current || e.button !== 0) {
                return;
            }
            const target = e.target as HTMLElement | null;
            if (target?.closest("button, a, input, select, textarea")) {
                return;
            }

            mouseTracking = true;
            startY = e.clientY;
            startX = e.clientX;
            lastY = e.clientY;
            lastTime = performance.now();
            velocityY = 0;
            dragStartBase = baseOffset;
            pendingOffset = baseOffset;
            latestRawOffset = baseOffset;
            fromHandle = true;
            lockedScroll = false;
            dragging = false;
            active = true;
        };

        const onWindowMouseMove = (e: MouseEvent) => {
            if (!mouseTracking || !active || dismissingRef.current) {
                return;
            }
            const now = performance.now();
            const dy = e.clientY - startY;
            if (!dragging) {
                if (Math.abs(dy) < 4) {
                    return;
                }
                engageDrag();
            }
            const dt = now - lastTime;
            if (dt >= 4) {
                const instVelocity = (e.clientY - lastY) / dt;
                velocityY = velocityY * 0.35 + instVelocity * 0.65;
                lastY = e.clientY;
                lastTime = now;
            }
            scheduleDrag(dragStartBase + dy);
        };

        const onWindowMouseUp = () => {
            if (!mouseTracking) {
                return;
            }
            mouseTracking = false;
            finishGesture();
        };

        if (handleEl) {
            handleEl.addEventListener("touchstart", onHandleTouchStart, { passive: true });
            handleEl.addEventListener("touchmove", moveTouch, { passive: false });
            handleEl.addEventListener("touchend", finishGesture, { passive: true });
            handleEl.addEventListener("touchcancel", finishGesture, { passive: true });
            handleEl.addEventListener("mousedown", onHandleMouseDown);
        }

        if (bodyEl) {
            bodyEl.addEventListener("touchstart", onBodyTouchStart, { passive: true });
            bodyEl.addEventListener("touchmove", moveTouch, { passive: false });
            bodyEl.addEventListener("touchend", finishGesture, { passive: true });
            bodyEl.addEventListener("touchcancel", finishGesture, { passive: true });
        }

        window.addEventListener("mousemove", onWindowMouseMove);
        window.addEventListener("mouseup", onWindowMouseUp);

        return () => {
            clearPendingWork();
            if (handleEl) {
                handleEl.removeEventListener("touchstart", onHandleTouchStart);
                handleEl.removeEventListener("touchmove", moveTouch);
                handleEl.removeEventListener("touchend", finishGesture);
                handleEl.removeEventListener("touchcancel", finishGesture);
                handleEl.removeEventListener("mousedown", onHandleMouseDown);
            }
            if (bodyEl) {
                bodyEl.removeEventListener("touchstart", onBodyTouchStart);
                bodyEl.removeEventListener("touchmove", moveTouch);
                bodyEl.removeEventListener("touchend", finishGesture);
                bodyEl.removeEventListener("touchcancel", finishGesture);
            }
            window.removeEventListener("mousemove", onWindowMouseMove);
            window.removeEventListener("mouseup", onWindowMouseUp);
        };
    }, [
        mountTick,
        enabled,
        thresholdPx,
        velocityThreshold,
        enableDetents,
        initialDetent,
        mediumPeekRatio,
        mobileOnly,
    ]);

    return useMemo(
        () => ({
            sheetRef,
            overlayRef,
            handleRef,
            bodyRef,
            dismissAnimated,
        }),
        [sheetRef, overlayRef, handleRef, bodyRef, dismissAnimated],
    );
}

/**
 * Lightweight swipe-UP trigger for the floating mobile bottom dock so users can
 * pull the More drawer open with an upward thumb flick (just like iOS sheets).
 */
export function useSwipeUpToOpen({
    onOpen,
    enabled = true,
    thresholdPx = 28,
}: {
    onOpen: () => void;
    enabled?: boolean;
    thresholdPx?: number;
}) {
    const [mountTick, setMountTick] = useState(0);
    const targetNodeRef = useRef<HTMLElement | null>(null);
    const onOpenRef = useRef(onOpen);

    useEffect(() => {
        onOpenRef.current = onOpen;
    }, [onOpen]);

    const dockRef = useCallback((node: HTMLElement | null) => {
        const changed = targetNodeRef.current !== node;
        targetNodeRef.current = node;
        if (changed && node !== null) {
            setMountTick((t) => t + 1);
        }
    }, []);

    useEffect(() => {
        const el = targetNodeRef.current;
        if (!enabled || mountTick < 0 || !el) {
            return;
        }

        let startY = 0;
        let startX = 0;
        let tracking = false;
        let triggered = false;

        const onTouchStart = (e: TouchEvent) => {
            if (e.touches.length !== 1) {
                return;
            }
            const t = e.touches[0];
            if (!t) {
                return;
            }
            startY = t.clientY;
            startX = t.clientX;
            tracking = true;
            triggered = false;
        };

        const onTouchMove = (e: TouchEvent) => {
            if (!tracking || triggered) {
                return;
            }
            const t = e.touches[0];
            if (!t) {
                return;
            }
            const dy = t.clientY - startY;
            const dx = Math.abs(t.clientX - startX);
            if (dy < -8 && Math.abs(dy) > dx * 1.2) {
                if (e.cancelable) {
                    e.preventDefault();
                }
                if (Math.abs(dy) >= thresholdPx) {
                    triggered = true;
                    tracking = false;
                    onOpenRef.current();
                }
            } else if (dy > 10 || dx > 16) {
                tracking = false;
            }
        };

        const onTouchEnd = () => {
            tracking = false;
        };

        el.addEventListener("touchstart", onTouchStart, { passive: true });
        el.addEventListener("touchmove", onTouchMove, { passive: false });
        el.addEventListener("touchend", onTouchEnd, { passive: true });
        el.addEventListener("touchcancel", onTouchEnd, { passive: true });

        return () => {
            el.removeEventListener("touchstart", onTouchStart);
            el.removeEventListener("touchmove", onTouchMove);
            el.removeEventListener("touchend", onTouchEnd);
            el.removeEventListener("touchcancel", onTouchEnd);
        };
    }, [mountTick, enabled, thresholdPx]);

    return useMemo(() => ({ dockRef }), [dockRef]);
}
