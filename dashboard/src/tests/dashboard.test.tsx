import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Badge, MetricStrip, formatAppleHomeMode, formatBytes } from "../components/ui";
import { NAV_ITEMS } from "../navigation/registry";

describe("Sentinel Design System & Navigation Registry", () => {
    it("formats Apple Home positioning modes accurately", () => {
        expect(formatAppleHomeMode("native_direct")).toEqual({
            label: "Apple Home Native",
            tone: "ok",
        });
        expect(formatAppleHomeMode("bridged_by_sentinel")).toEqual({
            label: "Bridged by Sentinel",
            tone: "accent",
        });
    });

    it("formats byte measurements cleanly", () => {
        expect(formatBytes(0)).toBe("0 B");
        expect(formatBytes(2048)).toBe("2.0 KB");
    });

    it("renders semantic badges and metric strips", () => {
        render(
            <div>
                <Badge tone="ok">Healthy</Badge>
                <MetricStrip items={[{ label: "Resources", value: 6, hint: "tracked" }]} />
            </div>,
        );
        expect(screen.getByText("Healthy")).toBeInTheDocument();
        expect(screen.getByText("Resources")).toBeInTheDocument();
        expect(screen.getByText("6")).toBeInTheDocument();
    });

    it("registers all core Sentinel navigation surfaces and marks lab as dev-only", () => {
        const ids = NAV_ITEMS.map((i) => i.id);
        expect(ids).toContain("overview");
        expect(ids).toContain("resources");
        expect(ids).toContain("security");
        expect(ids).toContain("homekit");
        expect(ids).toContain("runtime");
        expect(ids).toContain("trust");
        expect(ids).toContain("ai-api");
        const lab = NAV_ITEMS.find((i) => i.id === "lab");
        expect(lab?.devOnly).toBe(true);
    });
});
