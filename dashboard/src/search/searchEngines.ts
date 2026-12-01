import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, sentinelQueries } from "../api/client";

export interface SearchEngineShortcut {
    prefix: string;
    name: string;
    url: string;
}

export interface SearchEnginesPreference {
    schema_version: number;
    default_engine: string;
    engines: SearchEngineShortcut[];
}

export interface SearchChip {
    prefix: string;
    name: string;
    kind: "engine" | "scope";
    url?: string;
}

export const BUILTIN_SCOPE_CHIPS: Record<string, { name: string; placeholder: string }> = {
    app: { name: "Apps", placeholder: "Filter applications & bookmarks…" },
    ws: { name: "Workspaces", placeholder: "Switch workspace…" },
    theme: { name: "Themes", placeholder: "Switch IDE theme live…" },
    rss: { name: "RSS Feeds", placeholder: "Search feed articles…" },
    cam: { name: "Cameras", placeholder: "Jump to camera or doorbell…" },
    manual: { name: "Manuals", placeholder: "Search inside archived PDF manuals…" },
    net: { name: "Resources", placeholder: "Filter household resources…" },
};

export const DEFAULT_SEARCH_ENGINES: SearchEnginesPreference = {
    schema_version: 1,
    default_engine: "ddg",
    engines: [
        { prefix: "g", name: "Google", url: "https://www.google.com/search?q=%s" },
        { prefix: "ddg", name: "DuckDuckGo", url: "https://duckduckgo.com/?q=%s" },
        { prefix: "gh", name: "GitHub", url: "https://github.com/search?q=%s" },
        { prefix: "mdn", name: "MDN Docs", url: "https://developer.mozilla.org/en-US/search?q=%s" },
        { prefix: "crates", name: "crates.io", url: "https://crates.io/search?q=%s" },
    ],
};

export const SUGGESTED_SEARCH_PRESETS: SearchEngineShortcut[] = [
    { prefix: "yt", name: "YouTube", url: "https://www.youtube.com/results?search_query=%s" },
    { prefix: "w", name: "Wikipedia", url: "https://en.wikipedia.org/w/index.php?search=%s" },
    { prefix: "r", name: "Reddit", url: "https://www.reddit.com/search/?q=%s" },
    { prefix: "k", name: "Kagi", url: "https://kagi.com/search?q=%s" },
    { prefix: "px", name: "Perplexity", url: "https://www.perplexity.ai/search?q=%s" },
    { prefix: "npm", name: "npm", url: "https://www.npmjs.com/search?q=%s" },
    { prefix: "pypi", name: "PyPI", url: "https://pypi.org/search/?q=%s" },
    { prefix: "maps", name: "Google Maps", url: "https://www.google.com/maps/search/%s" },
    { prefix: "az", name: "Amazon", url: "https://www.amazon.com/s?k=%s" },
    { prefix: "hn", name: "Hacker News", url: "https://hn.algolia.com/?q=%s" },
];

export function normalizePrefix(raw: string): string {
    return raw
        .trim()
        .toLowerCase()
        .replace(/:+$/, "")
        .replace(/[^a-z0-9_-]/g, "");
}

export function normalizeSearchEnginesPreference(raw: unknown): SearchEnginesPreference {
    if (!raw || typeof raw !== "object") {
        return DEFAULT_SEARCH_ENGINES;
    }
    const rec = raw as Record<string, unknown>;
    const rawEngines = Array.isArray(rec.engines) ? rec.engines : null;
    if (!rawEngines || rawEngines.length === 0) {
        return DEFAULT_SEARCH_ENGINES;
    }
    const seen = new Set<string>();
    const engines: SearchEngineShortcut[] = [];
    for (const item of rawEngines) {
        if (!item || typeof item !== "object") continue;
        const entry = item as Record<string, unknown>;
        const prefix = normalizePrefix(typeof entry.prefix === "string" ? entry.prefix : "");
        const name = typeof entry.name === "string" ? entry.name.trim() : "";
        const url = typeof entry.url === "string" ? entry.url.trim() : "";
        if (!prefix || !name || !url || seen.has(prefix)) continue;
        seen.add(prefix);
        engines.push({ prefix, name, url });
    }
    if (engines.length === 0) {
        return DEFAULT_SEARCH_ENGINES;
    }
    const candidateDefault =
        typeof rec.default_engine === "string" ? normalizePrefix(rec.default_engine) : "";
    const default_engine = engines.some((e) => e.prefix === candidateDefault)
        ? candidateDefault
        : (engines[0]?.prefix ?? "ddg");
    return {
        schema_version: typeof rec.schema_version === "number" ? rec.schema_version : 1,
        default_engine,
        engines,
    };
}

/**
 * Formats a search template supporting `%s`, `{query}`, or plain suffix concatenation.
 */
export function formatSearchUrl(template: string, query: string): string {
    const encoded = encodeURIComponent(query.trim());
    if (template.includes("%s")) {
        return template.replaceAll("%s", encoded);
    }
    if (template.includes("{query}")) {
        return template.replaceAll("{query}", encoded);
    }
    return `${template}${encoded}`;
}

/**
 * Detects if user input begins with a known `prefix:` shortcut (e.g. `ddg:` or `gh: rust`).
 */
export function matchShortcutChip(
    input: string,
    engines: SearchEngineShortcut[],
    includeScopes: boolean,
): { chip: SearchChip; rest: string } | null {
    const m = /^([a-z0-9_-]+):(.*)$/i.exec(input);
    if (!m) return null;
    const prefix = (m[1] ?? "").toLowerCase();
    const rest = (m[2] ?? "").replace(/^\s+/, "");
    const engine = engines.find((e) => e.prefix === prefix);
    if (engine) {
        return {
            chip: { prefix: engine.prefix, name: engine.name, kind: "engine", url: engine.url },
            rest,
        };
    }
    if (includeScopes && BUILTIN_SCOPE_CHIPS[prefix]) {
        return {
            chip: { prefix, name: BUILTIN_SCOPE_CHIPS[prefix].name, kind: "scope" },
            rest,
        };
    }
    return null;
}

export function useSearchEngines() {
    const queryClient = useQueryClient();
    const query = useQuery(sentinelQueries.searchEngines());
    const config = normalizeSearchEnginesPreference(query.data);

    const saveMutation = useMutation({
        mutationFn: async (next: SearchEnginesPreference) => {
            await api.putPreference("search_engines", next);
            return next;
        },
        onSuccess: (saved) => {
            queryClient.setQueryData(["preference", "search_engines"], saved);
        },
    });

    return {
        config,
        engines: config.engines,
        defaultEngine: config.engines.find((e) => e.prefix === config.default_engine) ?? config.engines[0],
        isLoading: query.isLoading,
        save: saveMutation.mutate,
        saveAsync: saveMutation.mutateAsync,
        isSaving: saveMutation.isPending,
    };
}
