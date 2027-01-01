import { createRef } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AssistantComposer, type AssistantComposerProps } from "../components/AssistantComposer";
import { AssistantMessageActionBar } from "../components/AssistantMessageActions";

vi.mock("../api/client", () => ({
    api: {
        listAiModules: vi.fn().mockResolvedValue([
            { slug: "smart_home", name: "Smart Home", description: "", enabled: true },
            { slug: "network", name: "Network", description: "", enabled: true },
        ]),
    },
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
                    summary: "",
                    tags: [],
                    is_home: false,
                },
            ],
            categories: [],
        }),
    },
}));

vi.mock("../api/aiKnowledgeApi", () => ({
    aiKnowledgeApi: {
        synthesizeSpeechBlob: vi.fn().mockResolvedValue(null),
    },
}));

function renderWithQuery(ui: React.ReactElement) {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

function makeComposerProps(overrides: Partial<AssistantComposerProps> = {}): AssistantComposerProps {
    return {
        inputText: "",
        onChangeInput: vi.fn(),
        textareaRef: createRef<HTMLTextAreaElement>(),
        canSend: true,
        isStreaming: false,
        taskMode: false,
        onToggleTaskMode: vi.fn(),
        pinnedModules: [],
        onTogglePinModule: vi.fn(),
        attachedContext: [],
        onAddContext: vi.fn(),
        onRemoveContext: vi.fn(),
        speechSupported: true,
        isListening: false,
        isTranscribing: false,
        recordingSecs: 0,
        onVoicePointerDown: vi.fn(),
        onVoicePointerUp: vi.fn(),
        onToggleVoice: vi.fn(),
        onStopVoice: vi.fn(),
        onStopStream: vi.fn(),
        onSubmit: vi.fn(),
        onUploadFiles: vi.fn(),
        usageSlot: (
            <button type="button" aria-label="Context usage">
                5%
            </button>
        ),
        ...overrides,
    };
}

describe("R1 Chat UI Declutter", () => {
    const origMatchMedia = window.matchMedia;

    afterEach(() => {
        window.matchMedia = origMatchMedia;
        vi.restoreAllMocks();
    });

    it("renders strictly 4 bottom controls even when speechSupported is false and hides active strip when idle", () => {
        renderWithQuery(<AssistantComposer {...makeComposerProps({ speechSupported: false })} />);

        const toolbar = screen.getByTestId("composer-bottom-toolbar");
        const buttons = within(toolbar).getAllByRole("button");
        expect(buttons).toHaveLength(4);

        expect(screen.getByTestId("composer-tools-trigger")).toBeInTheDocument();
        expect(screen.getByTestId("composer-usage-slot")).toBeInTheDocument();
        expect(screen.getByTestId("composer-mic-btn")).toBeInTheDocument();
        expect(screen.getByTestId("composer-send-btn")).toBeInTheDocument();

        expect(screen.queryByTestId("composer-active-toggles")).not.toBeInTheDocument();
    });

    it("renders active toggles and spatial context chip as removable pills above the input", () => {
        const onDismissSpatialContext = vi.fn();
        const onToggleTaskMode = vi.fn();
        const onSetFocusMode = vi.fn();
        const onToggleHandsFreeVoice = vi.fn();
        const onRemoveContext = vi.fn();
        const onTogglePinModule = vi.fn();

        renderWithQuery(
            <AssistantComposer
                {...makeComposerProps({
                    taskMode: true,
                    focusMode: "sre",
                    handsFreeVoice: true,
                    spatialContextChip: {
                        label: "House Operations · Main Furnace",
                        route: "/house/assets/hvac-1",
                    },
                    attachedContext: [
                        { id: "telemetry:live", kind: "telemetry", label: "Live Prometheus Telemetry" },
                    ],
                    pinnedModules: ["network"],
                    onDismissSpatialContext,
                    onToggleTaskMode,
                    onSetFocusMode,
                    onToggleHandsFreeVoice,
                    onRemoveContext,
                    onTogglePinModule,
                })}
            />,
        );

        const strip = screen.getByTestId("composer-active-toggles");
        expect(strip).toHaveTextContent("House Operations · Main Furnace");
        expect(strip).toHaveTextContent("Task Mode");
        expect(strip).toHaveTextContent("@sre");
        expect(strip).toHaveTextContent("Hands-Free");
        expect(strip).toHaveTextContent("Live Prometheus Telemetry");
        expect(strip).toHaveTextContent("@network");

        fireEvent.click(screen.getByRole("button", { name: "Dismiss spatial context" }));
        expect(onDismissSpatialContext).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole("button", { name: "Disable Task Mode" }));
        expect(onToggleTaskMode).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole("button", { name: "Clear focus mode" }));
        expect(onSetFocusMode).toHaveBeenCalledWith(null);

        fireEvent.click(screen.getByRole("button", { name: "Stop hands-free voice" }));
        expect(onToggleHandsFreeVoice).toHaveBeenCalledTimes(1);

        fireEvent.click(screen.getByRole("button", { name: "Remove Live Prometheus Telemetry" }));
        expect(onRemoveContext).toHaveBeenCalledWith("telemetry:live");

        fireEvent.click(screen.getByRole("button", { name: "Unpin network" }));
        expect(onTogglePinModule).toHaveBeenCalledWith("network");
    });

    it("opens desktop Tools & Context popover from [+] with all 4 sections and closes on Escape", async () => {
        const onRunDailyBriefing = vi.fn();
        const onSetFocusMode = vi.fn();
        const onToggleTaskMode = vi.fn();
        const onToggleHandsFreeVoice = vi.fn();

        renderWithQuery(
            <AssistantComposer
                {...makeComposerProps({
                    onRunDailyBriefing,
                    dailyBriefingLabel: "07:00",
                    onSetFocusMode,
                    onToggleTaskMode,
                    onToggleHandsFreeVoice,
                })}
            />,
        );

        fireEvent.click(screen.getByTestId("composer-tools-trigger"));

        const popover = await screen.findByTestId("composer-tools-popover");
        expect(within(popover).getByText("Upload File")).toBeInTheDocument();
        expect(within(popover).getByText("Attach Context")).toBeInTheDocument();
        expect(within(popover).getByText("Slash Commands")).toBeInTheDocument();
        expect(within(popover).getByText("Mode & Voice Controls")).toBeInTheDocument();
        expect(within(popover).getByText("/audit-runbook")).toBeInTheDocument();
        expect(within(popover).getByText("/remember")).toBeInTheDocument();
        expect(within(popover).getByRole("button", { name: "@sre" })).toBeInTheDocument();
        expect(within(popover).getByText("07:00")).toBeInTheDocument();

        fireEvent.click(within(popover).getByRole("button", { name: "@sre" }));
        expect(onSetFocusMode).toHaveBeenCalledWith("sre");

        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByTestId("composer-tools-popover")).not.toBeInTheDocument();
    });

    it("opens portaled glass bottom sheet on <640px mobile viewports", () => {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: query.includes("639px"),
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));

        renderWithQuery(<AssistantComposer {...makeComposerProps({ onRunDailyBriefing: vi.fn() })} />);

        fireEvent.click(screen.getByTestId("composer-tools-trigger"));
        const sheet = screen.getByTestId("composer-tools-sheet");
        expect(sheet).toBeInTheDocument();
        expect(document.body.contains(sheet)).toBe(true);
        expect(screen.queryByTestId("composer-tools-popover")).not.toBeInTheDocument();
    });

    it("trims AssistantMessageActionBar to Copy, Retry, Read plus accessible overflow menu", () => {
        const onTogglePin = vi.fn();
        const onFork = vi.fn();
        const onRegenerate = vi.fn();
        const onSaveToRunbook = vi.fn();

        render(
            <AssistantMessageActionBar
                content="Test reply"
                pinned={false}
                onTogglePin={onTogglePin}
                onFork={onFork}
                onRegenerate={onRegenerate}
                onSaveToRunbook={onSaveToRunbook}
            />,
        );

        expect(screen.getByTestId("msg-action-copy")).toBeInTheDocument();
        expect(screen.getByTestId("msg-action-retry")).toBeInTheDocument();
        expect(screen.getByTestId("msg-action-read")).toBeInTheDocument();
        const moreBtn = screen.getByTestId("msg-action-more");
        expect(moreBtn).toHaveAttribute("aria-haspopup", "menu");
        expect(moreBtn).toHaveAttribute("aria-expanded", "false");

        expect(screen.queryByRole("menu")).not.toBeInTheDocument();

        fireEvent.click(moreBtn);
        expect(moreBtn).toHaveAttribute("aria-expanded", "true");

        const menu = screen.getByRole("menu", { name: "More message actions" });
        expect(within(menu).getByRole("menuitem", { name: "Pin" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "Fork" })).toBeInTheDocument();
        expect(within(menu).getByRole("menuitem", { name: "Save to Runbook" })).toBeInTheDocument();

        fireEvent.click(within(menu).getByRole("menuitem", { name: "Fork" }));
        expect(onFork).toHaveBeenCalledTimes(1);
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();

        fireEvent.click(moreBtn);
        fireEvent.keyDown(document, { key: "Escape" });
        expect(screen.queryByRole("menu")).not.toBeInTheDocument();
    });
});
