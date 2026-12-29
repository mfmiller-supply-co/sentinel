import { apiFetch } from "./http";

export interface RunbookHeading {
    level: number;
    text: string;
    id: string;
}

export interface RunbookPageSummary {
    slug: string;
    filename: string;
    title: string;
    category: string;
    order: number;
    updated: string;
    summary: string;
    tags: string[];
    size_bytes: number;
    mtime: string;
    is_home: boolean;
    snippet?: string;
}

export interface RunbookCategoryGroup {
    category: string;
    pages: RunbookPageSummary[];
}

export interface RunbookListResponse {
    available: boolean;
    root_dir: string;
    error?: string;
    total: number;
    categories: RunbookCategoryGroup[];
    pages: RunbookPageSummary[];
}

export interface RunbookPageDetail {
    slug: string;
    filename: string;
    title: string;
    category: string;
    order: number;
    updated: string;
    summary: string;
    tags: string[];
    body: string;
    raw_markdown: string;
    headings: RunbookHeading[];
    size_bytes: number;
    mtime: string;
    is_home: boolean;
}

export interface UpsertRunbookPageRequest {
    slug?: string;
    filename?: string;
    title?: string;
    category?: string;
    order?: number;
    summary?: string;
    tags?: string[];
    body?: string;
    raw_markdown?: string;
}

export interface RunbookUploadItem {
    kind: "page" | "asset" | string;
    filename: string;
    slug?: string;
    title?: string;
    url?: string;
    markdown?: string;
    size_bytes: number;
    content_type: string;
}

export interface RunbookUploadResponse {
    uploaded: RunbookUploadItem[];
}

export const runbookApi = {
    listPages: (params?: { q?: string; category?: string }) => {
        const sp = new URLSearchParams();
        if (params?.q?.trim()) sp.set("q", params.q.trim());
        if (params?.category?.trim()) sp.set("category", params.category.trim());
        const qs = sp.toString();
        return apiFetch<RunbookListResponse>(`/api/runbook/pages${qs ? `?${qs}` : ""}`);
    },

    getPage: (slug: string) => apiFetch<RunbookPageDetail>(`/api/runbook/pages/${encodeURIComponent(slug)}`),

    createPage: (req: UpsertRunbookPageRequest) =>
        apiFetch<RunbookPageDetail>("/api/runbook/pages", {
            method: "POST",
            body: JSON.stringify(req),
        }),

    updatePage: (slug: string, req: UpsertRunbookPageRequest) =>
        apiFetch<RunbookPageDetail>(`/api/runbook/pages/${encodeURIComponent(slug)}`, {
            method: "PUT",
            body: JSON.stringify(req),
        }),

    deletePage: (slug: string, force = false) =>
        apiFetch<{ deleted: boolean; slug: string; filename: string }>(
            `/api/runbook/pages/${encodeURIComponent(slug)}${force ? "?force=true" : ""}`,
            { method: "DELETE" },
        ),

    uploadFiles: (files: File[], overwrite = false) => {
        const fd = new FormData();
        fd.append("overwrite", overwrite ? "true" : "false");
        for (const f of files) {
            fd.append("file", f, f.name);
        }
        return apiFetch<RunbookUploadResponse>("/api/runbook/upload", {
            method: "POST",
            body: fd,
        });
    },
};
