import { describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
    api,
    type ArchitectureTopologyDto,
    type IntegrationDescriptor,
    type IntegrationInstance,
} from "../api/client";
import { SystemArchitectureDiagram } from "../components/SystemArchitectureDiagram";
import { SchemaConfigForm } from "../components/SchemaConfigForm";

if (typeof window !== "undefined" && typeof window.PointerEvent === "undefined") {
    (window as unknown as { PointerEvent: typeof MouseEvent }).PointerEvent = window.MouseEvent;
}

vi.mock("@tanstack/react-router", () => ({
    Link: ({ children, ...props }: { children?: React.ReactNode; [key: string]: unknown }) => (
        <a {...props}>{children}</a>
    ),
    useNavigate: () => vi.fn(),
}));

const SAMPLE_TOPOLOGY: ArchitectureTopologyDto = {
    generated_at: "2026-12-13T12:00:00Z",
    providers: [
        {
            provider_key: "light_bridge",
            display_name: "Synthetic Light Bridge",
            category: "lighting",
            locality: "local_lan",
            instance_count: 1,
            enabled_instances: 1,
            health_status: "healthy",
            resource_count: 6,
            capabilities: ["light_control", "color_control"],
            active_lanes: ["state", "command"],
            telemetry_samples_last_min: 18,
        },
        {
            provider_key: "energy_hub",
            display_name: "Energy Meter Hub",
            category: "energy",
            locality: "local_lan",
            instance_count: 1,
            enabled_instances: 1,
            health_status: "healthy",
            resource_count: 3,
            capabilities: ["energy_monitoring", "climate_control"],
            active_lanes: ["state", "telemetry"],
            telemetry_samples_last_min: 24,
        },
    ],
    lanes: [
        {
            lane_id: "state",
            label: "Normalized State Bus",
            description: "Live device state snapshots",
            status: "flowing",
            throughput_per_min: 28,
            total_count: 9,
            tracked_resources: 9,
            tracked_lan_clients: 14,
            schema_validated_commands: 0,
            active_metrics: [],
            media_providers: [],
        },
        {
            lane_id: "command",
            label: "Command Dispatch Bus",
            description: "Schema-validated device commands",
            status: "flowing",
            throughput_per_min: 12,
            total_count: 120,
            tracked_resources: 9,
            tracked_lan_clients: 0,
            schema_validated_commands: 120,
            active_metrics: [],
            media_providers: [],
        },
        {
            lane_id: "telemetry",
            label: "Telemetry Metrics Bus",
            description: "Continuous metric samples",
            status: "flowing",
            throughput_per_min: 42,
            total_count: 840,
            tracked_resources: 9,
            tracked_lan_clients: 0,
            schema_validated_commands: 0,
            active_metrics: [
                {
                    metric: "power_w",
                    unit: "W",
                    sample_count: 120,
                    rate_per_min: 24,
                    latest_ts: "2026-12-13T11:59:55Z",
                    latest_value: { kind: "number", value: 142.5 },
                },
                {
                    metric: "temp_f",
                    unit: "°F",
                    sample_count: 60,
                    rate_per_min: 18,
                    latest_ts: "2026-12-13T11:59:50Z",
                    latest_value: { kind: "number", value: 69.2 },
                },
            ],
            media_providers: [],
        },
        {
            lane_id: "media",
            label: "Media Relay Bus",
            description: "RTSP & WebRTC streams",
            status: "idle",
            throughput_per_min: 0,
            total_count: 0,
            tracked_resources: 0,
            tracked_lan_clients: 0,
            schema_validated_commands: 0,
            active_metrics: [],
            media_providers: [],
        },
    ],
    consumers: [
        {
            consumer_id: "ws_ui",
            label: "Live UI WebSocket",
            status: "active",
            subscribed_lanes: ["state", "telemetry"],
            active_count: 2,
        },
        {
            consumer_id: "automations",
            label: "Rule Engine",
            status: "active",
            subscribed_lanes: ["state", "command"],
            active_count: 5,
        },
        {
            consumer_id: "ai_assistant",
            label: "AI Assistant",
            status: "active",
            subscribed_lanes: ["state", "command"],
            active_count: 1,
        },
    ],
    flows: [
        { from: "light_bridge", to: "state", lane_id: "state", rate_per_min: 18 },
        { from: "energy_hub", to: "telemetry", lane_id: "telemetry", rate_per_min: 24 },
        { from: "state", to: "ws_ui", lane_id: "state", rate_per_min: 18 },
    ],
};

function makeDescriptor(): IntegrationDescriptor {
    return {
        provider_key: "synthetic_hub",
        display_name: "Synthetic Hub",
        description: "Generic schema-driven integration",
        execution_locality: "fully_local",
        native_apple_home_compatibility: "full",
        supported_capabilities: ["dimmable", "energy_monitoring"],
        available_commands: ["light.set_power", "light.identify"],
        capabilities_exposed_by_sentinel: ["light_control"],
        capabilities_published_to_apple_home: [],
        parity_and_limitations: [],
        vendor_app_dependencies: [],
        network_requirements: [],
        setup_flows: [],
        config_schema: {
            type: "object",
            required: ["host", "api_token"],
            properties: {
                host: { type: "string", minLength: 3 },
                api_token: { type: "string", minLength: 4 },
                use_tls: { type: "boolean", default: false },
                tls_port: { type: "integer", minimum: 1, maximum: 65535, default: 8443 },
                poll_profile: { type: "string", enum: ["fast", "balanced"] },
            },
        },
        ui_schema: {
            category: "lighting",
            sections: [
                {
                    id: "connection",
                    title: "Connection Settings",
                    fields: ["host", "api_token", "use_tls", "tls_port", "poll_profile"],
                },
            ],
            fields: {
                host: {
                    label: "Hub Host",
                    widget: "text",
                    placeholder: "192.168.1.50",
                    required: true,
                },
                api_token: {
                    label: "API Token",
                    widget: "password",
                    sensitive: true,
                    required: true,
                },
                use_tls: {
                    label: "Use TLS",
                    widget: "toggle",
                },
                tls_port: {
                    label: "Custom TLS Port",
                    widget: "number",
                    visible_when: { field: "use_tls", equals: true },
                },
                poll_profile: {
                    label: "Polling Profile",
                    widget: "select",
                    options: [
                        { label: "Fast (2s)", value: "fast" },
                        { label: "Balanced (10s)", value: "balanced" },
                    ],
                },
            },
        },
    };
}

describe("SystemArchitectureDiagram", () => {
    it("renders dynamic providers, all four bus lanes, live telemetry pills, consumers, and provider inspector", async () => {
        const spy = vi.spyOn(api, "getSystemArchitecture").mockResolvedValue(SAMPLE_TOPOLOGY);
        try {
            const qc = new QueryClient({
                defaultOptions: { queries: { retry: false, staleTime: Infinity } },
            });

            render(
                <QueryClientProvider client={qc}>
                    <SystemArchitectureDiagram />
                </QueryClientProvider>,
            );

            await waitFor(() => {
                expect(screen.getByText("Synthetic Light Bridge")).toBeTruthy();
            });
            expect(screen.getByText("Main Bus Architecture")).toBeTruthy();
            expect(screen.getByText("Energy Meter Hub")).toBeTruthy();

            // All 4 bus lanes
            expect(screen.getByRole("button", { name: "Filter by Normalized State Bus" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "Filter by Command Dispatch Bus" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "Filter by Telemetry Metrics Bus" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "Filter by Media Relay Bus" })).toBeTruthy();

            // Live telemetry metric pills
            expect(screen.getByText("Live Metrics (2)")).toBeTruthy();
            expect(screen.getByText("power_w")).toBeTruthy();
            expect(screen.getByText("temp_f")).toBeTruthy();

            // Consumers
            expect(screen.getByRole("button", { name: "Inspect consumer Live UI WebSocket" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "Inspect consumer Rule Engine" })).toBeTruthy();
            expect(screen.getByRole("button", { name: "Inspect consumer AI Assistant" })).toBeTruthy();

            // Provider click opens detail inspector
            fireEvent.click(screen.getByRole("button", { name: "Inspect provider Synthetic Light Bridge" }));
            await waitFor(() => {
                expect(screen.getByText("Declared Capabilities")).toBeTruthy();
            });
            expect(screen.getByText("light_control")).toBeTruthy();
            expect(screen.getByText("Manage in Integrations")).toBeTruthy();
        } finally {
            spy.mockRestore();
        }
    });
});

describe("SchemaConfigForm", () => {
    it("renders dynamic schema fields, toggles visible_when & password visibility, and validates required fields", async () => {
        const createdInstance: IntegrationInstance = {
            id: "inst-1",
            provider_key: "synthetic_hub",
            name: "Synthetic Hub",
            enabled: true,
            status: "healthy",
            reconnect_attempts: 0,
            config_redacted: {},
            created_at: "2026-12-13T12:00:00Z",
            updated_at: "2026-12-13T12:00:00Z",
        };
        const createSpy = vi.spyOn(api, "createIntegration").mockResolvedValue(createdInstance);
        const onConnected = vi.fn();

        try {
            const qc = new QueryClient({
                defaultOptions: { queries: { retry: false } },
            });

            render(
                <QueryClientProvider client={qc}>
                    <SchemaConfigForm
                        descriptor={makeDescriptor()}
                        initialValues={{ host: "", api_token: "", use_tls: false, tls_port: 8443 }}
                        onConnected={onConnected}
                    />
                </QueryClientProvider>,
            );

            // Dynamic fields render
            expect(screen.getByText("Hub Host")).toBeTruthy();
            expect(screen.getByText("API Token")).toBeTruthy();
            expect(screen.getByText("Polling Profile")).toBeTruthy();

            // visible_when hides Custom TLS Port until Use TLS switch is toggled on
            expect(screen.queryByText("Custom TLS Port")).toBeNull();
            const tlsSwitch = screen.getByRole("switch", { name: "Use TLS" });
            fireEvent.click(tlsSwitch);
            await waitFor(() => {
                expect(screen.getByText("Custom TLS Port")).toBeTruthy();
            });

            // Password reveal toggle flips input type between password and text
            const tokenInput = screen.getByLabelText(/API Token/i, { selector: "input" }) as HTMLInputElement;
            expect(tokenInput.type).toBe("password");
            fireEvent.click(screen.getByRole("button", { name: "Show API Token" }));
            expect(tokenInput.type).toBe("text");

            // Empty required fields fail client-side validation without calling createIntegration
            const form = tokenInput.closest("form");
            expect(form).not.toBeNull();
            fireEvent.submit(form!);
            await waitFor(() => {
                expect(createSpy).not.toHaveBeenCalled();
            });
            expect(onConnected).not.toHaveBeenCalled();

            // Populate valid values and submit
            fireEvent.change(screen.getByPlaceholderText("192.168.1.50"), {
                target: { value: "192.168.1.50" },
            });
            fireEvent.change(tokenInput, {
                target: { value: "secret-token" },
            });
            fireEvent.submit(form!);

            await waitFor(() => {
                expect(createSpy).toHaveBeenCalledTimes(1);
            });
            expect(onConnected).toHaveBeenCalledWith(createdInstance);
        } finally {
            createSpy.mockRestore();
        }
    });
});
