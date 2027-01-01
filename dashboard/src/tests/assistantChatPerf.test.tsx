import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { AiToolTrace } from "../api/client";
import { AgentMarkdownMessage } from "../components/AgentMarkdownMessage";
import { AgentThoughtTimeline } from "../components/AgentThoughtTimeline";
import { TurnWaterfallList } from "../components/TurnActivityGraph";

describe("Chat performance, streaming & tool UI upgrades", () => {
    it("toggles line wrap on Markdown CodeBlock without breaking syntax output", () => {
        const { container } = render(
            <AgentMarkdownMessage
                text={"```bash\nsystemctl --user status sentinel.service --no-pager\n```"}
            />,
        );
        const wrapBtn = screen.getByRole("button", { name: /wrap long lines/i });
        expect(container.querySelector("pre code div")?.className).toContain("whitespace-pre");
        fireEvent.click(wrapBtn);
        expect(screen.getByRole("button", { name: /disable line wrap/i })).toBeTruthy();
        expect(container.querySelector("pre code div")?.className).toContain("whitespace-pre-wrap");
    });

    it("renders live tool chips during active thinking and enriches completed disclosure label", () => {
        const traces: AiToolTrace[] = [
            { tool: "get_uptime_status", status: "ok", duration_ms: 48, summary: "10/10 UP" },
            { tool: "telemetry_summary", status: "ok", duration_ms: 142, summary: "CPU 12%" },
        ];

        const { rerender } = render(
            <AgentThoughtTimeline
                isLive
                hasReplyStarted={false}
                startedAtMs={Date.now() - 4000}
                thoughts={["Checking uptime and host metrics"]}
                activeTool={{ tool: "query_loki_logs", label: "Checking centralized system logs…" }}
                completedTraces={traces}
            />,
        );

        expect(screen.getAllByText("Checked service uptime").length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText("48ms")).toBeTruthy();
        expect(screen.getAllByText("Checked live system metrics").length).toBeGreaterThanOrEqual(1);
        expect(screen.getByText("142ms")).toBeTruthy();

        rerender(
            <AgentThoughtTimeline
                isLive={false}
                thinkingMs={4200}
                thoughts={["Checked metrics"]}
                completedTraces={traces}
            />,
        );

        expect(screen.getByText(/Thought for 4s · 2 tools/i)).toBeTruthy();
    });

    it("expands a tool step in TurnWaterfallList to reveal raw JSON payload and Copy JSON button", () => {
        const writeText = vi.fn().mockResolvedValue(undefined);
        Object.assign(navigator, { clipboard: { writeText } });

        render(
            <TurnWaterfallList
                steps={[
                    {
                        tool: "get_uptime_status",
                        label: "Get uptime status",
                        durationMs: 65,
                        status: "ok",
                        summary: "All 10 monitors online",
                        errorMessage: null,
                        result: { up: 10, total: 10 },
                    },
                ]}
            />,
        );

        fireEvent.click(screen.getByRole("button", { name: /get uptime status/i }));
        expect(screen.getByText("get_uptime_status")).toBeTruthy();
        expect(screen.getByText(/"total": 10/)).toBeTruthy();

        fireEvent.click(screen.getByRole("button", { name: /copy json/i }));
        expect(writeText).toHaveBeenCalledTimes(1);
    });
});
