import { describe, expect, it } from "vitest";
import { isStaleChunkError } from "../pwa/chunkRecovery";

describe("stale-chunk update recovery detection", () => {
    it("detects stale JS/CSS chunk errors across Chrome, Safari/WebKit, Firefox, and Vite", () => {
        expect(
            isStaleChunkError(
                new TypeError(
                    "Failed to fetch dynamically imported module: https://sentinel.local/assets/HouseTwinPage-abc123.js",
                ),
            ),
        ).toBe(true);
        expect(isStaleChunkError(new TypeError("Importing a module script failed."))).toBe(true);
        expect(isStaleChunkError(new TypeError("error loading dynamically imported module"))).toBe(true);
        expect(isStaleChunkError(new Error("Unable to preload CSS for /assets/HouseTwinPage-old.css"))).toBe(
            true,
        );
        const chunkErr = new Error("Loading chunk 42 failed.");
        chunkErr.name = "ChunkLoadError";
        expect(isStaleChunkError(chunkErr)).toBe(true);
    });

    it("does not misclassify ordinary runtime errors as stale chunks", () => {
        expect(isStaleChunkError(new TypeError("Cannot read properties of undefined (reading 'id')"))).toBe(
            false,
        );
        expect(isStaleChunkError(new Error("HTTP 500 Internal Server Error"))).toBe(false);
        expect(isStaleChunkError(null)).toBe(false);
    });
});
