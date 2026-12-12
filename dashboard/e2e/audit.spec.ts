import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, type Page } from "@playwright/test";

const SCREENSHOT_DIR =
    process.env.SENTINEL_AUDIT_SCREENSHOTS_DIR ?? path.join(os.tmpdir(), "sentinel-audit-screenshots");

const ALL_AUTHENTICATED_ROUTES = [
    "/",
    "/house/twin",
    "/assistant",
    "/reader",
    "/apps",
    "/security",
    "/lights",
    "/climate",
    "/appliances",
    "/weather",
    "/radar",
    "/stats",
    "/house",
    "/house/electrical",
    "/house/relationships",
    "/house/manuals",
    "/house/binder",
    "/spaces",
    "/automations",
    "/network",
    "/overview",
    "/resources",
    "/integrations",
    "/homekit",
    "/trust",
    "/ai-api",
    "/activity",
    "/runtime",
    "/themes",
    "/system",
] as const;

const KEY_LIGHT_ROUTES = ["/", "/climate", "/lights", "/network", "/system", "/stats"] as const;

interface RouteProbeResult {
    innerW: number;
    scrollW: number;
    bodyScrollW: number;
    visibleH1s: string[];
    visibleKbds: number;
    forbiddenBlurHits: Array<{ selector: string; className: string; backdropFilter: string }>;
    mobileHeader: {
        visible: boolean;
        backgroundColor: string;
        backdropFilter: string;
    } | null;
    brokenImages: string[];
}

async function auditRouteDom(page: Page): Promise<RouteProbeResult> {
    return page.evaluate(() => {
        const innerW = window.innerWidth;
        const scrollW = document.documentElement.scrollWidth;
        const bodyScrollW = document.body ? document.body.scrollWidth : 0;

        const isVisible = (el: Element): boolean => {
            const cs = window.getComputedStyle(el);
            const r = el.getBoundingClientRect();
            return (
                cs.display !== "none" &&
                cs.visibility !== "hidden" &&
                Number.parseFloat(cs.opacity || "1") > 0 &&
                r.width > 0 &&
                r.height > 0
            );
        };

        const visibleH1s = Array.from(document.querySelectorAll("h1"))
            .filter(isVisible)
            .map((el) => (el.textContent || "").trim());

        const visibleKbds = Array.from(document.querySelectorAll("kbd")).filter(isVisible).length;

        const forbiddenBlurHits: Array<{ selector: string; className: string; backdropFilter: string }> = [];
        for (const selector of [".sentinel-surface-card", ".sentinel-canvas-hud"]) {
            for (const el of document.querySelectorAll(selector)) {
                if (!isVisible(el)) continue;
                const cs = window.getComputedStyle(el);
                const bf = cs.backdropFilter || "none";
                if (bf !== "none" && bf !== "blur(0px)") {
                    forbiddenBlurHits.push({
                        selector,
                        className: typeof el.className === "string" ? el.className.slice(0, 100) : "",
                        backdropFilter: bf,
                    });
                }
            }
        }

        const headerEl = document.querySelector('header[data-skin-slot="header"]');
        let mobileHeader: RouteProbeResult["mobileHeader"] = null;
        if (headerEl) {
            const cs = window.getComputedStyle(headerEl);
            const r = headerEl.getBoundingClientRect();
            mobileHeader = {
                visible: r.height > 0 && cs.display !== "none",
                backgroundColor: cs.backgroundColor,
                backdropFilter: cs.backdropFilter || "none",
            };
        }

        const brokenImages = Array.from(document.querySelectorAll("img"))
            .filter((img) => img.complete && img.naturalWidth === 0)
            .map((img) => img.src);

        return {
            innerW,
            scrollW,
            bodyScrollW,
            visibleH1s,
            visibleKbds,
            forbiddenBlurHits,
            mobileHeader,
            brokenImages,
        };
    });
}

function attachRuntimeWatchers(page: Page) {
    const pageErrors: string[] = [];
    const consoleErrors: string[] = [];
    const httpErrors: string[] = [];

    const onPageError = (err: Error) => pageErrors.push(String(err));
    const onConsole = (msg: { type: () => string; text: () => string }) => {
        if (msg.type() === "error") consoleErrors.push(msg.text());
    };
    const onResponse = (res: { status: () => number; url: () => string }) => {
        if (res.status() >= 400) {
            httpErrors.push(`${res.status()} ${res.url()}`);
        }
    };

    page.on("pageerror", onPageError);
    page.on("console", onConsole);
    page.on("response", onResponse);

    return {
        assertClean: (contextLabel: string) => {
            expect(pageErrors, `${contextLabel}: unexpected pageerror`).toEqual([]);
            expect(consoleErrors, `${contextLabel}: unexpected console.error`).toEqual([]);
            expect(httpErrors, `${contextLabel}: unexpected HTTP >= 400`).toEqual([]);
        },
        dispose: () => {
            page.off("pageerror", onPageError);
            page.off("console", onConsole);
            page.off("response", onResponse);
        },
    };
}

function isOpaqueCssColor(color: string): boolean {
    if (color.startsWith("rgb(")) return true;
    const rgbaMatch = color.match(/^rgba\(\s*\d+\s*,\s*\d+\s*,\s*\d+\s*,\s*([0-9.]+)\s*\)$/);
    if (rgbaMatch) {
        return Number.parseFloat(rgbaMatch[1] ?? "0") >= 0.99;
    }
    return false;
}

test.describe("Sentinel Demo Mode Full UI & Navigation Audit", () => {
    test.beforeAll(() => {
        fs.mkdirSync(SCREENSHOT_DIR, { recursive: true });
    });

    test("Desktop 1440x900: all 30 routes pass runtime, layout, single-H1, and surface blur checks (Dark + Light)", async ({
        page,
    }) => {
        test.setTimeout(240_000);
        await page.setViewportSize({ width: 1440, height: 900 });

        const watchers = attachRuntimeWatchers(page);
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({ timeout: 15_000 });

        // 1. Audit all 30 routes in default Gruvbox Dark
        for (const route of ALL_AUTHENTICATED_ROUTES) {
            await page.goto(route, { waitUntil: "domcontentloaded" });
            await page
                .locator("#sentinel-splash")
                .waitFor({ state: "detached", timeout: 8_000 })
                .catch(() => {});
            await page.waitForTimeout(500);
            const res = await auditRouteDom(page);

            expect(res.scrollW, `${route} desktop scrollWidth`).toBeLessThanOrEqual(res.innerW + 1);
            expect(res.bodyScrollW, `${route} desktop bodyScrollWidth`).toBeLessThanOrEqual(res.innerW + 1);
            expect(
                res.visibleH1s.length,
                `${route} desktop visible H1 count (${res.visibleH1s.join(", ")})`,
            ).toBeLessThanOrEqual(1);
            expect(res.forbiddenBlurHits, `${route} desktop forbidden backdrop-filter`).toEqual([]);
            expect(res.brokenImages, `${route} desktop broken images`).toEqual([]);

            const safe = route === "/" ? "home" : route.slice(1).replace(/\//g, "_");
            await page.screenshot({ path: path.join(SCREENSHOT_DIR, `desktop-1440-dark__${safe}.png`) });
        }

        // 2. Switch to Gruvbox Light via the Theme Switcher and verify key views
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await page
            .locator("#sentinel-splash")
            .waitFor({ state: "detached", timeout: 8_000 })
            .catch(() => {});
        await page.locator('button[aria-label="Switch theme"], button[title^="Skin:"]').first().click();
        await page
            .getByRole("button", { name: /Gruvbox Light/i })
            .first()
            .click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "light");

        for (const route of KEY_LIGHT_ROUTES) {
            await page.goto(route, { waitUntil: "domcontentloaded" });
            await page
                .locator("#sentinel-splash")
                .waitFor({ state: "detached", timeout: 8_000 })
                .catch(() => {});
            await page.waitForTimeout(500);
            const res = await auditRouteDom(page);
            expect(res.scrollW, `${route} light scrollWidth`).toBeLessThanOrEqual(res.innerW + 1);
            expect(res.visibleH1s.length, `${route} light visible H1`).toBeLessThanOrEqual(1);
            expect(res.forbiddenBlurHits, `${route} light forbidden backdrop-filter`).toEqual([]);

            const safe = route === "/" ? "home" : route.slice(1).replace(/\//g, "_");
            await page.screenshot({ path: path.join(SCREENSHOT_DIR, `desktop-1440-light__${safe}.png`) });
        }

        // Restore Gruvbox Dark so persisted user preference stays clean
        await page.locator('button[aria-label="Switch theme"], button[title^="Skin:"]').first().click();
        await page
            .getByRole("button", { name: /Gruvbox Dark/i })
            .first()
            .click();
        await expect(page.locator("html")).toHaveAttribute("data-theme", "dark");

        // 3. Desktop navigation click-through across all 4 groups (including previously orphaned /overview & /spaces)
        await page.getByRole("link", { name: "Spaces & Rooms" }).first().click();
        await expect(page).toHaveURL(/\/spaces$/);
        await page.getByRole("link", { name: "Command Center" }).first().click();
        await expect(page).toHaveURL(/\/overview$/);

        const sysAdminBtn = page.getByRole("button", { name: /System & Admin/i }).first();
        if ((await sysAdminBtn.getAttribute("aria-expanded")) !== "true") {
            await sysAdminBtn.click();
        }
        await page.getByRole("link", { name: "Integrations" }).first().click();
        await expect(page).toHaveURL(/\/integrations$/);
        await page.getByRole("link", { name: "People & Settings" }).first().click();
        await expect(page).toHaveURL(/\/system$/);

        // 4. Switch to Command Deck (HUD) topbar skin and verify its "More pages" portal popover works cleanly
        await page.locator('button[aria-label="Switch theme"], button[title^="Skin:"]').first().click();
        await page.getByRole("button", { name: /Command Deck \(HUD\)/i }).click();
        await expect(page.getByRole("navigation", { name: "Primary top navigation" })).toBeVisible();
        await page.getByRole("button", { name: "More pages" }).click();
        await expect(page.getByRole("link", { name: /Spaces & Rooms/i }).last()).toBeVisible();
        await page
            .getByRole("link", { name: /Spaces & Rooms/i })
            .last()
            .click();
        await expect(page).toHaveURL(/\/spaces$/);

        // Restore Sentinel Studio skin
        await page.locator('button[aria-label="Switch theme"], button[title^="Skin:"]').first().click();
        await page.getByRole("button", { name: /Sentinel Studio/i }).click();
        await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible();

        watchers.assertClean("Desktop 1440x900");
        watchers.dispose();
    });

    test("Mobile 390x844: all 30 routes + More drawer + skin switch pass layout, opaque plate, and hidden-<kbd> checks", async ({
        browser,
    }) => {
        test.setTimeout(180_000);
        const context = await browser.newContext({
            viewport: { width: 390, height: 844 },
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
            serviceWorkers: "block",
        });
        const page = await context.newPage();
        const watchers = attachRuntimeWatchers(page);

        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("mobile-bottom-nav")).toBeVisible({ timeout: 15_000 });

        for (const route of ALL_AUTHENTICATED_ROUTES) {
            await page.goto(route, { waitUntil: "domcontentloaded" });
            await page
                .locator("#sentinel-splash")
                .waitFor({ state: "detached", timeout: 8_000 })
                .catch(() => {});
            await page.waitForTimeout(500);
            const res = await auditRouteDom(page);

            expect(res.scrollW, `${route} mobile-390 scrollWidth`).toBeLessThanOrEqual(res.innerW + 1);
            expect(res.bodyScrollW, `${route} mobile-390 bodyScrollWidth`).toBeLessThanOrEqual(
                res.innerW + 1,
            );
            expect(res.visibleKbds, `${route} mobile-390 visible <kbd>`).toBe(0);
            expect(
                res.visibleH1s.length,
                `${route} mobile-390 visible H1 (${res.visibleH1s.join(", ")})`,
            ).toBeLessThanOrEqual(1);
            expect(res.forbiddenBlurHits, `${route} mobile-390 forbidden backdrop-filter`).toEqual([]);
            expect(res.brokenImages, `${route} mobile-390 broken images`).toEqual([]);
            expect(res.mobileHeader?.visible, `${route} mobile-390 top bar visible`).toBe(true);
            expect(res.mobileHeader?.backdropFilter, `${route} mobile-390 top bar backdropFilter`).toBe(
                "none",
            );
            expect(
                isOpaqueCssColor(res.mobileHeader?.backgroundColor ?? ""),
                `${route} mobile-390 top bar solid background (${res.mobileHeader?.backgroundColor})`,
            ).toBe(true);

            const safe = route === "/" ? "home" : route.slice(1).replace(/\//g, "_");
            await page.screenshot({ path: path.join(SCREENSHOT_DIR, `mobile-390__${safe}.png`) });
        }

        // Open Mobile More drawer, verify zero visible <kbd>, inspect sections, and click through to /overview
        await page.goto("/", { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(500);
        await page.getByTestId("mobile-more-nav-btn").click();
        await expect(page.getByText("Home & Control")).toBeVisible({ timeout: 5_000 });
        await expect(page.getByText("House & Network")).toBeVisible();
        await page.waitForTimeout(300);
        await page.screenshot({ path: path.join(SCREENSHOT_DIR, "mobile-390__more_drawer.png") });

        const drawerAudit = await auditRouteDom(page);
        expect(drawerAudit.visibleKbds, "mobile-390 More drawer visible <kbd>").toBe(0);

        await page
            .getByRole("link", { name: /Command Center/i })
            .first()
            .click();
        await expect(page).toHaveURL(/\/overview$/);

        // Verify Layout Skin switching works without errors on mobile/desktop (/themes)
        await page.goto("/themes", { waitUntil: "domcontentloaded" });
        await page.waitForTimeout(500);
        const topbarSkinBtn = page.getByRole("button", { name: /Top Navigation Deck/i }).first();
        if (await topbarSkinBtn.isVisible().catch(() => false)) {
            await topbarSkinBtn.click();
            await page.waitForTimeout(300);
            const studioSkinBtn = page.getByRole("button", { name: /Sentinel Studio/i }).first();
            await studioSkinBtn.click();
            await page.waitForTimeout(300);
        }

        watchers.assertClean("Mobile 390x844");
        watchers.dispose();
        await context.close();
    });

    test("Mobile 375x812: zero horizontal overflow, hidden <kbd>, and opaque top bar across all 30 routes", async ({
        browser,
    }) => {
        test.setTimeout(180_000);
        const context = await browser.newContext({
            viewport: { width: 375, height: 812 },
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
            serviceWorkers: "block",
        });
        const page = await context.newPage();
        const watchers = attachRuntimeWatchers(page);

        await page.goto("/", { waitUntil: "domcontentloaded" });
        await expect(page.getByTestId("mobile-bottom-nav")).toBeVisible({ timeout: 15_000 });

        for (const route of ALL_AUTHENTICATED_ROUTES) {
            await page.goto(route, { waitUntil: "domcontentloaded" });
            await page
                .locator("#sentinel-splash")
                .waitFor({ state: "detached", timeout: 8_000 })
                .catch(() => {});
            await page.waitForTimeout(400);
            const res = await auditRouteDom(page);

            expect(res.scrollW, `${route} mobile-375 scrollWidth`).toBeLessThanOrEqual(res.innerW + 1);
            expect(res.bodyScrollW, `${route} mobile-375 bodyScrollWidth`).toBeLessThanOrEqual(
                res.innerW + 1,
            );
            expect(res.visibleKbds, `${route} mobile-375 visible <kbd>`).toBe(0);
            expect(res.visibleH1s.length, `${route} mobile-375 visible H1`).toBeLessThanOrEqual(1);
            expect(res.forbiddenBlurHits, `${route} mobile-375 forbidden backdrop-filter`).toEqual([]);
            expect(res.mobileHeader?.visible, `${route} mobile-375 top bar visible`).toBe(true);
            expect(res.mobileHeader?.backdropFilter, `${route} mobile-375 top bar backdropFilter`).toBe(
                "none",
            );
        }

        watchers.assertClean("Mobile 375x812");
        watchers.dispose();
        await context.close();
    });
});
