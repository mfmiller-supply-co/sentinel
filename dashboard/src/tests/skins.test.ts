import { describe, expect, it } from "vitest";
import {
    BUILTIN_SKINS,
    decodeSkinShareInput,
    encodeSkinShareCode,
    normalizeSkinDefinition,
    sanitizeSkinCss,
} from "../skins/skins";

describe("Sentinel Skin & Layout Engine", () => {
    it("sanitizes dangerous CSS constructs while preserving safe layout rules", () => {
        const dirty = `
            @import url("https://evil.example/leak.css");
            [data-skin-slot="dock"] {
                border: 2px solid var(--accent);
                background-image: url("https://tracker.example/pixel.png");
                width: expression(alert(1));
            }
        `;
        const clean = sanitizeSkinCss(dirty);
        expect(clean).not.toContain("@import");
        expect(clean).not.toContain("https://tracker.example");
        expect(clean).not.toContain("expression(");
        expect(clean).toContain('[data-skin-slot="dock"]');
        expect(clean).toContain("border: 2px solid var(--accent);");
    });

    it("round-trips share codes and raw JSON cleanly", () => {
        const winamp = BUILTIN_SKINS.find((s) => s.id === "winamp-classic");
        expect(winamp).toBeDefined();
        if (!winamp) return;

        const code = encodeSkinShareCode(winamp);
        expect(code.startsWith("sentinel-skin:v1:")).toBe(true);

        const decoded = decodeSkinShareInput(code);
        expect(decoded.id).toBe("winamp-classic");
        expect(decoded.layout.shell).toBe("compact-strip");
        expect(decoded.layout.surface).toBe("bevel");
        expect(decoded.layout.header).toBe("lcd-marquee");
    });

    it("rejects malformed skin IDs and falls back safely on unknown layout values", () => {
        expect(normalizeSkinDefinition({ id: "../bad/id", name: "Bad", layout: {} })).toBeNull();
        const normalized = normalizeSkinDefinition({
            id: "brother-layout",
            name: "Brother Layout",
            layout: { shell: "topbar", surface: "brutalist", header: "full-bar", contentWidth: "full" },
        });
        expect(normalized).not.toBeNull();
        expect(normalized?.layout.shell).toBe("topbar");
        expect(normalized?.layout.surface).toBe("brutalist");
    });
});
