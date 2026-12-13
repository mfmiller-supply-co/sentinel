import { execSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

function resolveBuildSha(): string {
    const envSha = (process.env.VITE_SENTINEL_BUILD_SHA || process.env.SENTINEL_BUILD_SHA || "").trim();
    if (envSha) return envSha;
    try {
        return execSync("git rev-parse HEAD", { stdio: ["ignore", "pipe", "ignore"] })
            .toString("utf8")
            .trim();
    } catch {
        return "dev";
    }
}

const BUILD_SHA = resolveBuildSha();
const SHORT_SHA = BUILD_SHA === "dev" ? "dev" : BUILD_SHA.slice(0, 7);
const BUILD_ID = `${SHORT_SHA}-${Date.now().toString(36)}`;

/**
 * Stamps a unique build ID into `dist/sw.js` on every production build so browsers
 * and iOS standalone PWAs always see a byte-changed Service Worker and pull fresh
 * shell + chunk assets immediately without needing a manual hard refresh.
 */
function stampServiceWorkerBuildPlugin() {
    return {
        name: "sentinel-stamp-sw-build",
        closeBundle() {
            const swPath = path.resolve(__dirname, "dist/sw.js");
            if (!fs.existsSync(swPath)) return;
            const raw = fs.readFileSync(swPath, "utf8");
            const stamped = raw
                .replace(/const SW_BUILD_ID = "[^"]*";/, `const SW_BUILD_ID = "${BUILD_ID}";`)
                .replace(/const CACHE_NAME = "sentinel-shell-[^"]*";/, `const CACHE_NAME = "sentinel-shell-${BUILD_ID}";`)
                .replace(
                    /const RUNTIME_ASSET_CACHE = "sentinel-assets-[^"]*";/,
                    `const RUNTIME_ASSET_CACHE = "sentinel-assets-${BUILD_ID}";`,
                );
            fs.writeFileSync(swPath, stamped, "utf8");
        },
    };
}

export default defineConfig({
    define: {
        SENTINEL_BUILD_SHA: JSON.stringify(BUILD_SHA),
        SENTINEL_BUILD_ID: JSON.stringify(BUILD_ID),
    },
    plugins: [
        react({
            babel: {
                plugins: ["babel-plugin-react-compiler"],
            },
        }),
        tailwindcss(),
        stampServiceWorkerBuildPlugin(),
    ],
    server: {
        port: 5173,
        proxy: {
            "/api": {
                target: "http://127.0.0.1:8443",
                changeOrigin: true,
            },
            "/mcp": {
                target: "http://127.0.0.1:8443",
                changeOrigin: true,
            },
        },
    },
    build: {
        outDir: "dist",
        emptyOutDir: true,
        rollupOptions: {
            output: {
                manualChunks(id) {
                    if (!id.includes("node_modules")) return;
                    if (id.includes("/d3-")) {
                        return "vendor-d3";
                    }
                    if (id.includes("@xyflow")) {
                        return "vendor-flow";
                    }
                    if (
                        id.includes("/recharts") ||
                        id.includes("/victory-vendor") ||
                        id.includes("/react-redux") ||
                        id.includes("/@reduxjs/") ||
                        id.includes("/immer/")
                    ) {
                        return "vendor-charts";
                    }
                    if (id.includes("@dnd-kit")) {
                        return "vendor-dnd";
                    }
                    if (
                        id.includes("@tanstack/react-table") ||
                        id.includes("@tanstack/table-core") ||
                        id.includes("@tanstack/react-virtual") ||
                        id.includes("@tanstack/virtual-core") ||
                        id.includes("@tanstack/react-form") ||
                        id.includes("@tanstack/form-core")
                    ) {
                        return "vendor-tanstack-data";
                    }
                    if (id.includes("@tanstack")) {
                        return "vendor-tanstack";
                    }
                    if (id.includes("qrcode")) {
                        return "vendor-qrcode";
                    }
                    if (id.includes("jsqr")) {
                        return "vendor-jsqr";
                    }
                    if (id.includes("/zod/")) {
                        return "vendor-zod";
                    }
                    if (id.includes("maplibre-gl")) {
                        return "vendor-map";
                    }
                    if (id.includes("/three/")) {
                        return "vendor-three";
                    }
                    if (
                        id.includes("/react-dom/") ||
                        id.includes("/react/") ||
                        id.includes("/scheduler/") ||
                        id.includes("/zustand/") ||
                        id.includes("/use-sync-external-store/") ||
                        id.includes("@base-ui")
                    ) {
                        return "vendor-core";
                    }
                    return undefined;
                },
            },
        },
    },
    test: {
        environment: "jsdom",
        globals: true,
        setupFiles: "./src/tests/setup.ts",
        include: ["src/tests/**/*.test.{ts,tsx}"],
    },
});
