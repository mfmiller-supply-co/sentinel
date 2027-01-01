import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { endpointsDomain } from "../api/endpointsDomain";
import { memoryBankApi } from "../api/memoryBankApi";
import type { AgentStreamEvent, AiToolTrace, AppContextPayload } from "../api/typesDomain";
import { AgentThoughtTimeline } from "../components/AgentThoughtTimeline";
import { MemoryManagerModal } from "../components/AssistantMemoryAndProfiles";

vi.mock("@xyflow/react", () => ({
    Background: () => <div data-testid="xyflow-bg" />,
    BackgroundVariant: { Dots: "dots" },
    Controls: () => <div data-testid="xyflow-controls" />,
    Handle: () => null,
    Panel: ({ children }: { children: React.ReactNode }) => <div>{children}</div>,
    Position: { Left: "left", Right: "right" },
    ReactFlow: ({
        nodes = [],
        edges = [],
        onNodeClick,
        children,
    }: {
        nodes?: Array<{ id: string; data?: { node?: { title?: string } } }>;
        edges?: Array<{ id: string; label?: string }>;
        onNodeClick?: (event: unknown, node: { id: string }) => void;
        children?: React.ReactNode;
    }) => (
        <div data-testid="mock-react-flow">
            {nodes.map((n) => (
                <button
                    key={n.id}
                    type="button"
                    data-testid={`graph-node-${n.id}`}
                    onClick={() => onNodeClick?.({}, { id: n.id })}
                >
                    {n.data?.node?.title ?? n.id}
                </button>
            ))}
            {edges.map((e) => (
                <span key={e.id} data-testid={`graph-edge-${e.id}`}>
                    {e.label}
                </span>
            ))}
            {children}
        </div>
    ),
}));

vi.mock("@tanstack/react-router", () => ({
    Link: ({ to, children, className }: { to: string; children: React.ReactNode; className?: string }) => (
        <a href={to} className={className}>
            {children}
        </a>
    ),
}));

vi.mock("../api/client", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../api/client")>();
    return {
        ...actual,
        api: {
            ...actual.api,
            listAiMemories: vi.fn().mockResolvedValue([]),
            listAiModules: vi.fn().mockResolvedValue([]),
        },
    };
});

vi.mock("../api/aiKnowledgeApi", () => ({
    aiKnowledgeApi: {
        getStats: vi.fn().mockResolvedValue({
            total_chunks: 10,
            by_source: {},
            embedders: {},
            dominant_embedder: "local",
            embedding_dim: 256,
            total_vector_bytes: 1024,
            last_updated_at: null,
        }),
        getPromptPreview: vi.fn().mockResolvedValue(null),
    },
}));

vi.mock("../api/memoryBankApi", async (importOriginal) => {
    const actual = await importOriginal<typeof import("../api/memoryBankApi")>();
    return {
        ...actual,
        memoryBankApi: {
            getHealth: vi.fn(),
            listMemories: vi.fn(),
            getMemory: vi.fn(),
            pinMemory: vi.fn(),
            restoreMemory: vi.fn(),
            listArchive: vi.fn(),
            getGraph: vi.fn(),
            getNeighborhood: vi.fn(),
            listSleepCycles: vi.fn(),
            runSleepCycle: vi.fn(),
            reindex: vi.fn(),
        },
    };
});

function renderWithQuery(ui: React.ReactElement) {
    const qc = new QueryClient({
        defaultOptions: { queries: { retry: false } },
    });
    return render(<QueryClientProvider client={qc}>{ui}</QueryClientProvider>);
}

const SAMPLE_ACTIVE_NOTES = [
    {
        id: "fact:furnace-air-filter",
        title: "Main Furnace Air Filter Spec",
        kind: "fact" as const,
        status: "active" as const,
        trust_tier: "verified" as const,
        salience: 0.88,
        confidence: 0.92,
        access_count: 5,
        pinned: false,
        authoritative: false,
        scope: "household",
        tags: ["hvac", "maintenance"],
        entities: ["furnace"],
        routes: ["/house/assets/hvac-1"],
        pointer_uri: null,
        superseded_by: null,
        archive_reason: null,
        archived_at: null,
        last_accessed_at: "2027-01-01T12:00:00Z",
        updated_at: "2027-01-01T12:00:00Z",
        rel_path: "facts/furnace-air-filter.md",
        body_preview: "Uses 20x25x4 MERV 11 filters replaced every 90 days.",
    },
    {
        id: "pointer:hvac-panel",
        title: "Main HVAC Asset Pointer",
        kind: "pointer" as const,
        status: "pinned" as const,
        trust_tier: "authoritative" as const,
        salience: 0.96,
        confidence: 1.0,
        access_count: 8,
        pinned: true,
        authoritative: true,
        scope: "household",
        tags: ["hvac"],
        entities: ["hvac-1"],
        routes: ["/house/assets/hvac-1"],
        pointer_uri: "pointer://house/asset/hvac-1",
        superseded_by: null,
        archive_reason: null,
        archived_at: null,
        last_accessed_at: "2027-01-01T12:15:00Z",
        updated_at: "2027-01-01T12:15:00Z",
        rel_path: "pointers/hvac-panel.md",
        body_preview: "Live pointer to main furnace asset record.",
    },
];

const SAMPLE_ARCHIVED_NOTES = [
    {
        id: "episode:old-filter-alert",
        title: "Old Filter Reminder Episode",
        kind: "episode" as const,
        status: "archived" as const,
        trust_tier: "observed" as const,
        salience: 0.14,
        confidence: 0.7,
        access_count: 0,
        pinned: false,
        authoritative: false,
        scope: "household",
        tags: ["hvac"],
        entities: [],
        routes: [],
        pointer_uri: null,
        superseded_by: null,
        archive_reason: "low_salience_decay",
        archived_at: "2027-01-01T03:15:00Z",
        last_accessed_at: null,
        updated_at: "2027-01-01T03:15:00Z",
        rel_path: "archive/2027-01/old-filter-alert.md",
        body_preview: "Temporary reminder from last season.",
    },
];

describe("R2/R5 Memory Bank UI, Graph Inspector, Thought Citations & API Wiring", () => {
    const originalFetch = globalThis.fetch;
    const originalMatchMedia = window.matchMedia;

    beforeEach(() => {
        window.matchMedia = vi.fn().mockImplementation((query: string) => ({
            matches: false,
            media: query,
            onchange: null,
            addListener: vi.fn(),
            removeListener: vi.fn(),
            addEventListener: vi.fn(),
            removeEventListener: vi.fn(),
            dispatchEvent: vi.fn(),
        }));
        vi.mocked(memoryBankApi.getHealth).mockResolvedValue({
            ok: true,
            version: "0.1.0",
            mode: "embedded",
            vault_dir: "/tmp/memory-bank",
            fallback_active: false,
            sidecar_url_configured: false,
            auth_required: false,
            active_count: 1,
            pinned_count: 1,
            archived_count: 1,
            superseded_count: 0,
            edge_count: 1,
            last_sleep_cycle_at: "2027-01-01T03:15:00Z",
        });
        vi.mocked(memoryBankApi.listMemories).mockImplementation(async (params) => {
            const pool = [
                ...SAMPLE_ACTIVE_NOTES,
                ...SAMPLE_ARCHIVED_NOTES,
                {
                    ...SAMPLE_ACTIVE_NOTES[0]!,
                    id: "fact:old-superseded-spec",
                    title: "Superseded Filter Spec",
                    status: "superseded" as const,
                    superseded_by: "fact:furnace-air-filter",
                },
            ];
            const filtered = pool.filter((n) => {
                if (params?.status && n.status !== params.status) return false;
                if (params?.kind && params.kind !== "all" && n.kind !== params.kind) return false;
                if (params?.q && !n.title.toLowerCase().includes(params.q.toLowerCase())) return false;
                return true;
            });
            return { memories: filtered, total: filtered.length };
        });
        vi.mocked(memoryBankApi.getMemory).mockImplementation(async (id: string) => ({
            id,
            title: id === "pointer:hvac-panel" ? "Main HVAC Asset Pointer" : "Main Furnace Air Filter Spec",
            kind: id === "pointer:hvac-panel" ? "pointer" : "fact",
            status: id === "pointer:hvac-panel" ? "pinned" : "active",
            trust_tier: id === "pointer:hvac-panel" ? "authoritative" : "verified",
            salience: 0.88,
            confidence: 0.92,
            access_count: 5,
            pinned: id === "pointer:hvac-panel",
            authoritative: id === "pointer:hvac-panel",
            scope: "household",
            tags: ["hvac"],
            entities: ["furnace"],
            routes: ["/house/assets/hvac-1"],
            pointer_uri: id === "pointer:hvac-panel" ? "pointer://house/asset/hvac-1" : null,
            superseded_by: null,
            archive_reason: null,
            archived_at: null,
            last_accessed_at: "2027-01-01T12:00:00Z",
            last_decayed_at: null,
            created_at: "2027-01-01T10:00:00Z",
            updated_at: "2027-01-01T12:00:00Z",
            rel_path: id === "pointer:hvac-panel" ? "pointers/hvac-panel.md" : "facts/furnace-air-filter.md",
            body: "Uses 20x25x4 MERV 11 filters replaced every 90 days.",
            links: [{ target: "pointer:hvac-panel", rel: "points_to", weight: 1.0 }],
            resolved_pointer: null,
            extra: {},
        }));
        vi.mocked(memoryBankApi.pinMemory).mockResolvedValue({
            id: "fact:furnace-air-filter",
            title: "Main Furnace Air Filter Spec",
            kind: "fact",
            status: "pinned",
            trust_tier: "verified",
            salience: 0.88,
            confidence: 0.92,
            access_count: 5,
            pinned: true,
            authoritative: false,
            scope: "household",
            tags: ["hvac"],
            entities: ["furnace"],
            routes: [],
            pointer_uri: null,
            superseded_by: null,
            archive_reason: null,
            archived_at: null,
            last_accessed_at: null,
            last_decayed_at: null,
            created_at: "2027-01-01T10:00:00Z",
            updated_at: "2027-01-01T12:30:00Z",
            rel_path: "facts/furnace-air-filter.md",
            body: "Uses 20x25x4 MERV 11 filters replaced every 90 days.",
            links: [],
            resolved_pointer: null,
            extra: {},
        });
        vi.mocked(memoryBankApi.restoreMemory).mockResolvedValue({
            id: "episode:old-filter-alert",
            title: "Old Filter Reminder Episode",
            kind: "episode",
            status: "active",
            trust_tier: "observed",
            salience: 0.55,
            confidence: 0.7,
            access_count: 0,
            pinned: false,
            authoritative: false,
            scope: "household",
            tags: ["hvac"],
            entities: [],
            routes: [],
            pointer_uri: null,
            superseded_by: null,
            archive_reason: null,
            archived_at: null,
            last_accessed_at: null,
            last_decayed_at: null,
            created_at: "2027-01-01T01:00:00Z",
            updated_at: "2027-01-01T12:30:00Z",
            rel_path: "episodes/old-filter-alert.md",
            body: "Temporary reminder from last season.",
            links: [],
            resolved_pointer: null,
            extra: {},
        });
        vi.mocked(memoryBankApi.listArchive).mockResolvedValue({
            items: SAMPLE_ARCHIVED_NOTES,
            total: SAMPLE_ARCHIVED_NOTES.length,
        });
        vi.mocked(memoryBankApi.listSleepCycles).mockResolvedValue({
            runs: [
                {
                    id: "run-1",
                    run_date: "2027-01-01",
                    trigger_source: "scheduler",
                    reviewed_count: 12,
                    strengthened_count: 3,
                    decayed_count: 4,
                    archived_count: 1,
                    edges_reinforced: 2,
                    digest_rel_path: "maintenance/2027-01-01-sleep-cycle.md",
                    summary_markdown: "### Sleep Cycle Summary\n\n- Archived 1 stale episode.",
                    archived_ids: ["episode:old-filter-alert"],
                    created_at: "2027-01-01T03:15:00Z",
                },
            ],
        });
        vi.mocked(memoryBankApi.runSleepCycle).mockResolvedValue({
            run_id: "run-2",
            run_date: "2027-01-01",
            trigger_source: "manual",
            dry_run: false,
            reviewed_count: 12,
            strengthened_count: 2,
            decayed_count: 1,
            archived_count: 0,
            edges_reinforced: 1,
            digest_rel_path: "maintenance/2027-01-01-sleep-cycle.md",
            summary_markdown: "Manual sleep cycle completed.",
            archived_items: [],
        });
        vi.mocked(memoryBankApi.reindex).mockResolvedValue({
            scanned_files: 12,
            inserted: 0,
            updated: 1,
            moved: 0,
            pruned: 0,
            unchanged: 11,
            duration_ms: 14,
        });
        vi.mocked(memoryBankApi.getGraph).mockResolvedValue({
            center_id: null,
            nodes: [
                {
                    id: "fact:furnace-air-filter",
                    title: "Main Furnace Air Filter Spec",
                    kind: "fact",
                    status: "active",
                    trust_tier: "verified",
                    salience: 0.88,
                    pinned: false,
                    authoritative: false,
                    scope: "household",
                    rel_path: "facts/furnace-air-filter.md",
                    pointer_uri: null,
                },
                {
                    id: "pointer:hvac-panel",
                    title: "Main HVAC Asset Pointer",
                    kind: "pointer",
                    status: "pinned",
                    trust_tier: "authoritative",
                    salience: 0.96,
                    pinned: true,
                    authoritative: true,
                    scope: "household",
                    rel_path: "pointers/hvac-panel.md",
                    pointer_uri: "pointer://house/asset/hvac-1",
                },
            ],
            edges: [
                {
                    id: "edge-1",
                    source_id: "fact:furnace-air-filter",
                    target_id: "pointer:hvac-panel",
                    relation: "points_to",
                    weight: 1.0,
                    evidence_count: 2,
                    provenance: "explicit",
                    updated_at: "2027-01-01T12:00:00Z",
                },
            ],
        });
        vi.mocked(memoryBankApi.getNeighborhood).mockResolvedValue({
            center_id: "fact:furnace-air-filter",
            nodes: [
                {
                    id: "fact:furnace-air-filter",
                    title: "Main Furnace Air Filter Spec",
                    kind: "fact",
                    status: "active",
                    trust_tier: "verified",
                    salience: 0.88,
                    pinned: false,
                    authoritative: false,
                    scope: "household",
                    rel_path: "facts/furnace-air-filter.md",
                    pointer_uri: null,
                },
            ],
            edges: [],
        });
    });

    afterEach(() => {
        globalThis.fetch = originalFetch;
        window.matchMedia = originalMatchMedia;
        vi.clearAllMocks();
    });

    it("renders Brain drawer Memory Bank tabs and handles Active Pin, Archive Restore/Pin Forever, Sleep Cycle Run Now, and Graph inspection", async () => {
        renderWithQuery(<MemoryManagerModal open onOpenChange={vi.fn()} />);

        // 1. Tablist accessibility & Active Bank view
        const tablist = await screen.findByRole("tablist", { name: "Brain and Memory Bank views" });
        expect(within(tablist).getByRole("tab", { name: /Active Bank/i })).toHaveAttribute(
            "aria-selected",
            "true",
        );

        expect(await screen.findByText("Main Furnace Air Filter Spec")).toBeInTheDocument();
        expect(screen.getByText("pointer://house/asset/hvac-1")).toBeInTheDocument();
        expect(screen.getByRole("link", { name: /Open/i })).toHaveAttribute("href", "/house/assets/hvac-1");

        // Verify Active panel explicitly requests status="active" & status="pinned" and never renders archived/superseded notes
        expect(memoryBankApi.listMemories).toHaveBeenCalledWith(
            expect.objectContaining({ status: "active", kind: "all", limit: 80 }),
        );
        expect(memoryBankApi.listMemories).toHaveBeenCalledWith(
            expect.objectContaining({ status: "pinned", kind: "all", limit: 80 }),
        );
        expect(screen.queryByText("Old Filter Reminder Episode")).not.toBeInTheDocument();
        expect(screen.queryByText("Superseded Filter Spec")).not.toBeInTheDocument();

        // Status filter pill ("Pinned") hides non-pinned active notes
        fireEvent.click(screen.getByRole("button", { name: "Pinned" }));
        await waitFor(() => {
            expect(screen.queryByText("Main Furnace Air Filter Spec")).not.toBeInTheDocument();
        });
        expect(screen.getByText("Main HVAC Asset Pointer")).toBeInTheDocument();
        fireEvent.click(screen.getByRole("button", { name: "All Active" }));
        expect(await screen.findByText("Main Furnace Air Filter Spec")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Pin Main Furnace Air Filter Spec" }));
        await waitFor(() => {
            expect(memoryBankApi.pinMemory).toHaveBeenCalledWith("fact:furnace-air-filter", true);
        });

        // 2. Review Archive tab: exact archive_reason + Restore to Active + Pin Forever
        fireEvent.click(screen.getByTestId("brain-tab-bank-archive"));
        expect(await screen.findByText("Old Filter Reminder Episode")).toBeInTheDocument();
        expect(screen.getByText("low_salience_decay")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Restore to Active" }));
        await waitFor(() => {
            expect(memoryBankApi.restoreMemory).toHaveBeenCalledWith("episode:old-filter-alert", false);
        });

        fireEvent.click(screen.getByRole("button", { name: "Pin Forever" }));
        await waitFor(() => {
            expect(memoryBankApi.pinMemory).toHaveBeenCalledWith("episode:old-filter-alert", true);
        });

        // 3. Sleep Digest tab: counts + Markdown + Run Sleep Cycle Now + Reindex
        fireEvent.click(screen.getByTestId("brain-tab-bank-sleep"));
        expect(
            await screen.findByText("maintenance/2027-01-01-sleep-cycle.md", { exact: false }),
        ).toBeInTheDocument();
        expect(screen.getByText(/Archived 1 stale episode/i)).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Run Sleep Cycle Now" }));
        await waitFor(() => {
            expect(memoryBankApi.runSleepCycle).toHaveBeenCalledWith(false);
        });

        fireEvent.click(screen.getByRole("button", { name: "Reindex" }));
        await waitFor(() => {
            expect(memoryBankApi.reindex).toHaveBeenCalledWith(false);
        });

        // 4. Memory Graph inspector tab: Canvas, Include Archived, 1-Hop Focus, List fallback
        fireEvent.click(screen.getByTestId("brain-tab-bank-graph"));
        expect(await screen.findByTestId("memory-graph-canvas")).toBeInTheDocument();
        expect(screen.getByText("2 nodes · 1 edges")).toBeInTheDocument();

        fireEvent.click(screen.getByRole("button", { name: "Include Archived" }));
        await waitFor(() => {
            expect(memoryBankApi.getGraph).toHaveBeenCalledWith({ include_archived: true, limit: 80 });
        });

        fireEvent.click(await screen.findByRole("button", { name: "1-Hop Focus" }));
        await waitFor(() => {
            expect(memoryBankApi.getNeighborhood).toHaveBeenCalledWith("fact:furnace-air-filter", 1);
        });

        fireEvent.click(await screen.findByRole("button", { name: "List" }));
        expect(await screen.findByTestId("memory-graph-list")).toBeInTheDocument();
    });

    it("surfaces Librarian assembly citations inside expanded Thought disclosure while keeping memory_bank out of tool steps", () => {
        const traces: AiToolTrace[] = [
            {
                tool: "memory_bank",
                status: "ok",
                summary: "Librarian assembled 2 memories · 1 pointers",
                result: {
                    memories_count: 2,
                    pointers_count: 1,
                    source: "sidecar",
                    citations: [
                        {
                            id: "fact:furnace-air-filter",
                            title: "Main Furnace Air Filter Spec",
                            kind: "fact",
                            rel_path: "facts/furnace-air-filter.md",
                            pointer_uri: null,
                            score: 0.91,
                            trust_tier: "verified",
                        },
                        {
                            id: "pointer:hvac-panel",
                            title: "Main HVAC Asset Pointer",
                            kind: "pointer",
                            rel_path: "pointers/hvac-panel.md",
                            pointer_uri: "pointer://house/asset/hvac-1",
                            score: 0.87,
                            trust_tier: "authoritative",
                        },
                    ],
                },
            },
            {
                tool: "get_climate_status",
                status: "ok",
                duration_ms: 42,
                summary: "Checked 2 thermostats",
            },
        ];

        render(
            <AgentThoughtTimeline
                thoughts={["Inspecting HVAC history"]}
                thinkingMs={2400}
                completedTraces={traces}
            />,
        );

        const trigger = screen.getByRole("button", { name: /Thought for 2s/i });
        fireEvent.click(trigger);

        const librarianBlock = screen.getByTestId("thought-librarian-summary");
        expect(librarianBlock).toHaveTextContent("Librarian assembled 2 memories · 1 pointers");
        expect(librarianBlock).toHaveTextContent("sidecar");

        const chips = screen.getAllByTestId("thought-citation-chip");
        expect(chips).toHaveLength(2);

        fireEvent.click(chips[1]!);
        const detail = screen.getByTestId("thought-citation-detail");
        expect(detail).toHaveTextContent("Main HVAC Asset Pointer");
        expect(detail).toHaveTextContent("pointer://house/asset/hvac-1");
        expect(detail).toHaveTextContent("authoritative");
        expect(detail).toHaveTextContent("87%");

        // Ensure "memory_bank" was NOT emitted into the action-step waterfall
        expect(screen.getByText("Get climate status")).toBeInTheDocument();
        expect(screen.queryByText("Memory bank")).not.toBeInTheDocument();
    });

    it("passes structured app_context in sendAiChatMessage & streamAiChatMessage and parses memory_bank_assembled SSE events", async () => {
        const appCtx: AppContextPayload = {
            route: "/house/assets/hvac-1",
            page_label: "House Operations",
            entity: {
                kind: "house_asset",
                id: "hvac-1",
                label: "Main Furnace",
                subtitle: "Mechanical Room",
            },
        };

        const mockFetch = vi.fn().mockResolvedValueOnce(
            new Response(
                JSON.stringify({
                    session: { id: "s1", actor_id: "a1", title: "Test", created_at: "", updated_at: "" },
                    user_message: {
                        id: "u1",
                        session_id: "s1",
                        role: "user",
                        content: "hi",
                        tool_calls: [],
                        created_at: "",
                    },
                    assistant_message: {
                        id: "m1",
                        session_id: "s1",
                        role: "assistant",
                        content: "ok",
                        tool_calls: [],
                        created_at: "",
                    },
                }),
                { status: 200, headers: { "Content-Type": "application/json" } },
            ),
        );

        const sseChunk =
            'data: {"type":"memory_bank_assembled","memories_count":2,"pointers_count":1,"source":"embedded","citations":[{"id":"fact:1","title":"Filter","kind":"fact","rel_path":"facts/1.md","pointer_uri":null,"score":0.9}]}\n\n';
        const encoder = new TextEncoder();
        const streamBody = new ReadableStream({
            start(controller) {
                controller.enqueue(encoder.encode(sseChunk));
                controller.close();
            },
        });
        mockFetch.mockResolvedValueOnce(
            new Response(streamBody, { status: 200, headers: { "Content-Type": "text/event-stream" } }),
        );

        globalThis.fetch = mockFetch as unknown as typeof fetch;

        await endpointsDomain.sendAiChatMessage("s1", "filter size?", "prof-1", true, appCtx);
        expect(mockFetch).toHaveBeenNthCalledWith(
            1,
            "/api/v1/ai/chat/sessions/s1/messages",
            expect.objectContaining({
                method: "POST",
                body: JSON.stringify({
                    message: "filter size?",
                    profile_id: "prof-1",
                    task_mode: true,
                    app_context: appCtx,
                }),
            }),
        );

        const events: AgentStreamEvent[] = [];
        await endpointsDomain.streamAiChatMessage(
            "s1",
            "filter size?",
            null,
            (ev) => events.push(ev),
            undefined,
            ["home"],
            false,
            undefined,
            appCtx,
        );

        const streamCall = mockFetch.mock.calls[1];
        expect(streamCall?.[0]).toBe("/api/v1/ai/chat/sessions/s1/stream");
        const init = streamCall?.[1] as RequestInit | undefined;
        const sentBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
        expect(sentBody).toEqual({
            message: "filter size?",
            pinned_modules: ["home"],
            app_context: appCtx,
        });

        expect(events).toEqual([
            {
                type: "memory_bank_assembled",
                memories_count: 2,
                pointers_count: 1,
                source: "embedded",
                citations: [
                    {
                        id: "fact:1",
                        title: "Filter",
                        kind: "fact",
                        rel_path: "facts/1.md",
                        pointer_uri: null,
                        score: 0.9,
                    },
                ],
            },
        ]);
    });
});
