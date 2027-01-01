import { apiFetch } from "./http";

export interface AiUsageSnapshot {
    provider: string;
    model: string;
    rpm_used: number;
    rpm_limit: number;
    tpm_used: number;
    tpm_limit: number;
    rpd_used: number;
    rpd_limit: number;
    today_prompt_tokens: number;
    today_output_tokens: number;
    today_thought_tokens: number;
    today_cached_tokens: number;
    last_prompt_tokens: number;
    last_cached_tokens: number;
    semantic_cache_hits: number;
    embed_cache_hits: number;
    embed_calls_today: number;
    rate_limit_retries_today: number;
    last_rate_limit_at: string | null;
}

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
    getUsage: (): Promise<AiUsageSnapshot> => apiFetch<AiUsageSnapshot>("/api/v1/ai/usage"),

    getStats: (): Promise<VectorIndexStats> => apiFetch<VectorIndexStats>("/api/v1/ai/knowledge/stats"),

    reindex: (force = false): Promise<VectorReindexReport> =>
        apiFetch<VectorReindexReport>("/api/v1/ai/knowledge/reindex", {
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
        return apiFetch(`/api/v1/ai/knowledge/search?${params.toString()}`);
    },

    getPromptPreview: (sampleQuery?: string): Promise<SystemPromptPreviewResponse> => {
        const qs = sampleQuery?.trim() ? `?q=${encodeURIComponent(sampleQuery.trim())}` : "";
        return apiFetch<SystemPromptPreviewResponse>(`/api/v1/ai/knowledge/prompt-preview${qs}`);
    },

    approvePendingAction: (actionId: string): Promise<Record<string, unknown>> =>
        apiFetch<Record<string, unknown>>(
            `/api/v1/ai/pending-actions/${encodeURIComponent(actionId)}/approve`,
            {
                method: "POST",
            },
        ),

    denyPendingAction: (
        actionId: string,
        reason?: string,
    ): Promise<{ ok: boolean; id: string; status: string }> =>
        apiFetch(`/api/v1/ai/pending-actions/${encodeURIComponent(actionId)}/deny`, {
            method: "POST",
            body: JSON.stringify(reason ? { reason } : {}),
        }),

    listTriageBriefs: (
        status?: "open" | "acknowledged" | "dismissed",
    ): Promise<{ briefs: AiTriageBrief[]; open_count: number }> => {
        const qs = status ? `?status=${encodeURIComponent(status)}` : "";
        return apiFetch(`/api/v1/ai/triage-briefs${qs}`);
    },

    updateTriageBriefStatus: (
        id: string,
        status: "open" | "acknowledged" | "dismissed",
    ): Promise<{ ok: boolean; id: string; status: string }> =>
        apiFetch(`/api/v1/ai/triage-briefs/${encodeURIComponent(id)}`, {
            method: "PATCH",
            body: JSON.stringify({ status }),
        }),

    getPersona: (): Promise<AiActorPersona> => apiFetch<AiActorPersona>("/api/v1/ai/preferences"),

    setPersona: (persona: "operator" | "household"): Promise<AiActorPersona> =>
        apiFetch<AiActorPersona>("/api/v1/ai/preferences", {
            method: "PUT",
            body: JSON.stringify({ persona }),
        }),

    listRunbookRevisions: (opts?: {
        slug?: string;
        status?: string;
    }): Promise<{ revisions: AiRunbookPatchRevision[]; pending_review_count: number }> => {
        const params = new URLSearchParams();
        if (opts?.slug) params.set("slug", opts.slug);
        if (opts?.status) params.set("status", opts.status);
        const qs = params.toString() ? `?${params.toString()}` : "";
        return apiFetch(`/api/v1/ai/runbook-revisions${qs}`);
    },

    promoteRunbookRevision: (id: string): Promise<Record<string, unknown>> =>
        apiFetch(`/api/v1/ai/runbook-revisions/${encodeURIComponent(id)}/promote`, { method: "POST" }),

    rollbackRunbookRevision: (id: string): Promise<Record<string, unknown>> =>
        apiFetch(`/api/v1/ai/runbook-revisions/${encodeURIComponent(id)}/rollback`, { method: "POST" }),

    listTimers: (includeFinished = true): Promise<{ timers: AiScheduledTimer[]; active_count: number }> =>
        apiFetch(`/api/v1/ai/timers?include_finished=${includeFinished ? "true" : "false"}`),

    cancelTimer: (id: string): Promise<{ ok: boolean; timer: AiScheduledTimer }> =>
        apiFetch(`/api/v1/ai/timers/${encodeURIComponent(id)}/cancel`, { method: "POST" }),

    extendTimer: (id: string, addSeconds = 300): Promise<{ ok: boolean; timer: AiScheduledTimer }> =>
        apiFetch(`/api/v1/ai/timers/${encodeURIComponent(id)}/extend`, {
            method: "POST",
            body: JSON.stringify({ add_seconds: addSeconds }),
        }),

    runTimerNow: (id: string): Promise<{ ok: boolean; timer: AiScheduledTimer }> =>
        apiFetch(`/api/v1/ai/timers/${encodeURIComponent(id)}/run-now`, { method: "POST" }),

    listRoutines: (): Promise<{ routines: AiRoutine[]; count: number }> => apiFetch("/api/v1/ai/routines"),

    runRoutine: (id: string): Promise<Record<string, unknown>> =>
        apiFetch(`/api/v1/ai/routines/${encodeURIComponent(id)}/run`, { method: "POST" }),

    deleteRoutine: (id: string): Promise<Record<string, unknown>> =>
        apiFetch(`/api/v1/ai/routines/${encodeURIComponent(id)}`, { method: "DELETE" }),

    searchChatMessages: (q: string, limit = 25): Promise<{ hits: AiChatSearchHit[]; count: number }> =>
        apiFetch(`/api/v1/ai/chat/search?q=${encodeURIComponent(q)}&limit=${limit}`),

    listPinnedMessages: (): Promise<{ hits: AiChatSearchHit[]; count: number }> =>
        apiFetch("/api/v1/ai/chat/pinned"),

    setMessagePinned: (
        messageId: string,
        pinned: boolean,
    ): Promise<{ ok: boolean; message: { id: string; pinned: boolean } }> =>
        apiFetch(`/api/v1/ai/chat/messages/${encodeURIComponent(messageId)}/pin`, {
            method: "POST",
            body: JSON.stringify({ pinned }),
        }),

    truncateSessionFrom: (
        sessionId: string,
        messageId: string,
    ): Promise<{ ok: boolean; deleted_count: number }> =>
        apiFetch(
            `/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/truncate-from/${encodeURIComponent(messageId)}`,
            { method: "POST" },
        ),

    getBriefingSchedule: (): Promise<ConversationalBriefingConfig> =>
        apiFetch("/api/v1/ai/briefing/schedule"),

    updateBriefingSchedule: (cfg: ConversationalBriefingConfig): Promise<ConversationalBriefingConfig> =>
        apiFetch("/api/v1/ai/briefing/schedule", {
            method: "PUT",
            body: JSON.stringify(cfg),
        }),

    runBriefingNow: (
        slot: "morning" | "evening" = "morning",
        sendPush = false,
    ): Promise<{ ok: boolean; session_id: string; session_title: string; message_id: string }> =>
        apiFetch("/api/v1/ai/briefing/run-now", {
            method: "POST",
            body: JSON.stringify({ slot, send_push: sendPush }),
        }),

    listRoutineSuggestions: (): Promise<{ suggestions: RoutineSuggestion[]; count: number }> =>
        apiFetch("/api/v1/ai/routines/suggestions"),

    saveRoutine: (payload: {
        name: string;
        description?: string;
        steps: AiRoutineStep[];
    }): Promise<Record<string, unknown>> =>
        apiFetch("/api/v1/ai/routines", {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    forkSessionFrom: (
        sessionId: string,
        messageId: string,
    ): Promise<{ id: string; title: string; created_at: string; updated_at: string }> =>
        apiFetch(
            `/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/fork/${encodeURIComponent(messageId)}`,
            { method: "POST" },
        ),

    compactSession: (
        sessionId: string,
    ): Promise<{
        ok: boolean;
        compacted_messages: number;
        estimated_tokens_saved: number;
        summary: string;
    }> =>
        apiFetch(`/api/v1/ai/chat/sessions/${encodeURIComponent(sessionId)}/compact`, {
            method: "POST",
        }),

    listPromptShortcuts: (): Promise<{ shortcuts: PromptShortcut[] }> =>
        apiFetch("/api/v1/ai/prompt-shortcuts"),

    savePromptShortcuts: (shortcuts: PromptShortcut[]): Promise<{ shortcuts: PromptShortcut[] }> =>
        apiFetch("/api/v1/ai/prompt-shortcuts", {
            method: "PUT",
            body: JSON.stringify({ shortcuts }),
        }),

    synthesizeSpeechBlob: async (
        text: string,
        profileId?: string | null,
        voice = "alloy",
    ): Promise<Blob | null> => {
        try {
            const resp = await fetch("/api/v1/ai/speak", {
                method: "POST",
                credentials: "include",
                headers: { "Content-Type": "application/json" },
                body: JSON.stringify({ text, profile_id: profileId ?? undefined, voice }),
            });
            if (!resp.ok) return null;
            const ct = resp.headers.get("content-type") ?? "";
            if (!ct.startsWith("audio/")) return null;
            const blob = await resp.blob();
            return blob.size > 128 ? blob : null;
        } catch {
            return null;
        }
    },
};

export interface RoutineSuggestion {
    id: string;
    suggested_name: string;
    reason: string;
    time_window: string;
    occurrences: number;
    steps: AiRoutineStep[];
}

export interface PromptShortcut {
    id: string;
    label: string;
    prompt: string;
    focus?: "sre" | "home" | "concise" | null;
}

export interface AiRoutineStep {
    tool: string;
    arguments: Record<string, unknown>;
    delay_seconds: number;
    label?: string | null;
}

export interface AiRoutine {
    id: string;
    slug: string;
    name: string;
    description: string;
    steps: AiRoutineStep[];
    last_run_at?: string | null;
    run_count: number;
    created_at: string;
    updated_at: string;
}

export interface AiChatSearchHit {
    session_id: string;
    session_title: string;
    message_id: string;
    role: string;
    snippet: string;
    pinned: boolean;
    created_at: string;
}

export interface ConversationalBriefingConfig {
    enabled: boolean;
    morning_time: string;
    evening_enabled: boolean;
    evening_time: string;
    send_push: boolean;
    actor_id?: string | null;
}

export interface AiScheduledTimer {
    id: string;
    label: string;
    action_tool: string;
    action_args: Record<string, unknown>;
    duration_secs: number;
    remaining_secs?: number;
    fire_at: string;
    fire_at_local?: string;
    status: "scheduled" | "running" | "completed" | "cancelled" | "failed" | "expired" | string;
    result_summary?: string | null;
    fired_at?: string | null;
    created_at: string;
}

export interface AiRunbookPatchRevision {
    id: string;
    slug: string;
    filename: string;
    rationale: string;
    unified_diff: string;
    trust_tier: "authoritative_manual" | "agent_draft" | "incident_note" | string;
    status: "applied_unpromoted" | "quarantined" | "promoted" | "rolled_back" | "expired" | string;
    triage_brief_id: string | null;
    expires_at: string | null;
    created_by: string;
    promoted_by: string | null;
    promoted_at: string | null;
    created_at: string;
}

export interface AiTriageFinding {
    source?: string;
    label?: string;
    detail?: string;
}

export interface AiTriageRecommendedAction {
    label?: string;
    prompt?: string;
}

export interface AiTriageBrief {
    id: string;
    trigger_key: string;
    trigger_kind: string;
    severity: "critical" | "warning" | "info" | string;
    title: string;
    summary: string;
    findings: AiTriageFinding[];
    recommended_actions: AiTriageRecommendedAction[];
    status: "open" | "acknowledged" | "dismissed" | string;
    session_id: string | null;
    created_at: string;
}

export interface AiActorPersona {
    actor_id: string;
    persona: "operator" | "household";
    is_override: boolean;
    default_persona: "operator" | "household";
}
