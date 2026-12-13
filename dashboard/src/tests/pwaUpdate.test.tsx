import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { PwaUpdateOverlay } from "../components/PwaShellStatus";
import { CLIENT_SHORT_SHA, dismissUpdateBanner, notifyServerBuildSha, usePwa } from "../pwa/usePwa";

function PwaProbe() {
    const pwa = usePwa();
    return (
        <div
            data-testid="pwa-state"
            data-ready={String(pwa.updateReady)}
            data-sha={pwa.availableBuildSha ?? ""}
            data-dismissed={String(pwa.updateBannerDismissed)}
        />
    );
}

describe("PWA update detection and floating update pill", () => {
    it("surfaces a floating update-ready pill when the server reports a newer build SHA mid-session", () => {
        vi.useFakeTimers();
        try {
            // Move past the initial 8s launch/resume auto-apply window so mid-session pill displays
            vi.advanceTimersByTime(10_000);

            render(
                <>
                    <PwaProbe />
                    <PwaUpdateOverlay />
                </>,
            );

            // Matching or empty SHAs must not trigger a false update notice
            expect(notifyServerBuildSha(null)).toBe(false);
            expect(notifyServerBuildSha("dev")).toBe(false);
            expect(notifyServerBuildSha(CLIENT_SHORT_SHA)).toBe(false);
            expect(screen.queryByText("Sentinel updated")).toBeNull();

            // Distinct server build SHA triggers visible floating pill with short SHA
            const nextSha = CLIENT_SHORT_SHA === "999aaaa" ? "888bbbb1234567890" : "999aaaa1234567890";
            const expectedShort = nextSha.slice(0, 7);
            act(() => {
                expect(notifyServerBuildSha(nextSha)).toBe(true);
            });

            expect(screen.getByText("Sentinel updated")).toBeTruthy();
            expect(screen.getByText(expectedShort)).toBeTruthy();
            expect(screen.getByRole("button", { name: "Reload" })).toBeTruthy();

            // Dismissing hides the pill without clearing updateReady state
            fireEvent.click(screen.getByRole("button", { name: "Dismiss update notice" }));
            expect(screen.queryByText("Sentinel updated")).toBeNull();
            expect(screen.getByTestId("pwa-state").getAttribute("data-dismissed")).toBe("true");
            expect(screen.getByTestId("pwa-state").getAttribute("data-ready")).toBe("true");

            // A subsequent newer build re-surfaces the pill cleanly
            const newerSha = "777cccc9876543210";
            act(() => {
                expect(notifyServerBuildSha(newerSha)).toBe(true);
            });
            expect(screen.getByText("777cccc")).toBeTruthy();
            act(() => {
                dismissUpdateBanner();
            });
        } finally {
            vi.useRealTimers();
        }
    });
});
