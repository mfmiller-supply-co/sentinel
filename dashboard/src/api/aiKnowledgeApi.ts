import { apiFetch } from "./http";

export interface VectorIndexStats {
    total_chunks: number;
    by_source: Record<string, number>;
    embedders: Record<string, number>;
    dominant_embedder: string | null;
    embedding_dim: number;
    total_vector_bytes: number;
    last_updated_at: string | null;
}

export interface VectorSearchHit {
    id: string;
    source_kind: string;
    source_id: string;
    title: string;
    section: string;
    snippet: string;
    score: number;
    relevance_pct: number;
    vec_score: number;
    lex_score: number;
    route: string | null;
    updated_at: string;
}

export interface VectorReindexReport {
    ok: boolean;
    embedder_id: string;
    embedding_dim: number;
    total_candidates: number;
    embedded_new_or_updated: number;
    skipped_unchanged: number;
    pruned_stale: number;
    duration_ms: number;
    stats: VectorIndexStats;
}

export interface SystemPromptSectionPreview {
    id: string;
    label: string;
    token_estimate: number;
    content: string;
}

export interface SystemPromptPreviewResponse {
    total_tokens: number;
    model: string;
    provider: string;
    vector_stats: VectorIndexStats;
    sections: SystemPromptSectionPreview[];
    retrieved_hits: VectorSearchHit[];
}

export const aiKnowledgeApi = {
    getStats: (): Promise<VectorIndexStats> => apiFetch<VectorIndexStats>("/ai/knowledge/stats"),

    reindex: (force = false): Promise<VectorReindexReport> =>
        apiFetch<VectorReindexReport>("/ai/knowledge/reindex", {
            method: "POST",
            body: JSON.stringify({ force }),
        }),

    search: (
        q: string,
        opts?: { limit?: number; sources?: string[] },
    ): Promise<{ query: string; count: number; hits: VectorSearchHit[] }> => {
        const params = new URLSearchParams({ q });
        if (opts?.limit) params.set("limit", String(opts.limit));
        if (opts?.sources && opts.sources.length > 0) {
            params.set("sources", opts.sources.join(","));
        }
        return apiFetch(`/ai/knowledge/search?${params.toString()}`);
    },

    getPromptPreview: (sampleQuery?: string): Promise<SystemPromptPreviewResponse> => {
        const qs = sampleQuery?.trim() ? `?q=${encodeURIComponent(sampleQuery.trim())}` : "";
        return apiFetch<SystemPromptPreviewResponse>(`/ai/knowledge/prompt-preview${qs}`);
    },
};
