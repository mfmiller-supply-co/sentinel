import { defineConfig } from "@playwright/test";

export default defineConfig({
    testDir: "./e2e",
    timeout: 45_000,
    use: {
        baseURL: process.env.SENTINEL_E2E_URL ?? "http://127.0.0.1:8443",
        headless: true,
        serviceWorkers: "block",
        launchOptions: {
            args: ["--use-gl=angle", "--use-angle=swiftshader", "--enable-webgl"],
        },
    },
});
