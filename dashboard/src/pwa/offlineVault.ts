import type { HouseAsset, HouseCircuit, HouseDocument } from "../api/client";

const DB_NAME = "sentinel-offline-vault";
const DB_VERSION = 1;
const STORE_NAME = "records";
export const OFFLINE_MANUALS_CACHE = "sentinel-offline-manuals-v1";

export interface OfflineVaultSummary {
    circuitsCount: number;
    assetsCount: number;
    documentsCount: number;
    pinnedManualIds: string[];
    lastSyncedAt: string | null;
}

function openVaultDb(): Promise<IDBDatabase> {
    return new Promise((resolve, reject) => {
        if (typeof indexedDB === "undefined") {
            reject(new Error("IndexedDB unavailable"));
            return;
        }
        const req = indexedDB.open(DB_NAME, DB_VERSION);
        req.onupgradeneeded = () => {
            const db = req.result;
            if (!db.objectStoreNames.contains(STORE_NAME)) {
                db.createObjectStore(STORE_NAME);
            }
        };
        req.onsuccess = () => resolve(req.result);
        req.onerror = () => reject(req.error ?? new Error("Could not open offline vault"));
    });
}

async function idbGet<T>(key: string): Promise<T | null> {
    try {
        const db = await openVaultDb();
        return await new Promise<T | null>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readonly");
            const req = tx.objectStore(STORE_NAME).get(key);
            req.onsuccess = () => resolve((req.result as T | undefined) ?? null);
            req.onerror = () => reject(req.error ?? new Error("IDB read failed"));
        });
    } catch {
        return null;
    }
}

async function idbSet<T>(key: string, value: T): Promise<void> {
    try {
        const db = await openVaultDb();
        await new Promise<void>((resolve, reject) => {
            const tx = db.transaction(STORE_NAME, "readwrite");
            tx.objectStore(STORE_NAME).put(value, key);
            tx.oncomplete = () => resolve();
            tx.onerror = () => reject(tx.error ?? new Error("IDB write failed"));
        });
    } catch {
        // ignore storage quota errors
    }
}

export async function saveOfflineCircuits(circuits: HouseCircuit[]): Promise<void> {
    await idbSet("circuits", circuits);
    await idbSet("lastSyncedAt", new Date().toISOString());
}

export async function readOfflineCircuits(): Promise<HouseCircuit[]> {
    return (await idbGet<HouseCircuit[]>("circuits")) ?? [];
}

export async function saveOfflineAssets(assets: HouseAsset[]): Promise<void> {
    await idbSet("assets", assets);
    await idbSet("lastSyncedAt", new Date().toISOString());
}

export async function readOfflineAssets(): Promise<HouseAsset[]> {
    return (await idbGet<HouseAsset[]>("assets")) ?? [];
}

export async function saveOfflineDocuments(docs: HouseDocument[]): Promise<void> {
    await idbSet("documents", docs);
    await idbSet("lastSyncedAt", new Date().toISOString());
}

export async function readOfflineDocuments(): Promise<HouseDocument[]> {
    return (await idbGet<HouseDocument[]>("documents")) ?? [];
}

export async function listPinnedManualIds(): Promise<string[]> {
    return (await idbGet<string[]>("pinnedManualIds")) ?? [];
}

export async function pinManualOffline(docId: string, fileUrl: string): Promise<void> {
    if (typeof caches === "undefined") {
        throw new Error("Offline Cache Storage is unavailable in this browser.");
    }
    const resp = await fetch(fileUrl, { credentials: "same-origin" });
    if (!resp.ok) {
        throw new Error(`Could not download manual (${resp.status})`);
    }
    const cache = await caches.open(OFFLINE_MANUALS_CACHE);
    await cache.put(new Request(fileUrl), resp.clone());
    const current = await listPinnedManualIds();
    if (!current.includes(docId)) {
        await idbSet("pinnedManualIds", [...current, docId]);
    }
}

export async function unpinManualOffline(docId: string, fileUrl: string): Promise<void> {
    if (typeof caches !== "undefined") {
        const cache = await caches.open(OFFLINE_MANUALS_CACHE);
        await cache.delete(new Request(fileUrl));
    }
    const current = await listPinnedManualIds();
    await idbSet(
        "pinnedManualIds",
        current.filter((id) => id !== docId),
    );
}

export async function getOfflineVaultSummary(): Promise<OfflineVaultSummary> {
    const [circuits, assets, docs, pinnedManualIds, lastSyncedAt] = await Promise.all([
        readOfflineCircuits(),
        readOfflineAssets(),
        readOfflineDocuments(),
        listPinnedManualIds(),
        idbGet<string>("lastSyncedAt"),
    ]);
    return {
        circuitsCount: circuits.length,
        assetsCount: assets.length,
        documentsCount: docs.length,
        pinnedManualIds,
        lastSyncedAt,
    };
}
