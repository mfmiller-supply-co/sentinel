import { act, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SmoothCameraSnapshot } from "../components/SmoothCameraSnapshot";
import { VirtualList } from "../components/VirtualList";

describe("Viewport gating and list virtualization", () => {
    const originalIo = globalThis.IntersectionObserver;

    afterEach(() => {
        globalThis.IntersectionObserver = originalIo;
        vi.restoreAllMocks();
    });

    it("does not load SmoothCameraSnapshot img until entering viewport", () => {
        let notify: ((entries: Array<{ isIntersecting: boolean }>) => void) | null = null;
        class MockIntersectionObserver {
            constructor(cb: (entries: Array<{ isIntersecting: boolean }>) => void) {
                notify = cb;
            }
            observe() {}
            disconnect() {}
            unobserve() {}
        }
        globalThis.IntersectionObserver = MockIntersectionObserver as unknown as typeof IntersectionObserver;

        const { container } = render(<SmoothCameraSnapshot cameraId="cam-1" alt="Driveway camera" />);

        // Before intersection fires, zero <img> should be mounted so off-screen cameras make 0 HTTP requests
        expect(container.querySelector("img")).toBeNull();

        act(() => {
            notify?.([{ isIntersecting: false }]);
        });
        expect(container.querySelector("img")).toBeNull();

        act(() => {
            notify?.([{ isIntersecting: true }]);
        });
        const img = container.querySelector("img");
        expect(img).not.toBeNull();
        expect(img?.getAttribute("src")).toContain("/api/v1/resources/cam-1/snapshot");
        expect(img?.getAttribute("loading")).toBe("lazy");
    });

    it("renders small lists directly in VirtualList", () => {
        const rows = Array.from({ length: 5 }, (_, i) => ({ id: `row-${i}`, label: `Item ${i}` }));
        render(
            <VirtualList
                items={rows}
                estimateSize={48}
                getItemKey={(r) => r.id}
                renderItem={(r) => <span>{r.label}</span>}
            />,
        );
        expect(screen.getByText("Item 0")).toBeTruthy();
        expect(screen.getByText("Item 4")).toBeTruthy();
    });
});
