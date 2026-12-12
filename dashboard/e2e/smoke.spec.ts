import { expect, test } from "@playwright/test";

test("Sentinel control plane overview, devices, and system health smoke flow", async ({ page }) => {
    const pageErrors: string[] = [];
    page.on("pageerror", (err) => pageErrors.push(String(err)));

    await page.setViewportSize({ width: 1440, height: 900 });
    await page.goto("/", { waitUntil: "domcontentloaded" });

    // Support both Demo Mode (auto-authenticated Alder Ridge House) and standard password auth.
    const passwordInput = page.locator("#password");
    await page.waitForTimeout(800);
    if (await passwordInput.isVisible().catch(() => false)) {
        await passwordInput.fill(process.env.SENTINEL_E2E_PASSWORD ?? "sentinel-dev");
        await page.getByRole("button", { name: /Sign In|Create Local Admin/i }).click();
    }

    await expect(page.getByRole("navigation", { name: "Primary" })).toBeVisible({ timeout: 15_000 });
    await expect(page.getByRole("button", { name: "Customize", exact: true })).toBeVisible();

    // Navigate via sidebar House & Network -> All Devices (/resources)
    await page.getByRole("link", { name: "All Devices" }).first().click();
    await expect(page).toHaveURL(/\/resources$/);
    await expect(page.getByRole("heading", { name: "All Devices" })).toBeVisible();

    // Expand System & Admin and open System Health (/runtime)
    const sysAdminBtn = page.getByRole("button", { name: /System & Admin/i }).first();
    if ((await sysAdminBtn.getAttribute("aria-expanded")) !== "true") {
        await sysAdminBtn.click();
    }
    await page.getByRole("link", { name: "System Health" }).first().click();
    await expect(page).toHaveURL(/\/runtime$/);
    await expect(page.getByRole("heading", { name: "System Health" })).toBeVisible();

    expect(pageErrors).toEqual([]);
});
