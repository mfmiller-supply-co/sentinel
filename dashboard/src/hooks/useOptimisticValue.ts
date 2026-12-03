import { useCallback, useEffect, useRef, useState } from "react";

/**
 * Time-bounded, server-reconciled optimistic value for tactile smart-home controls.
 *
 * Unlike naive `{ val, base }` state that lingers forever and re-triggers whenever a
 * boolean flips back to `base` (inverting switches after physical wall-switch toggles
 * or room commands), this hook:
 *   1. Explicitly clears the override the moment `serverValue` changes.
 *   2. Automatically expires after `ttlMs` so a failed or no-op command snaps cleanly
 *      back to true hardware state.
 */
export function useOptimisticValue<T>(
    serverValue: T,
    ttlMs = 1800,
): [value: T, setOptimistic: (next: T) => void, clearOptimistic: () => void] {
    const [trackedServer, setTrackedServer] = useState<T>(serverValue);
    const [opt, setOpt] = useState<{ id: number; val: T } | null>(null);
    const seqRef = useRef(0);
    const timerRef = useRef<number | null>(null);

    if (!Object.is(trackedServer, serverValue)) {
        setTrackedServer(serverValue);
        // Only clear an active optimistic override when the server confirms the desired value;
        // ignore stale out-of-order intermediate echoes from earlier rapid toggles (TTL still
        // guarantees eventual reconciliation back to hardware truth).
        if (opt !== null && Object.is(serverValue, opt.val)) {
            setOpt(null);
        }
    }

    const clearOptimistic = useCallback(() => {
        if (timerRef.current !== null) {
            window.clearTimeout(timerRef.current);
            timerRef.current = null;
        }
        setOpt(null);
    }, []);

    const setOptimistic = useCallback(
        (next: T) => {
            if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
            }
            const id = ++seqRef.current;
            setOpt({ id, val: next });
            timerRef.current = window.setTimeout(() => {
                timerRef.current = null;
                setOpt((cur) => (cur?.id === id ? null : cur));
            }, ttlMs);
        },
        [ttlMs],
    );

    useEffect(() => {
        return () => {
            if (timerRef.current !== null) {
                window.clearTimeout(timerRef.current);
            }
        };
    }, []);

    return [opt !== null ? opt.val : serverValue, setOptimistic, clearOptimistic];
}
