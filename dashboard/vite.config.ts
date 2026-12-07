import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

export default defineConfig({
    plugins: [
        react({
            babel: {
                plugins: ["babel-plugin-react-compiler"],
            },
        }),
        tailwindcss(),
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
                    if (id.includes("@base-ui")) {
                        return "vendor-dialog";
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
                        id.includes("/use-sync-external-store/")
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
