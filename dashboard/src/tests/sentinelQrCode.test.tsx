import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { SentinelQrCode } from "../components/SentinelQrCode";

describe("SentinelQrCode", () => {
    it("renders themed vector QR geometry with 3 finder eyes, center Sentinel shield, and branded footer", () => {
        const { container } = render(
            <SentinelQrCode
                value="WIFI:T:WPA;S:ExampleNet;P:secretpass;;"
                eyebrow="SENTINEL · WI-FI"
                label="ExampleNet"
                ariaLabel="Wi-Fi QR code for ExampleNet"
            />,
        );

        expect(screen.getByRole("img", { name: "Wi-Fi QR code for ExampleNet" })).toBeTruthy();
        expect(container.querySelectorAll("[data-qr-finder]")).toHaveLength(3);
        expect(container.querySelector('[data-qr-emblem="sentinel"]')).not.toBeNull();
        expect(screen.getByText("SENTINEL · WI-FI")).toBeTruthy();
        expect(screen.getByText("ExampleNet")).toBeTruthy();

        // Uses semantic CSS tokens, zero hardcoded hex fills in JSX
        expect(container.innerHTML).toContain("var(--qr-plate)");
        expect(container.innerHTML).toContain("var(--qr-ink)");
        expect(container.innerHTML).toContain("var(--qr-finder)");
    });

    it("supports compact mode without outer footer chrome", () => {
        const { container } = render(
            <SentinelQrCode
                value="https://example.org/guest"
                eyebrow="SENTINEL · GUEST"
                label="Guest"
                compact
            />,
        );

        expect(container.querySelector('[data-qr-emblem="sentinel"]')).not.toBeNull();
        expect(screen.queryByText("SENTINEL · GUEST")).toBeNull();
    });
});
