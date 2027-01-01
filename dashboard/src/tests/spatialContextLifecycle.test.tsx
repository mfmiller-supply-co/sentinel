import { useEffect } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { AssistantMessageActionBar } from "../components/AssistantMessageActions";
import { describePageAiContext } from "../components/DesktopAiFooterBar";
import { RunbookPage } from "../pages/RunbookPage";
import { useAppContextStore } from "../store/appContextStore";

vi.mock("@tanstack/react-router", () => ({
    useNavigate: () => vi.fn(),
    Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
        <a href={to} className={className}>
            {children}
        </a>
    ),
}));

vi.mock("../api/runbookApi", () => ({
    runbookApi: {
        listPages: vi.fn().mockResolvedValue({
            available: true,
            root_dir: "/runbook",
            pages: [
                {
                    slug: "network-vlans",
                    filename: "network-vlans.md",
                    title: "Network & VLANs",
                    category: "Networking",
                    order: 1,
                    summary: "VLAN layout",
                    tags: ["network"],
                    is_home: false,
                },
            ],
            categories: [
                {
                    category: "Networking",
                    pages: [
                        {
                            slug: "network-vlans",
                            filename: "network-vlans.md",
                            title: "Network & VLANs",
                            category: "Networking",
                            order: 1,
                            summary: "VLAN layout",
                            tags: ["network"],
                            is_home: false,
                        },
                    ],
                },
            ],
        }),
        getPage: vi.fn().mockResolvedValue({
            slug: "network-vlans",
            filename: "network-vlans.md",
            title: "Network & VLANs",
            category: "Networking",
            order: 1,
            summary: "VLAN layout",
            tags: ["network"],
            is_home: false,
            markdown: "# Network & VLANs",
            updated_at: "2027-01-01T12:00:00Z",
        }),
    },
}));

vi.mock("../api/aiKnowledgeApi", () => ({
    aiKnowledgeApi: {
        synthesizeSpeechBlob: vi.fn().mockResolvedValue(null),
    },
}));

function AppShellSyncHarness({ pathname, children }: { pathname: string; children: React.ReactNode }) {
    // Mirrors AppShell.tsx:216-218 route synchronization hook
    useEffect(() => {
        useAppContextStore.getState().syncRoute(pathname, describePageAiContext(pathname).label);
    }, [pathname]);

    return <>{children}</>;
}

describe("Spatial context lifecycle & 375px overflow menu edge cases", () => {
    const origInnerWidth = window.innerWidth;

    beforeEach(() => {
        useAppContextStore.setState({
            currentRoute: "",
            spatialRoute: "",
            pageLabel: "",
            entity: null,
            dismissedContextKey: null,
        });
    });

    afterEach(() => {
        Object.defineProperty(window, "innerWidth", {
            configurable: true,
            writable: true,
            value: origInnerWidth,
        });
        vi.restoreAllMocks();
    });

    it("supports /lights -> /assistant -> dismiss -> /security -> /assistant -> /telemetry -> DesktopAiChatDock", () => {
        const store = useAppContextStore.getState();

        // /lights (select room)
        store.syncRoute("/lights", "Lights & Scenes");
        store.setEntity({ kind: "room", id: "room-kitchen", label: "Kitchen", subtitle: "Main Floor" });

        // -> /assistant (chip appears)
        store.syncRoute("/assistant", "Assistant");
        expect(useAppContextStore.getState().getActivePayload()).toEqual({
            route: "/lights",
            page_label: "Lights & Scenes",
            entity: { kind: "room", id: "room-kitchen", label: "Kitchen", subtitle: "Main Floor" },
        });

        // dismiss 📍 chip
        store.dismissChip();
        expect(useAppContextStore.getState().getActivePayload()).toBeNull();

        // -> /security (select camera) -> /assistant (new chip appears!)
        store.syncRoute("/security", "Cameras & Security");
        store.setEntity({ kind: "camera", id: "cam-front", label: "Front Door", subtitle: "Live" });
        store.syncRoute("/assistant", "Assistant");
        expect(useAppContextStore.getState().getActivePayload()).toEqual({
            route: "/security",
            page_label: "Cameras & Security",
            entity: { kind: "camera", id: "cam-front", label: "Front Door", subtitle: "Live" },
        });

        // -> /telemetry (switch tab) -> dismiss -> DesktopAiChatDock still receives context
        store.syncRoute("/telemetry", "Telemetry");
        store.setEntity({ kind: "telemetry_section", id: "power", label: "Power & UPS" });
        store.dismissChip();
        expect(useAppContextStore.getState().getActivePayload()).toBeNull();
        expect(useAppContextStore.getState().getDockPayload("/telemetry", "Telemetry")).toEqual({
            route: "/telemetry",
            page_label: "Telemetry",
            entity: { kind: "telemetry_section", id: "power", label: "Power & UPS" },
        });
    });

    it("right-aligns AssistantMessageActionBar overflow menu when near right edge on 375px viewport", () => {
        Object.defineProperty(window, "innerWidth", {
            configurable: true,
            writable: true,
            value: 375,
        });

        render(
            <AssistantMessageActionBar
                content="Sample assistant output"
                onTogglePin={vi.fn()}
                onFork={vi.fn()}
                onSaveToRunbook={vi.fn()}
            />,
        );

        const moreBtn = screen.getByTestId("msg-action-more");
        const wrapper = moreBtn.parentElement as HTMLElement;
        vi.spyOn(wrapper, "getBoundingClientRect").mockReturnValue({
            left: 310,
            right: 342,
            top: 400,
            bottom: 432,
            width: 32,
            height: 32,
            x: 310,
            y: 400,
            toJSON: () => ({}),
        });

        fireEvent.click(moreBtn);
        const menu = screen.getByRole("menu", { name: "More message actions" });
        expect(menu.className).toContain("right-0");
        expect(menu.className).not.toContain("left-0");
    });

    it("preserves child route entity on mount when parent AppShell syncRoute useEffect runs after child useEffect", () => {
        const qc = new QueryClient({ defaultOptions: { queries: { retry: false } } });

        const { rerender } = render(
            <QueryClientProvider client={qc}>
                <AppShellSyncHarness pathname="/lights">
                    <div>Lights</div>
                </AppShellSyncHarness>
            </QueryClientProvider>,
        );

        rerender(
            <QueryClientProvider client={qc}>
                <AppShellSyncHarness pathname="/runbook/network-vlans">
                    <RunbookPage initialSlug="network-vlans" />
                </AppShellSyncHarness>
            </QueryClientProvider>,
        );

        const state = useAppContextStore.getState();
        expect(state.spatialRoute).toBe("/runbook/network-vlans");
        expect(state.entity).not.toBeNull();
        expect(state.entity?.kind).toBe("runbook_page");
        expect(state.entity?.id).toBe("network-vlans");
    });
});
