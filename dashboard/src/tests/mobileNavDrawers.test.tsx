import { act, render } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { useSwipeToDismiss, useSwipeUpToOpen } from "../hooks/useSwipeToDismiss";

function TestSheet({
    open,
    onDismiss,
    enableDetents = true,
}: {
    open: boolean;
    onDismiss: () => void;
    enableDetents?: boolean;
}) {
    const swipe = useSwipeToDismiss({
        onDismiss,
        enabled: open,
        enableDetents,
        initialDetent: "medium",
        mediumPeekRatio: 0.16,
        mobileOnly: false,
    });
    return (
        <div>
            <div ref={swipe.overlayRef} data-testid="overlay" />
            <div ref={swipe.sheetRef} data-testid="sheet">
                <div ref={swipe.handleRef} data-testid="handle" />
                <div ref={swipe.bodyRef} data-testid="body" />
                <button type="button" onClick={swipe.dismissAnimated} data-testid="close-btn">
                    Close
                </button>
            </div>
        </div>
    );
}

function TestDock({ onOpen, enabled = true }: { onOpen: () => void; enabled?: boolean }) {
    const { dockRef } = useSwipeUpToOpen({ onOpen, enabled, thresholdPx: 24 });
    return <div ref={dockRef} data-testid="dock" />;
}

describe("M.F. Miller Supply Co. gesture sheet hooks", () => {
    it("dismisses cleanly via dismissAnimated without throwing", () => {
        vi.useFakeTimers();
        const onDismiss = vi.fn();
        const { getByTestId } = render(<TestSheet open={true} onDismiss={onDismiss} />);

        act(() => {
            getByTestId("close-btn").click();
            vi.advanceTimersByTime(300);
        });

        expect(onDismiss).toHaveBeenCalledTimes(1);
        vi.useRealTimers();
    });

    it("triggers onOpen when swiping upward on the mobile bottom dock", () => {
        const onOpen = vi.fn();
        const { getByTestId } = render(<TestDock onOpen={onOpen} />);
        const dock = getByTestId("dock");

        const startEvent = new Event("touchstart", { bubbles: true, cancelable: true });
        Object.defineProperty(startEvent, "touches", {
            value: [{ clientX: 180, clientY: 810 }],
        });
        const moveEvent = new Event("touchmove", { bubbles: true, cancelable: true });
        Object.defineProperty(moveEvent, "touches", {
            value: [{ clientX: 182, clientY: 770 }],
        });

        act(() => {
            dock.dispatchEvent(startEvent);
            dock.dispatchEvent(moveEvent);
        });

        expect(onOpen).toHaveBeenCalledTimes(1);
    });
});
