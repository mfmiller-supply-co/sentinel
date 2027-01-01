import { expect, test, type Page } from "@playwright/test";

async function authenticateIfNeeded(page: Page) {
    const passwordInput = page.locator("#password");
    await page.waitForTimeout(600);
    if (await passwordInput.isVisible().catch(() => false)) {
        await passwordInput.fill(process.env.SENTINEL_E2E_PASSWORD ?? "sentinel-dev");
        await page.getByRole("button", { name: /Sign In|Create Local Admin/i }).click();
    }
}

async function checkViewportLayout(page: Page) {
    return page.evaluate(() => {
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
        return {
            innerWidth: window.innerWidth,
            scrollWidth: document.documentElement.scrollWidth,
            bodyScrollWidth: document.body ? document.body.scrollWidth : 0,
            visibleKbds: Array.from(document.querySelectorAll("kbd")).filter(isVisible).length,
        };
    });
}

async function installAssistantFixtures(page: Page) {
    await page.route("**/api/v1/ai/chat/sessions", async (route) => {
        if (route.request().method() === "GET") {
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify([
                    {
                        id: "e2e-session-1",
                        actor_id: "actor-1",
                        title: "HVAC & Memory Check",
                        created_at: "2027-01-01T10:00:00Z",
                        updated_at: "2027-01-01T12:00:00Z",
                    },
                ]),
            });
            return;
        }
        await route.continue();
    });

    await page.route("**/api/v1/ai/chat/sessions/e2e-session-1/messages", async (route) => {
        if (route.request().method() === "GET") {
            await route.fulfill({
                status: 200,
                contentType: "application/json",
                body: JSON.stringify([
                    {
                        id: "e2e-msg-user",
                        session_id: "e2e-session-1",
                        role: "user",
                        content: "What air filter does my furnace take?",
                        tool_calls: [],
                        created_at: "2027-01-01T12:00:00Z",
                    },
                    {
                        id: "e2e-msg-assistant",
                        session_id: "e2e-session-1",
                        role: "assistant",
                        content: "Your main furnace uses **20x25x4 MERV 11** filters.",
                        tool_calls: [
                            {
                                tool: "memory_bank",
                                status: "ok",
                                summary: "Librarian assembled 2 memories · 1 pointers",
                                result: {
                                    memories_count: 2,
                                    pointers_count: 1,
                                    source: "embedded",
                                    citations: [
                                        {
                                            id: "fact:furnace-air-filter",
                                            title: "Main Furnace Air Filter Spec",
                                            kind: "fact",
                                            rel_path: "facts/furnace-air-filter.md",
                                            pointer_uri: null,
                                            score: 0.92,
                                            trust_tier: "verified",
                                        },
                                        {
                                            id: "pointer:hvac-panel",
                                            title: "Main HVAC Asset Pointer",
                                            kind: "pointer",
                                            rel_path: "pointers/hvac-panel.md",
                                            pointer_uri: "pointer://house/asset/hvac-1",
                                            score: 0.87,
                                            trust_tier: "authoritative",
                                        },
                                    ],
                                },
                            },
                            {
                                tool: "thinking_summary",
                                status: "ok",
                                duration_ms: 2100,
                                result: {
                                    thinking_ms: 2100,
                                    thoughts: ["Checking furnace specification notes."],
                                },
                            },
                        ],
                        created_at: "2027-01-01T12:00:02Z",
                        pinned: false,
                    },
                ]),
            });
            return;
        }
        await route.continue();
    });

    await page.route("**/api/v1/ai/memory-bank/health", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                ok: true,
                version: "0.1.0",
                mode: "embedded",
                vault_dir: "/tmp/memory-bank",
                fallback_active: false,
                sidecar_url_configured: false,
                auth_required: false,
                active_count: 1,
                pinned_count: 1,
                archived_count: 1,
                superseded_count: 0,
                edge_count: 1,
                last_sleep_cycle_at: "2027-01-01T03:15:00Z",
            }),
        });
    });

    await page.route("**/api/v1/ai/memory-bank/memories*", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                memories: [
                    {
                        id: "fact:furnace-air-filter",
                        title: "Main Furnace Air Filter Spec",
                        kind: "fact",
                        status: "active",
                        trust_tier: "verified",
                        salience: 0.88,
                        confidence: 0.92,
                        access_count: 5,
                        pinned: false,
                        authoritative: false,
                        scope: "household",
                        tags: ["hvac"],
                        entities: ["furnace"],
                        routes: ["/house/assets/hvac-1"],
                        pointer_uri: null,
                        superseded_by: null,
                        archive_reason: null,
                        archived_at: null,
                        last_accessed_at: "2027-01-01T12:00:00Z",
                        updated_at: "2027-01-01T12:00:00Z",
                        rel_path: "facts/furnace-air-filter.md",
                        body_preview: "Uses 20x25x4 MERV 11 filters.",
                    },
                ],
                total: 1,
            }),
        });
    });

    await page.route("**/api/v1/ai/memory-bank/archive", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                items: [
                    {
                        id: "episode:old-filter",
                        title: "Old Filter Alert",
                        kind: "episode",
                        status: "archived",
                        trust_tier: "observed",
                        salience: 0.14,
                        confidence: 0.7,
                        access_count: 0,
                        pinned: false,
                        authoritative: false,
                        scope: "household",
                        tags: [],
                        entities: [],
                        routes: [],
                        pointer_uri: null,
                        superseded_by: null,
                        archive_reason: "low_salience_decay",
                        archived_at: "2027-01-01T03:15:00Z",
                        last_accessed_at: null,
                        updated_at: "2027-01-01T03:15:00Z",
                        rel_path: "archive/2027-01/old-filter.md",
                        body_preview: "Archived seasonal alert.",
                    },
                ],
                total: 1,
            }),
        });
    });

    await page.route("**/api/v1/ai/memory-bank/sleep-cycles*", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                runs: [
                    {
                        id: "run-1",
                        run_date: "2027-01-01",
                        trigger_source: "scheduler",
                        reviewed_count: 10,
                        strengthened_count: 2,
                        decayed_count: 3,
                        archived_count: 1,
                        edges_reinforced: 1,
                        digest_rel_path: "maintenance/2027-01-01-sleep-cycle.md",
                        summary_markdown: "### Nightly Digest\n\nConsolidated 10 notes.",
                        archived_ids: ["episode:old-filter"],
                        created_at: "2027-01-01T03:15:00Z",
                    },
                ],
            }),
        });
    });

    await page.route("**/api/v1/ai/memory-bank/graph*", async (route) => {
        await route.fulfill({
            status: 200,
            contentType: "application/json",
            body: JSON.stringify({
                center_id: null,
                nodes: [
                    {
                        id: "fact:furnace-air-filter",
                        title: "Main Furnace Air Filter Spec",
                        kind: "fact",
                        status: "active",
                        trust_tier: "verified",
                        salience: 0.88,
                        pinned: false,
                        authoritative: false,
                        scope: "household",
                        rel_path: "facts/furnace-air-filter.md",
                        pointer_uri: null,
                    },
                ],
                edges: [],
            }),
        });
    });
}

test.describe("Assistant Declutter, Spatial Context, Brain Memory Bank & Thought Citations", () => {
    test("Mobile 375x812: zero overflow, 4 composer controls, 3+overflow bar, spatial chip, Brain Memory Bank, Thought citations", async ({
        browser,
    }) => {
        const context = await browser.newContext({
            viewport: { width: 375, height: 812 },
            isMobile: true,
            hasTouch: true,
            deviceScaleFactor: 2,
            serviceWorkers: "block",
        });
        const page = await context.newPage();
        await installAssistantFixtures(page);

        await page.goto("/security", { waitUntil: "domcontentloaded" });
        await authenticateIfNeeded(page);
        await expect(page.getByTestId("mobile-bottom-nav")).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(300);

        const mobileAssistantLink = page.getByTestId("mobile-bottom-nav").locator('a[href="/assistant"]');
        if (await mobileAssistantLink.isVisible().catch(() => false)) {
            await mobileAssistantLink.click();
        } else {
            await page.getByTestId("mobile-more-nav-btn").click();
            await page.getByRole("dialog", { name: "Sentinel" }).locator('a[href="/assistant"]').click();
        }
        await expect(page).toHaveURL(/\/assistant$/);
        await page.waitForTimeout(500);

        // 1. Zero horizontal overflow + zero visible <kbd> on 375px
        const layout = await checkViewportLayout(page);
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth + 1);
        expect(layout.bodyScrollWidth).toBeLessThanOrEqual(layout.innerWidth + 1);
        expect(layout.visibleKbds).toBe(0);

        // 2. Spatial context chip from /security
        const activeStrip = page.getByTestId("composer-active-toggles");
        await expect(activeStrip).toBeVisible();
        await expect(activeStrip).toContainText("Cameras & Security");

        // 3. Strictly 4 bottom composer controls
        const bottomToolbar = page.getByTestId("composer-bottom-toolbar");
        await expect(bottomToolbar.locator("button")).toHaveCount(4);
        await expect(page.getByTestId("composer-tools-trigger")).toBeVisible();
        await expect(page.getByTestId("composer-usage-slot")).toBeVisible();
        await expect(page.getByTestId("composer-mic-btn")).toBeVisible();
        await expect(page.getByTestId("composer-send-btn")).toBeVisible();

        // 4. Mobile [+] opens glass bottom sheet
        await page.getByTestId("composer-tools-trigger").click();
        await expect(page.getByTestId("composer-tools-sheet")).toBeVisible();
        await page.keyboard.press("Escape");

        // 5. Message action bar (Copy, Retry, Read, More) + overflow menu
        await expect(page.getByTestId("msg-action-copy")).toBeVisible();
        await expect(page.getByTestId("msg-action-read")).toBeVisible();
        await page.getByTestId("msg-action-more").click();
        const menu = page.getByRole("menu", { name: "More message actions" });
        await expect(menu.getByRole("menuitem", { name: "Pin" })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: "Fork" })).toBeVisible();
        await expect(menu.getByRole("menuitem", { name: "Save to Runbook" })).toBeVisible();
        await page.keyboard.press("Escape");

        // 6. Thought disclosure Librarian citations
        await page.getByRole("button", { name: /Thought for 2s/i }).click();
        await expect(page.getByTestId("thought-librarian-summary")).toContainText(
            "Librarian assembled 2 memories · 1 pointers",
        );

        // 7. Brain drawer Memory Bank tabs at 375px with zero overflow
        await page.getByRole("button", { name: "Neural Core, Vector DB and Memory" }).click();
        await expect(page.getByTestId("brain-tab-bank-active")).toBeVisible();
        await expect(page.getByTestId("memory-bank-active-panel")).toContainText(
            "Main Furnace Air Filter Spec",
        );

        const drawerLayout = await checkViewportLayout(page);
        expect(drawerLayout.scrollWidth).toBeLessThanOrEqual(drawerLayout.innerWidth + 1);

        await page.getByTestId("brain-tab-bank-archive").click();
        await expect(page.getByTestId("memory-bank-archive-panel")).toContainText("low_salience_decay");

        await page.getByTestId("brain-tab-bank-sleep").click();
        await expect(page.getByTestId("memory-bank-sleep-panel")).toContainText("Run Sleep Cycle Now");

        await page.getByTestId("brain-tab-bank-graph").click();
        await expect(page.getByTestId("memory-graph-canvas")).toBeVisible();

        const graphLayout = await checkViewportLayout(page);
        expect(graphLayout.scrollWidth).toBeLessThanOrEqual(graphLayout.innerWidth + 1);

        await context.close();
    });

    test("Desktop 1440x900: popover Tools drawer, spatial chip, Brain Memory Bank & Graph, zero overflow", async ({
        page,
    }) => {
        await page.setViewportSize({ width: 1440, height: 900 });
        await installAssistantFixtures(page);

        await page.goto("/network", { waitUntil: "domcontentloaded" });
        await authenticateIfNeeded(page);
        await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({ timeout: 15_000 });
        await page.waitForTimeout(300);

        await page.locator('a[href="/assistant"]').first().click();
        await expect(page).toHaveURL(/\/assistant$/);
        await page.waitForTimeout(500);

        const layout = await checkViewportLayout(page);
        expect(layout.scrollWidth).toBeLessThanOrEqual(layout.innerWidth + 1);

        await expect(page.getByTestId("composer-active-toggles")).toBeVisible();
        await page.getByTestId("composer-tools-trigger").click();
        await expect(page.getByTestId("composer-tools-popover")).toBeVisible();
        await page.keyboard.press("Escape");

        await page.getByRole("button", { name: "Neural Core, Vector DB and Memory" }).click();
        await expect(page.getByTestId("brain-tab-bank-active")).toBeVisible();
        await page.getByTestId("brain-tab-bank-graph").click();
        await expect(page.getByTestId("memory-graph-canvas")).toBeVisible();
    });
});
