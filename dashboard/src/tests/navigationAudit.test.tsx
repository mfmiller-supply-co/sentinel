import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Kbd, KbdChord } from "../components/shellPrimitives";
import {
    RAIL_NAV_IDS,
    SIDEBAR_PRIMARY_GROUPS,
    TOPBAR_PRIMARY_IDS,
    groupNavItems,
} from "../components/shell/navConstants";
import { NAV_GROUPS, NAV_ITEMS, getVisibleNavItems } from "../navigation/registry";
import { ALL_DOCK_CANDIDATES, DEFAULT_DOCK_PATHS } from "../pwa/mobilePreferences";
import {
    BUILTIN_THEMES,
    DEFAULT_LIGHT_THEME,
    DEFAULT_THEME,
    contrastRatio,
    evaluateThemeContrast,
} from "../theme/themes";

describe("Navigation Reorganization Integrity (R1)", () => {
    it("uses the canonical 4-group hierarchy with unique IDs, paths, and shortcut hints", () => {
        expect(NAV_GROUPS.map((g) => g.key)).toEqual([
            "home",
            "rooms_systems",
            "house_network",
            "system_admin",
        ]);
        expect(SIDEBAR_PRIMARY_GROUPS.map((g) => g.key)).toEqual(["home", "rooms_systems", "house_network"]);

        const ids = NAV_ITEMS.map((i) => i.id);
        expect(new Set(ids).size).toBe(ids.length);

        const paths = NAV_ITEMS.map((i) => i.path);
        expect(new Set(paths).size).toBe(paths.length);

        const hints = NAV_ITEMS.map((i) => i.shortcutHint).filter((h): h is string => Boolean(h));
        expect(new Set(hints).size).toBe(hints.length);
    });

    it("maps every non-subroute NAV_ITEM into groupNavItems without duplicates and marks /lab devOnly", () => {
        const grouped = groupNavItems(NAV_ITEMS);
        const groupedIds = grouped.flatMap((g) => g.items.map((i) => i.id));
        const expectedNonSubIds = NAV_ITEMS.filter((i) => !i.isSubRoute).map((i) => i.id);

        expect(new Set(groupedIds).size).toBe(groupedIds.length);
        expect(groupedIds).toEqual(expectedNonSubIds);

        const lab = NAV_ITEMS.find((i) => i.id === "lab");
        expect(lab?.devOnly).toBe(true);
        expect(lab?.path).toBe("/lab");

        const visible = getVisibleNavItems();
        expect(visible.some((i) => i.id === "lab")).toBe(import.meta.env.DEV);
    });

    it("keeps desktop rail, topbar primary IDs, and mobile dock candidates consistent with NAV_ITEMS", () => {
        const nonSubIds = new Set(NAV_ITEMS.filter((i) => !i.isSubRoute).map((i) => i.id));
        const nonSubPaths = new Set(NAV_ITEMS.filter((i) => !i.isSubRoute).map((i) => i.path));

        expect(new Set(RAIL_NAV_IDS).size).toBe(RAIL_NAV_IDS.length);
        for (const id of RAIL_NAV_IDS) {
            expect(nonSubIds.has(id)).toBe(true);
        }

        expect(new Set(TOPBAR_PRIMARY_IDS).size).toBe(TOPBAR_PRIMARY_IDS.length);
        for (const id of TOPBAR_PRIMARY_IDS) {
            expect(nonSubIds.has(id)).toBe(true);
        }

        expect(DEFAULT_DOCK_PATHS).toHaveLength(4);
        for (const path of DEFAULT_DOCK_PATHS) {
            expect(nonSubPaths.has(path)).toBe(true);
        }
        for (const cand of ALL_DOCK_CANDIDATES) {
            expect(nonSubPaths.has(cand.path)).toBe(true);
        }
    });

    it("covers every non-parameterized authenticated route in App.tsx via registry or HouseSubNav", () => {
        const appSource = readFileSync(resolve(process.cwd(), "src/App.tsx"), "utf8");
        const appPaths = [...appSource.matchAll(/path:\s*"([^"]+)"/g)]
            .map((m) => m[1])
            .filter((p): p is string => Boolean(p));

        const registryPaths = new Set(NAV_ITEMS.map((i) => i.path));
        const houseSubNavPaths = new Set([
            "/house/electrical",
            "/house/relationships",
            "/house/manuals",
            "/house/binder",
        ]);
        const nonParameterizedRoutes = appPaths.filter((p) => !p.includes("$"));

        expect(nonParameterizedRoutes.length).toBeGreaterThanOrEqual(25);
        for (const route of nonParameterizedRoutes) {
            expect(registryPaths.has(route) || houseSubNavPaths.has(route)).toBe(true);
        }

        // Verify previously orphaned routes are now grouped in desktop & mobile primary/secondary nav
        const groupedPaths = new Set(groupNavItems(NAV_ITEMS).flatMap((g) => g.items.map((i) => i.path)));
        expect(groupedPaths.has("/overview")).toBe(true);
        expect(groupedPaths.has("/spaces")).toBe(true);
    });
});

describe("WCAG 2.2 AA Contrast Parity (R3)", () => {
    it("passes all evaluateThemeContrast checks (>= 4.5:1) including Muted Text / Surface on default dark and light themes", () => {
        for (const theme of [DEFAULT_THEME, DEFAULT_LIGHT_THEME]) {
            const checks = evaluateThemeContrast(theme);
            expect(checks.some((c) => c.label === "Muted Text / Surface")).toBe(true);
            for (const c of checks) {
                expect(c.passesAA, `${theme.id} failed ${c.label} (${c.ratio}:1)`).toBe(true);
            }
        }
    });

    it("ensures Gruvbox Light variants, GitHub Light, and High Contrast Light meet AA >= 4.5:1 for muted, ok, and warn pairs", () => {
        const auditedIds = [
            "gruvbox-light-medium",
            "gruvbox-light-soft",
            "gruvbox-light-hard",
            "github-light",
            "high-contrast-light",
        ];
        for (const id of auditedIds) {
            const theme = BUILTIN_THEMES.find((t) => t.id === id);
            expect(theme, `Missing theme ${id}`).toBeDefined();
            if (!theme) continue;

            const checks = evaluateThemeContrast(theme);
            for (const c of checks) {
                expect(c.passesAA, `${id} failed ${c.label} (${c.ratio}:1)`).toBe(true);
            }
            expect(
                contrastRatio(theme.palette.ok, theme.palette.bgSurface),
                `${id} ok/bgSurface`,
            ).toBeGreaterThanOrEqual(4.5);
            expect(
                contrastRatio(theme.palette.warn, theme.palette.bgSurface),
                `${id} warn/bgSurface`,
            ).toBeGreaterThanOrEqual(4.5);
        }

        // Verify DEFAULT_LIGHT_THEME passes on bgSubtle too
        expect(
            contrastRatio(DEFAULT_LIGHT_THEME.palette.textMuted, DEFAULT_LIGHT_THEME.palette.bgSubtle),
        ).toBeGreaterThanOrEqual(4.5);
        expect(
            contrastRatio(DEFAULT_LIGHT_THEME.palette.ok, DEFAULT_LIGHT_THEME.palette.bgSubtle),
        ).toBeGreaterThanOrEqual(4.5);
    });

    it("ensures Primary Text / Surface passes AA >= 4.5:1 across every built-in light theme", () => {
        const lightThemes = BUILTIN_THEMES.filter((t) => t.mode === "light");
        expect(lightThemes.length).toBeGreaterThanOrEqual(10);
        for (const theme of lightThemes) {
            const ratio = contrastRatio(theme.palette.textPrimary, theme.palette.bgSurface);
            expect(
                ratio,
                `${theme.id} Primary Text / Surface (${ratio.toFixed(2)}:1)`,
            ).toBeGreaterThanOrEqual(4.5);
        }
    });
});

describe("Sculpted <Kbd> & <KbdChord> Keycaps (R3)", () => {
    it("renders sculpted aria-hidden <kbd> caps with vector SVG glyphs and sr-only accessible text", () => {
        const { container } = render(<Kbd>⌘K</Kbd>);
        const wrapper = screen.getByLabelText("⌘K");
        expect(wrapper).toBeInTheDocument();
        expect(screen.getByText("⌘K")).toHaveClass("sr-only");

        const caps = container.querySelectorAll("kbd");
        expect(caps).toHaveLength(2);
        for (const cap of caps) {
            expect(cap).toHaveAttribute("aria-hidden", "true");
        }
        expect(caps[0]?.querySelector("svg")).not.toBeNull();
        expect(caps[1]?.textContent).toBe("K");
    });

    it("renders KbdChord with vector SVG glyphs for modifier and arrow keys and respects responsive hidden classes", () => {
        const { container } = render(
            <KbdChord keys={["⇧", "⌥", "⌃", "↵", "↑", "↓", "←", "→"]} className="hidden md:inline-flex" />,
        );
        const wrapper = screen.getByLabelText("⇧ ⌥ ⌃ ↵ ↑ ↓ ← →");
        expect(wrapper).toHaveClass("hidden", "md:inline-flex");
        expect(wrapper).not.toHaveClass("inline-flex");

        const caps = container.querySelectorAll("kbd");
        expect(caps).toHaveLength(8);
        for (const cap of caps) {
            expect(cap).toHaveAttribute("aria-hidden", "true");
            expect(cap.querySelector("svg")).not.toBeNull();
        }
    });
});
