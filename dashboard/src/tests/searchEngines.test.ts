import { describe, expect, it } from "vitest";
import {
    DEFAULT_SEARCH_ENGINES,
    formatSearchUrl,
    matchShortcutChip,
    normalizeSearchEnginesPreference,
} from "../search/searchEngines";

describe("searchEngines", () => {
    it("formats %s, {query}, and plain suffix templates", () => {
        expect(formatSearchUrl("https://duckduckgo.com/?q=%s", "rust tokio")).toBe(
            "https://duckduckgo.com/?q=rust%20tokio",
        );
        expect(formatSearchUrl("https://github.com/search?q={query}&type=code", "axum")).toBe(
            "https://github.com/search?q=axum&type=code",
        );
        expect(formatSearchUrl("https://crates.io/search?q=", "diesel")).toBe(
            "https://crates.io/search?q=diesel",
        );
    });

    it("matches custom engine prefixes and built-in command palette scopes into chips", () => {
        const engines = [
            ...DEFAULT_SEARCH_ENGINES.engines,
            { prefix: "yt", name: "YouTube", url: "https://www.youtube.com/results?search_query=%s" },
        ];

        expect(matchShortcutChip("ddg:", engines, false)).toEqual({
            chip: {
                prefix: "ddg",
                name: "DuckDuckGo",
                kind: "engine",
                url: "https://duckduckgo.com/?q=%s",
            },
            rest: "",
        });

        expect(matchShortcutChip("yt: gruvbox theme", engines, true)).toEqual({
            chip: {
                prefix: "yt",
                name: "YouTube",
                kind: "engine",
                url: "https://www.youtube.com/results?search_query=%s",
            },
            rest: "gruvbox theme",
        });

        expect(matchShortcutChip("theme: nord", engines, true)).toEqual({
            chip: { prefix: "theme", name: "Themes", kind: "scope" },
            rest: "nord",
        });

        expect(matchShortcutChip("theme: nord", engines, false)).toBeNull();
        expect(matchShortcutChip("unknown: hello", engines, true)).toBeNull();
    });

    it("normalizes backend preferences safely and falls back to defaults", () => {
        expect(normalizeSearchEnginesPreference(null)).toEqual(DEFAULT_SEARCH_ENGINES);
        const normalized = normalizeSearchEnginesPreference({
            default_engine: "yt",
            engines: [{ prefix: "YT:", name: "YouTube", url: "https://youtube.com/results?search_query=%s" }],
        });
        expect(normalized.default_engine).toBe("yt");
        expect(normalized.engines).toHaveLength(1);
        expect(normalized.engines[0]?.prefix).toBe("yt");
    });
});
