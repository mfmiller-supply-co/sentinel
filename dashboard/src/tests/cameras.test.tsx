import { describe, expect, it, vi } from "vitest";
import { act, fireEvent, render, screen } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { api, type CameraTimelineEvent, type Resource } from "../api/client";
import { CameraHardwareDrawer } from "../components/CameraQuickControls";
import { CameraTimelineScrubber } from "../components/security/CameraTimelineScrubber";
import { RecentDetectionsStrip } from "../components/security/RecentDetectionsStrip";
import { WINDOW_OPTIONS } from "../components/security/securityHelpers";

vi.mock("@tanstack/react-router", () => ({
    Link: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => (
        <a {...props}>{children}</a>
    ),
}));

function makeCamera(id: string, name: string): Resource {
    return {
        id,
        integration_instance_id: "inst-protect",
        external_id: `cam:${id}`,
        name,
        kind: "camera",
        manufacturer: "Ubiquiti",
        model: "G5 Bullet",
        firmware_version: "4.72",
        health: "healthy",
        trust_state: "authorized",
        apple_home_mode: "native_direct",
        capabilities: [],
        state: { ir_led_mode: "auto", hdr: "auto", status_led: true, privacy_mode: false },
        metadata: { supports_timeline: true },
        last_seen_at: "2026-12-13T00:00:00Z",
        created_at: "2026-12-13T00:00:00Z",
        updated_at: "2026-12-13T00:00:00Z",
    };
}

describe("Camera experience upgrades (detections strip, controls sheet, timeline zoom)", () => {
    it("exposes a precision 15m timeline zoom window alongside 1h/6h/24h/3d", () => {
        expect(WINDOW_OPTIONS.map((w) => w.label)).toEqual(["15m", "1h", "6h", "24h", "3d"]);
        expect(WINDOW_OPTIONS[0]?.hours).toBe(0.25);
    });

    it("renders RecentDetectionsStrip with smart filters and 1-tap clip selection", async () => {
        const now = Date.now();
        const cam = makeCamera("cam-driveway", "Driveway AI Pro");
        const events: CameraTimelineEvent[] = [
            {
                id: "evt-person-1",
                event_type: "smartDetectZone",
                start_ms: now - 5 * 60_000,
                end_ms: now - 5 * 60_000 + 18_000,
                score: 94,
                smart_detect_types: ["person"],
                has_thumbnail: true,
            },
            {
                id: "evt-pkg-1",
                event_type: "smartDetectZone",
                start_ms: now - 15 * 60_000,
                end_ms: now - 15 * 60_000 + 12_000,
                score: 91,
                smart_detect_types: ["package"],
                has_thumbnail: true,
            },
        ];

        const timelineSpy = vi.spyOn(api, "cameraTimeline").mockResolvedValue(events);
        const onSelectClip = vi.fn();
        const onOpenAllClips = vi.fn();
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

        try {
            render(
                <QueryClientProvider client={qc}>
                    <RecentDetectionsStrip
                        cameras={[cam]}
                        onSelectClip={onSelectClip}
                        onOpenAllClips={onOpenAllClips}
                    />
                </QueryClientProvider>,
            );

            // Both detections appear under default Smart filter
            const personThumb = await screen.findByAltText("Person on Driveway AI Pro");
            expect(personThumb).toBeTruthy();
            expect(screen.getByAltText("Package on Driveway AI Pro")).toBeTruthy();

            // Filtering to Package hides Person and keeps Package
            fireEvent.click(screen.getByRole("button", { name: "Package" }));
            expect(screen.queryByAltText("Person on Driveway AI Pro")).toBeNull();
            const pkgBtn = screen.getByAltText("Package on Driveway AI Pro").closest("button");
            expect(pkgBtn).not.toBeNull();
            if (pkgBtn) fireEvent.click(pkgBtn);
            expect(onSelectClip).toHaveBeenCalledWith(cam, events[1]?.start_ms, "evt-pkg-1");

            // All Clips shortcut works
            fireEvent.click(screen.getByRole("button", { name: /All Clips/i }));
            expect(onOpenAllClips).toHaveBeenCalledTimes(1);
        } finally {
            timelineSpy.mockRestore();
        }
    });

    it("renders CameraHardwareDrawer as a bottom sheet with 15m/30m/1h/4h alert snooze", async () => {
        const cam = makeCamera("cam-yard", "Backyard G5");
        const getPrefSpy = vi.spyOn(api, "getPreference").mockResolvedValue({});
        const putPrefSpy = vi.spyOn(api, "putPreference").mockResolvedValue({
            key: "camera_alert_snooze",
            value: {},
        });
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

        try {
            render(
                <QueryClientProvider client={qc}>
                    <CameraHardwareDrawer camera={cam} mode="sheet" onClose={vi.fn()} />
                </QueryClientProvider>,
            );

            expect(screen.getByRole("dialog", { name: "Camera controls for Backyard G5" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "15m" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "1h" })).toBeTruthy();

            await act(async () => {
                fireEvent.click(screen.getByRole("button", { name: "30m" }));
                await Promise.resolve();
            });
            expect(putPrefSpy).toHaveBeenCalledWith(
                "camera_alert_snooze",
                expect.objectContaining({ "cam-yard": expect.any(Number) }),
            );
        } finally {
            getPrefSpy.mockRestore();
            putPrefSpy.mockRestore();
        }
    });

    it("renders the edge-to-edge vertical scrubber timeline, range dropdown, and horizontal rail mode", () => {
        const now = Date.now();
        const events: CameraTimelineEvent[] = [
            {
                id: "evt-vert-1",
                event_type: "smartDetectZone",
                start_ms: now - 10 * 60_000,
                end_ms: now - 10 * 60_000 + 20_000,
                score: 96,
                smart_detect_types: ["person"],
                has_thumbnail: true,
            },
        ];
        const onPlayEvent = vi.fn();
        const onSelectWindowHours = vi.fn();
        const onChangeTimelineFilter = vi.fn();
        const onJumpLive = vi.fn();

        const { container, rerender } = render(
            <CameraTimelineScrubber
                cameraId="cam-driveway"
                windowHours={6}
                windowStart={now - 6 * 3_600_000}
                windowEnd={now}
                scrubTs={now - 10 * 60_000}
                isScrubbing={false}
                timelineFilter="all"
                orientation="vertical"
                filteredTimelineEvents={events}
                timelineLoading={false}
                timelineError={null}
                effectiveClipEventId="evt-vert-1"
                onSelectWindowHours={onSelectWindowHours}
                onChangeTimelineFilter={onChangeTimelineFilter}
                onJumpDetection={vi.fn()}
                onJumpLive={onJumpLive}
                onScrubStart={vi.fn()}
                onScrubMove={vi.fn()}
                onScrubEnd={vi.fn()}
                onPlayEvent={onPlayEvent}
            />,
        );

        expect(container.querySelector('[data-timeline-orientation="vertical"]')).not.toBeNull();
        expect(screen.getByRole("slider", { name: "Scroll vertical camera timeline" })).toBeTruthy();

        // Floating range popover switches cleanly to 15m precision window
        fireEvent.click(screen.getByRole("button", { name: "Change timeline range" }));
        fireEvent.click(screen.getByRole("button", { name: "15m" }));
        expect(onSelectWindowHours).toHaveBeenCalledWith(0.25);

        // Floating filter popover switches cleanly to Person
        fireEvent.click(screen.getByRole("button", { name: "Filter timeline detections" }));
        fireEvent.click(screen.getByRole("button", { name: "Person" }));
        expect(onChangeTimelineFilter).toHaveBeenCalledWith("person");

        // Floating Jump-to-Live button works when scrolled away from NOW
        fireEvent.click(screen.getByRole("button", { name: "Jump to Live view" }));
        expect(onJumpLive).toHaveBeenCalledTimes(1);

        // Tapping the inline detection card plays the clip
        const personBtn = screen.getByAltText(/Person at /i).closest("button");
        expect(personBtn).not.toBeNull();
        if (personBtn) fireEvent.click(personBtn);
        expect(onPlayEvent).toHaveBeenCalledWith(
            events[0]?.start_ms,
            expect.stringContaining("Person"),
            "evt-vert-1",
            events[0]?.end_ms,
        );

        // Horizontal rail fallback still renders when selected from the tools sheet
        rerender(
            <CameraTimelineScrubber
                cameraId="cam-driveway"
                windowHours={6}
                windowStart={now - 6 * 3_600_000}
                windowEnd={now}
                scrubTs={now - 10 * 60_000}
                isScrubbing={false}
                timelineFilter="all"
                orientation="horizontal"
                filteredTimelineEvents={events}
                timelineLoading={false}
                timelineError={null}
                effectiveClipEventId="evt-vert-1"
                onSelectWindowHours={onSelectWindowHours}
                onChangeTimelineFilter={vi.fn()}
                onJumpDetection={vi.fn()}
                onScrubStart={vi.fn()}
                onScrubMove={vi.fn()}
                onScrubEnd={vi.fn()}
                onPlayEvent={onPlayEvent}
            />,
        );
        expect(container.querySelector('[data-timeline-orientation="horizontal"]')).not.toBeNull();
    });
});
