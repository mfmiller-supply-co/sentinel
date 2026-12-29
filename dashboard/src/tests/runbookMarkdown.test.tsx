import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { RunbookMarkdown } from "../components/RunbookMarkdown";
import { normalizeTagInput, RunbookTagPill } from "../components/RunbookTags";

describe("RunbookMarkdown formatting & wrapping", () => {
    it("renders bold spans containing wildcard inline code without leaking raw asterisks", () => {
        const md = "2. **If direct IPs work but `*.example.org` fails:** restart the proxy.";
        const { container } = render(<RunbookMarkdown markdown={md} onNavigatePage={vi.fn()} />);

        const strong = container.querySelector("strong");
        expect(strong).not.toBeNull();
        expect(strong?.textContent).toBe("If direct IPs work but *.example.org fails:");
        expect(container.textContent).not.toContain("**");
        const code = strong?.querySelector("code");
        expect(code?.textContent).toBe("*.example.org");
        expect(code?.className).toContain("whitespace-nowrap");
    });

    it("keeps indented sub-bullets and indented fenced code blocks nested inside one ordered list", () => {
        const md = [
            "1. **Check direct endpoints:**",
            "   - Gateway: `https://10.0.0.1`",
            "   - Storage: `https://10.0.0.2:5001`",
            "2. **Restart service:**",
            "   ```bash",
            "   sudo systemctl restart nginx",
            "   ```",
            "3. **Confirm recovery.**",
        ].join("\n");

        const { container } = render(<RunbookMarkdown markdown={md} onNavigatePage={vi.fn()} />);

        const orderedLists = container.querySelectorAll("ol");
        expect(orderedLists).toHaveLength(1);
        expect(orderedLists[0]?.querySelectorAll(":scope > li")).toHaveLength(3);
        expect(orderedLists[0]?.querySelector("ul")?.querySelectorAll("li")).toHaveLength(2);
        expect(orderedLists[0]?.querySelector("pre")?.textContent).toContain("sudo systemctl restart nginx");
    });

    it("applies nowrap to short/URL/IP table columns and generous min-width without word-splitting to description columns", () => {
        const md = [
            "| Service | URL | Scope | Purpose |",
            "|---|---|---|---|",
            "| **Dashboard** | https://app.example.org/status/main | LAN + VPN | Primary control plane covering telemetry, alerts, schedules, and runbook sync across local nodes. |",
        ].join("\n");

        const { container } = render(<RunbookMarkdown markdown={md} onNavigatePage={vi.fn()} />);
        const cells = container.querySelectorAll("tbody td");
        expect(cells).toHaveLength(4);
        // Service, URL, Scope stay single-line; Purpose gets generous min-w & break-normal
        expect(cells[0]?.className).toContain("whitespace-nowrap");
        expect(cells[1]?.className).toContain("whitespace-nowrap");
        expect(cells[2]?.className).toContain("whitespace-nowrap");
        expect(cells[3]?.className).toContain("min-w-");
        expect(cells[3]?.className).toContain("break-normal");
    });

    it("allows long inline CLI commands to wrap while keeping short tokens unbroken", () => {
        const md =
            "Run `10.0.0.10` or `cli clone <instance-id> --name <server-name> --slug <server-slug>` now.";
        const { container } = render(<RunbookMarkdown markdown={md} onNavigatePage={vi.fn()} />);
        const codes = container.querySelectorAll("code");
        expect(codes).toHaveLength(2);
        expect(codes[0]?.className).toContain("whitespace-nowrap");
        expect(codes[1]?.className).toContain("break-words");
    });
});

describe("RunbookTags", () => {
    it("renders tag pills without a leading # prefix and normalizes user input", () => {
        render(<RunbookTagPill tag="#networking" />);
        expect(screen.getByText("networking")).toBeTruthy();
        expect(screen.queryByText("#networking")).toBeNull();
        expect(normalizeTagInput("  #Wi-Fi 7  ")).toBe("wi-fi-7");
    });
});
