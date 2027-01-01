import { apiFetch } from "./http";
import type {
    MemoryBankArchiveResponse,
    MemoryBankGraphResponse,
    MemoryBankHealthDto,
    MemoryBankListResponse,
    MemoryBankNoteDetail,
    MemoryBankReindexReport,
    MemoryBankSleepCycleReport,
    MemoryBankSleepRunsResponse,
    MemoryKind,
    MemoryStatus,
} from "./typesDomain";

export interface MemoryBankListParams {
    status?: MemoryStatus | "all" | string;
    kind?: MemoryKind | "all" | string;
    q?: string;
    limit?: number;
}

export interface MemoryBankGraphParams {
    include_archived?: boolean;
    limit?: number;
}

export const memoryBankKeys = {
    all: ["memory-bank"] as const,
    health: () => ["memory-bank", "health"] as const,
    memories: (params?: MemoryBankListParams) => ["memory-bank", "memories", params ?? {}] as const,
    memory: (id: string) => ["memory-bank", "memory", id] as const,
    archive: () => ["memory-bank", "archive"] as const,
    graph: (params?: MemoryBankGraphParams) => ["memory-bank", "graph", params ?? {}] as const,
    neighborhood: (id: string, hops = 1) => ["memory-bank", "neighborhood", id, hops] as const,
    sleepCycles: (limit = 14) => ["memory-bank", "sleep-cycles", limit] as const,
};

export const memoryBankApi = {
    getHealth: (): Promise<MemoryBankHealthDto> =>
        apiFetch<MemoryBankHealthDto>("/api/v1/ai/memory-bank/health"),

    listMemories: (params?: MemoryBankListParams): Promise<MemoryBankListResponse> => {
        const sp = new URLSearchParams();
        if (params?.status && params.status !== "all") sp.set("status", params.status);
        if (params?.kind && params.kind !== "all") sp.set("kind", params.kind);
        if (params?.q && params.q.trim()) sp.set("q", params.q.trim());
        if (params?.limit !== undefined) sp.set("limit", String(params.limit));
        const qs = sp.toString();
        return apiFetch<MemoryBankListResponse>(`/api/v1/ai/memory-bank/memories${qs ? `?${qs}` : ""}`);
    },

    getMemory: (id: string): Promise<MemoryBankNoteDetail> =>
        apiFetch<MemoryBankNoteDetail>(`/api/v1/ai/memory-bank/memories/${encodeURIComponent(id)}`),

    pinMemory: (id: string, pinned: boolean): Promise<MemoryBankNoteDetail> =>
        apiFetch<MemoryBankNoteDetail>(`/api/v1/ai/memory-bank/memories/${encodeURIComponent(id)}/pin`, {
            method: "POST",
            body: JSON.stringify({ pinned }),
        }),

    restoreMemory: (id: string, pin = false): Promise<MemoryBankNoteDetail> =>
        apiFetch<MemoryBankNoteDetail>(`/api/v1/ai/memory-bank/memories/${encodeURIComponent(id)}/restore`, {
            method: "POST",
            body: JSON.stringify({ pin }),
        }),

    listArchive: (): Promise<MemoryBankArchiveResponse> =>
        apiFetch<MemoryBankArchiveResponse>("/api/v1/ai/memory-bank/archive"),

    getGraph: (params?: MemoryBankGraphParams): Promise<MemoryBankGraphResponse> => {
        const sp = new URLSearchParams();
        if (params?.include_archived) sp.set("include_archived", "true");
        if (params?.limit !== undefined) sp.set("limit", String(params.limit));
        const qs = sp.toString();
        return apiFetch<MemoryBankGraphResponse>(`/api/v1/ai/memory-bank/graph${qs ? `?${qs}` : ""}`);
    },

    getNeighborhood: (id: string, hops = 1): Promise<MemoryBankGraphResponse> =>
        apiFetch<MemoryBankGraphResponse>(
            `/api/v1/ai/memory-bank/graph/neighborhood/${encodeURIComponent(id)}?hops=${encodeURIComponent(String(hops))}`,
        ),

    listSleepCycles: (limit = 14): Promise<MemoryBankSleepRunsResponse> =>
        apiFetch<MemoryBankSleepRunsResponse>(
            `/api/v1/ai/memory-bank/sleep-cycles?limit=${encodeURIComponent(String(limit))}`,
        ),

    runSleepCycle: (dry_run = false): Promise<MemoryBankSleepCycleReport> =>
        apiFetch<MemoryBankSleepCycleReport>("/api/v1/ai/memory-bank/sleep-cycle", {
            method: "POST",
            body: JSON.stringify({ dry_run }),
        }),

    reindex: (force = false): Promise<MemoryBankReindexReport> =>
        apiFetch<MemoryBankReindexReport>("/api/v1/ai/memory-bank/reindex", {
            method: "POST",
            body: JSON.stringify({ force }),
        }),
};
