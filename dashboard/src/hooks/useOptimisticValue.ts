import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Time-bounded, server-reconciled optimistic value for tactile smart-home controls.
 *
 * Key guarantees:
 *   1. Enforces a minimum anti-bounce window (`minLockMs`, default 900ms) so that
 *      synchronous React Query cache updates from `onMutate` do NOT immediately clear
 *      the optimistic override and leave the control vulnerable to stale WebSocket or
 *      multi-bulb room polling echoes 100-500ms later.
 *   2. Once `minLockMs` has elapsed, clears cleanly the moment `serverValue` confirms
 *      the desired optimistic value.
 *   3. Automatically expires after `ttlMs` so a failed or no-op command reconciles
 *      back to true hardware state.
 */
export function useOptimisticValue<T>(
    serverValue: T,
    ttlMs = 1800,
    minLockMs = 900,
): [value: T, setOptimistic: (next: T) => void, clearOptimistic: () => void] {
    const [trackedServer, setTrackedServer] = useState<T>(serverValue);
    const [opt, setOpt] = useState<{ id: number; val: T; locked: boolean } | null>(null);
    const seqRef = useRef(0);
    const timerRef = useRef<number | null>(null);
    const lockTimerRef = useRef<number | null>(null);

    if (!Object.is(trackedServer, serverValue)) {
        setTrackedServer(serverValue);
        // Only clear an active optimistic override early when the server confirms the desired value
        // AFTER `minLockMs` (ignoring instant onMutate cache writes and stale out-of-order echoes).
        if (opt !== null && !opt.locked && Object.is(serverValue, opt.val)) {
            setOpt(null);
        }
    }

    const clearOptimistic = useCallback(() => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        if (lockTimerRef.current !== null) {
            window.clearTimeout(lockTimerRef.current);
            lockTimerRef.current = null;
        }
        setOpt(null);
    }, []);

    const setOptimistic = useCallback(
        (next: T) => {
            if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
            }
            if (lockTimerRef.current !== null) {
                window.clearTimeout(lockTimerRef.current);
                lockTimerRef.current = null;
            }
            const id = ++seqRef.current;
            const effectiveLock = Math.max(0, Math.min(minLockMs, ttlMs));
            setOpt({ id, val: next, locked: effectiveLock > 0 });
            if (effectiveLock > 0) {
                lockTimerRef.current = window.setTimeout(() => {
                    lockTimerRef.current = null;
                    setOpt((cur) => (cur?.id === id ? { ...cur, locked: false } : cur));
                }, effectiveLock);
            }
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                setOpt((cur) => (cur?.id === id ? null : cur));
            }, ttlMs);
        },
        [ttlMs, minLockMs],
    );

    useEffect(() => {
        return () => {
            if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
            }
            if (lockTimerRef.current !== null) {
                window.clearTimeout(lockTimerRef.current);
            }
        };
    }, []);

    return [opt !== null ? opt.val : serverValue, setOptimistic, clearOptimistic];
}
