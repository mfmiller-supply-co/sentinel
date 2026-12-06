import type { QueryClient } from "@tanstack/react-query";

const DB_NAME = "sentinel-query-cache-v1";
const DB_VERSION = 1;
const STORE_NAME = "entries";
const MAX_AGE_MS = 24 * 60 * 60 * 1000;

/**
 * Only non-sensitive household snapshot queries are persisted to IndexedDB for 0ms iOS PWA resume.
 * Auth sessions, tokens, secrets, audit trails, passkeys, and security logs are strictly excluded.
 */
const PERSISTABLE_ROOT_KEYS = new Set([
    "resources",
    "spaces",
    "workspaces",
    "unified-scenes",
    "household-members",
    "feeds",
    "ai-profiles",
    "local-weather",
    "weather-full-forecast",
    "weather-radar-meta",
    "weather-radar-warnings",
    "adaptive-lighting",
    "launcher-apps",
]);

const PERSISTABLE_PREF_KEYS = new Set(["home_location", "radar_locations", "radar_layer_prefs"]);

interface CachedQueryEntry {
    keyHash: string;
    queryKey: readonly unknown[];
    data: unknown;
    dataUpdatedAt: number;
}

function isPersistableQueryKey(queryKey: readonly unknown[]): boolean {
    const first = queryKey[0];
    if (typeof first !== "string") return false;
    if (PERSISTABLE_ROOT_KEYS.has(first)) return true;
    if (first === "preference" && typeof queryKey[1] === "string") {
        return PERSISTABLE_PREF_KEYS.has(queryKey[1]);
    }
    return false;
}

function openCacheDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("IndexedDB unavailable"));
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME, { keyPath: "keyHash" });
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Could not open query cache vault"));
    });
}

export async function hydrateQueryClientFromVault(queryClient: QueryClient): Promise<number> {
    try {
        const db = await openCacheDb();
        const rows = await new Promise<CachedQueryEntry[]>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readonly");
            const req = tx.objectStore(STORE_NAME).getAll();
            req.onsuccess = () => resolve((req.result as CachedQueryEntry[] | undefined) ?? []);
            req.onerror = () => reject(req.error ?? new Error("IDB getAll failed"));
        });
        const now = Date.now();
        let hydrated = 0;
        for (const row of rows) {
            if (!row || !Array.isArray(row.queryKey) || !isPersistableQueryKey(row.queryKey)) continue;
            if (now - row.dataUpdatedAt > MAX_AGE_MS) continue;
            // Only hydrate if memory cache doesn't already have newer live data
            const existing = queryClient.getQueryState(row.queryKey);
            if (existing?.data !== undefined && (existing.dataUpdatedAt ?? 0) >= row.dataUpdatedAt) {
                continue;
            }
            queryClient.setQueryData(row.queryKey, row.data, {
                updatedAt: Math.min(row.dataUpdatedAt, now - 20_000),
            });
            hydrated += 1;
        }
        return hydrated;
    } catch {
        return 0;
    }
}

export function attachQueryVaultPersistence(queryClient: QueryClient): () => void {
    const pending = new Map<string, CachedQueryEntry>();
    let flushTimer: number | null = null;

    const flush = async () => {
        flushTimer = null;
        if (pending.size === 0) return;
        const batch = Array.from(pending.values());
        pending.clear();
        try {
            const db = await openCacheDb();
            await new Promise<void>((resolve, reject) => {
                const tx = db.transaction(STORE_NAME, "readwrite");
                const store = tx.objectStore(STORE_NAME);
                for (const item of batch) {
                    try {
                        store.put(item);
                    } catch {
                        // skip non-cloneable payloads
                    }
                }
                tx.oncomplete = () => resolve();
                tx.onerror = () => reject(tx.error ?? new Error("IDB flush failed"));
            });
        } catch {
            // ignore quota / private-browsing errors
        }
    };

    const unsub = queryClient.getQueryCache().subscribe((event) => {
        if (event.type !== "updated") return;
        const query = event.query;
        if (query.state.status !== "success" || query.state.data === undefined) return;
        if (!isPersistableQueryKey(query.queryKey)) return;

        pending.set(query.queryHash, {
            keyHash: query.queryHash,
            queryKey: query.queryKey,
            data: query.state.data,
            dataUpdatedAt: query.state.dataUpdatedAt || Date.now(),
        });

        if (flushTimer === null && typeof window !== "undefined") {
            flushTimer = window.setTimeout(() => {
                void flush();
            }, 1400);
        }
    });

    return () => {
        unsub();
        if (flushTimer !== null && typeof window !== "undefined") {
            window.clearTimeout(flushTimer);
        }
    };
}

export async function clearQueryCacheVault(): Promise<void> {
    try {
        const db = await openCacheDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readwrite");
            tx.objectStore(STORE_NAME).clear();
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error("IDB clear failed"));
        });
    } catch {
        // ignore
    }
}
