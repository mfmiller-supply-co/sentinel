import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { fuzzyScore } from "../components/CommandPalette";
import { detectShortcutConflicts, resolveShortcutKey } from "../hotkeys/registry";
import { AppIcon, suggestIconFromNameAndUrl } from "../icons/iconCatalog";
import {
    BUILTIN_THEMES,
    DEFAULT_APPEARANCE,
    DEFAULT_THEME,
    applyThemeToDocument,
    buildThemeCssVars,
    contrastRatio,
    evaluateThemeContrast,
} from "../theme/themes";
import { WIDGET_CATALOG, getWidgetMeta } from "../widgets/registry";

describe("IDE Theme Engine", () => {
    it("defaults to authentic Gruvbox Dark Medium with >= 30 canonical themes", () => {
        expect(DEFAULT_APPEARANCE.theme_id).toBe("gruvbox-dark-medium");
        expect(BUILTIN_THEMES.length).toBeGreaterThanOrEqual(30);
        expect(DEFAULT_THEME.id).toBe("gruvbox-dark-medium");
        expect(DEFAULT_THEME.palette.bgCanvas).toBe("#282828");
        expect(DEFAULT_THEME.palette.textPrimary).toBe("#ebdbb2");
        expect(DEFAULT_THEME.palette.accent).toBe("#fe8019");
    });

    it("passes WCAG AA contrast on Gruvbox Dark and generates full CSS token set", () => {
        const checks = evaluateThemeContrast(DEFAULT_THEME);
        expect(checks[0]?.passesAA).toBe(true);
        expect(contrastRatio("#ffffff", "#000000")).toBeCloseTo(21, 0);

        const vars = buildThemeCssVars(DEFAULT_THEME, DEFAULT_APPEARANCE);
        expect(vars["--bg-canvas"]).toBe("#282828");
        expect(vars["--accent"]).toBe("#fe8019");
        expect(vars["--syntax-keyword"]).toBe("#d3869b");

        applyThemeToDocument(DEFAULT_THEME, DEFAULT_APPEARANCE);
        expect(document.documentElement.dataset.themeId).toBe("gruvbox-dark-medium");
        expect(document.documentElement.dataset.theme).toBe("dark");
    });
});

describe("Command Palette Fuzzy Ranking", () => {
    it("ranks exact and prefix matches above loose subsequence matches", () => {
        const exact = fuzzyScore("proxmox", "Proxmox");
        const prefix = fuzzyScore("prox", "Proxmox VE");
        const subseq = fuzzyScore("pxv", "Proxmox VE");
        const miss = fuzzyScore("zzzz", "Proxmox VE");

        expect(exact).toBeGreaterThan(prefix);
        expect(prefix).toBeGreaterThan(subseq);
        expect(subseq).toBeGreaterThan(0);
        expect(miss).toBe(0);
    });
});

describe("Keyboard Shortcut Registry", () => {
    it("detects conflicting user overrides and resolves defaults cleanly", () => {
        expect(resolveShortcutKey("command_palette.open", {})).toBe("Mod+K");
        expect(detectShortcutConflicts({})).toHaveLength(0);

        const conflicts = detectShortcutConflicts({
            "workspace.toggle_edit": "Mod+K",
        });
        expect(conflicts.length).toBeGreaterThan(0);
        expect(conflicts[0]?.ids).toContain("command_palette.open");
        expect(conflicts[0]?.ids).toContain("workspace.toggle_edit");
    });
});

describe("Icon Catalog & Widget Registry", () => {
    it("auto-suggests curated brand icons and renders monograms cleanly", () => {
        const prox = suggestIconFromNameAndUrl("Proxmox Cluster", "https://pve.lan:8006");
        expect(prox).toEqual({ kind: "catalog", source: "dashboard-icons", slug: "proxmox" });

        const custom = suggestIconFromNameAndUrl("My Bakery", "https://bakery.local");
        expect(custom).toEqual({ kind: "monogram", text: "MB" });

        render(<AppIcon icon={custom} />);
        expect(screen.getByText("MB")).toBeInTheDocument();
    });

    it("provides typed widget catalog metadata with sensible spans", () => {
        expect(WIDGET_CATALOG.length).toBeGreaterThanOrEqual(12);
        const searchMeta = getWidgetMeta("search_bar");
        expect(searchMeta.defaultColSpan).toBe(12);
        const rssMeta = getWidgetMeta("rss_feed");
        expect(rssMeta.category).toBe("Information");
    });
});
