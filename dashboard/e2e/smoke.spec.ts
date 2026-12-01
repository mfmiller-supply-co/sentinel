import { expect, test } from "@playwright/test";

test("Sentinel control plane login, overview, resources, and runtime inspector", async ({ page }) => {
    await page.goto("/");
    await expect(page.getByText("Sentinel")).toBeVisible();

    const passwordInput = page.locator("#password");
    if (await passwordInput.isVisible()) {
        await passwordInput.fill(process.env.SENTINEL_E2E_PASSWORD ?? "sentinel-dev");
        await page.getByRole("button", { name: /Sign In|Create Local Admin/i }).click();
    }

    await expect(page.getByRole("heading", { name: "Household Overview" })).toBeVisible();
    await page.getByRole("link", { name: "Resources" }).first().click();
    await expect(page.getByRole("heading", { name: "Resources" })).toBeVisible();
    await page.getByRole("link", { name: "Runtime" }).first().click();
    await expect(page.getByRole("heading", { name: "Runtime Inspector" })).toBeVisible();
});
