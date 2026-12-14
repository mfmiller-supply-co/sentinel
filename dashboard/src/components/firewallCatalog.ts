import type { AccessPolicyRecord, CreatePolicyInput } from "../api/client";

export type SourceZoneId = "household" | "devices" | "ai_agents" | "api_mcp" | "guests" | "external";
export type DestZoneId = "smart_home" | "cameras" | "climate" | "services" | "ai_tools" | "system";

export interface ZoneMeta<T extends string> {
    id: T;
    label: string;
    shortLabel: string;
    subtitle: string;
    accentClass: string;
    dotColor: string;
}

export const SOURCE_ZONES: ZoneMeta<SourceZoneId>[] = [
    {
        id: "household",
        label: "Household",
        shortLabel: "Household",
        subtitle: "Family accounts & roles",
        accentClass: "text-[var(--status-ok)] bg-[var(--status-ok-bg)] border-[var(--status-ok)]/30",
        dotColor: "var(--status-ok)",
    },
    {
        id: "devices",
        label: "Trusted Devices",
        shortLabel: "Devices",
        subtitle: "Paired phones & tablets",
        accentClass: "text-[var(--status-info)] bg-[var(--status-info-bg)] border-[var(--status-info)]/30",
        dotColor: "var(--status-info)",
    },
    {
        id: "ai_agents",
        label: "AI & Agents",
        shortLabel: "AI Agents",
        subtitle: "Sentinel AI, Ollama, Claude, GPT, Gemini",
        accentClass: "text-[var(--chart-4)] bg-[var(--bg-subtle)] border-[var(--chart-4)]/35",
        dotColor: "var(--chart-4)",
    },
    {
        id: "api_mcp",
        label: "API & MCP",
        shortLabel: "API / MCP",
        subtitle: "External agents & bearer tokens",
        accentClass: "text-[var(--status-warn)] bg-[var(--status-warn-bg)] border-[var(--status-warn)]/30",
        dotColor: "var(--status-warn)",
    },
    {
        id: "guests",
        label: "Guests",
        shortLabel: "Guests",
        subtitle: "Guest roles & visitor passes",
        accentClass: "text-[var(--accent)] bg-[var(--accent-soft)] border-[var(--accent)]/30",
        dotColor: "var(--accent)",
    },
    {
        id: "external",
        label: "External / WAN",
        shortLabel: "External",
        subtitle: "Remote non-LAN connections",
        accentClass: "text-[var(--status-err)] bg-[var(--status-err-bg)] border-[var(--status-err)]/30",
        dotColor: "var(--status-err)",
    },
];

export const DEST_ZONES: ZoneMeta<DestZoneId>[] = [
    {
        id: "smart_home",
        label: "Smart Home",
        shortLabel: "Smart Home",
        subtitle: "Lights, sound machines, plugs & rooms",
        accentClass: "text-[var(--status-warn)]",
        dotColor: "var(--status-warn)",
    },
    {
        id: "cameras",
        label: "Cameras & Security",
        shortLabel: "Cameras",
        subtitle: "Live feeds, clips & doorbells",
        accentClass: "text-[var(--status-info)]",
        dotColor: "var(--status-info)",
    },
    {
        id: "climate",
        label: "Climate & Sensors",
        shortLabel: "Climate",
        subtitle: "Thermostats & room sensors",
        accentClass: "text-[var(--accent)]",
        dotColor: "var(--accent)",
    },
    {
        id: "services",
        label: "Self-Hosted Services",
        shortLabel: "Services",
        subtitle: "Launcher apps & Nginx SSO",
        accentClass: "text-[var(--status-ok)]",
        dotColor: "var(--status-ok)",
    },
    {
        id: "ai_tools",
        label: "AI Tools & Actions",
        shortLabel: "AI Tools",
        subtitle: "Tool calls & risk tiers",
        accentClass: "text-[var(--chart-4)]",
        dotColor: "var(--chart-4)",
    },
    {
        id: "system",
        label: "System & Automations",
        shortLabel: "System",
        subtitle: "Automations, admin & network",
        accentClass: "text-[var(--status-err)]",
        dotColor: "var(--status-err)",
    },
];

export const AI_AGENT_SUBJECT_OPTIONS = [
    { id: "*", label: "All AI Agents & Models" },
    { id: "cloud_llm", label: "Cloud LLMs Only (OpenAI / Claude / Gemini)" },
    { id: "local_only", label: "Local AI Only (Deterministic + Ollama)" },
    { id: "local", label: "Sentinel Local Deterministic" },
    { id: "ollama", label: "Local Ollama Models" },
    { id: "openai", label: "OpenAI (GPT)" },
    { id: "anthropic", label: "Anthropic (Claude)" },
    { id: "gemini", label: "Google (Gemini)" },
    { id: "mcp", label: "External MCP Agents (Claude Code / Cursor)" },
];

export const AI_PROVIDER_FILTER_PILLS = [
    { id: "local", label: "Local" },
    { id: "ollama", label: "Ollama" },
    { id: "openai", label: "OpenAI" },
    { id: "anthropic", label: "Claude" },
    { id: "gemini", label: "Gemini" },
    { id: "mcp", label: "MCP" },
    { id: "cloud_llm", label: "All Cloud LLMs" },
];

export const AI_TOOL_CATALOG: Array<{
    id: string;
    label: string;
    tier: "wildcard" | "read_only" | "safe_reversible_mutation" | "guarded_high_impact";
}> = [
    { id: "*", label: "All AI Tools (*)", tier: "wildcard" },
    { id: "control_*", label: "All Control Tools (control_*)", tier: "wildcard" },
    { id: "create_*", label: "All Creation Tools (create_*)", tier: "wildcard" },
    { id: "search_*", label: "All Search Tools (search_*)", tier: "wildcard" },
    { id: "set_thermostat", label: "set_thermostat · Climate Control", tier: "safe_reversible_mutation" },
    { id: "control_lights", label: "control_lights · Lights & Rooms", tier: "safe_reversible_mutation" },
    { id: "control_hatch", label: "control_hatch · Sound Machine", tier: "safe_reversible_mutation" },
    {
        id: "control_appliance",
        label: "control_appliance · Plugs & Appliances",
        tier: "safe_reversible_mutation",
    },
    { id: "activate_hue_scene", label: "activate_hue_scene · Room Scenes", tier: "safe_reversible_mutation" },
    {
        id: "activate_unified_scene",
        label: "activate_unified_scene · Unified Scenes",
        tier: "safe_reversible_mutation",
    },
    {
        id: "snooze_camera_alerts",
        label: "snooze_camera_alerts · Snooze Cameras",
        tier: "safe_reversible_mutation",
    },
    {
        id: "add_family_member",
        label: "add_family_member · Add Family Profile",
        tier: "safe_reversible_mutation",
    },
    {
        id: "assign_device_to_member",
        label: "assign_device_to_member · Assign Owners",
        tier: "safe_reversible_mutation",
    },
    {
        id: "send_doorbell_message",
        label: "send_doorbell_message · Doorbell LCD",
        tier: "guarded_high_impact",
    },
    {
        id: "toggle_automation",
        label: "toggle_automation · Enable/Disable Automations",
        tier: "guarded_high_impact",
    },
    {
        id: "create_automation_recipe",
        label: "create_automation_recipe · Create Automation",
        tier: "guarded_high_impact",
    },
    {
        id: "send_household_push",
        label: "send_household_push · Household Push Alert",
        tier: "guarded_high_impact",
    },
    {
        id: "create_guest_wifi_pass",
        label: "create_guest_wifi_pass · Guest Wi-Fi Pass",
        tier: "guarded_high_impact",
    },
    {
        id: "control_device_display",
        label: "control_device_display · Device Display",
        tier: "guarded_high_impact",
    },
    { id: "search_camera_events", label: "search_camera_events · Camera Timeline", tier: "read_only" },
    { id: "analyze_camera_live", label: "analyze_camera_live · Live Camera Vision", tier: "read_only" },
    { id: "get_climate_status", label: "get_climate_status · Climate & Sensors", tier: "read_only" },
    { id: "get_network_status", label: "get_network_status · Local Network", tier: "read_only" },
    { id: "get_guest_wifi", label: "get_guest_wifi · Guest Wi-Fi Credentials", tier: "read_only" },
    { id: "get_security_posture", label: "get_security_posture · Security Posture", tier: "read_only" },
    { id: "list_devices", label: "list_devices · Device Inventory", tier: "read_only" },
    { id: "list_household_members", label: "list_household_members · Family Directory", tier: "read_only" },
];

export const WEEKDAY_PILLS = [
    { day: 0, short: "Su" },
    { day: 1, short: "Mo" },
    { day: 2, short: "Tu" },
    { day: 3, short: "We" },
    { day: 4, short: "Th" },
    { day: 5, short: "Fr" },
    { day: 6, short: "Sa" },
];

export interface FirewallBlueprint {
    id: string;
    category: "ai" | "household" | "services";
    title: string;
    subtitle: string;
    badge: string;
    preset: Partial<CreatePolicyInput>;
}

export const FIREWALL_BLUEPRINTS: FirewallBlueprint[] = [
    {
        id: "ai-block-cloud-cameras",
        category: "ai",
        title: "Block Cloud LLMs from Cameras",
        subtitle: "Keep camera snapshots & events strictly on Local / Ollama models",
        badge: "AI Privacy",
        preset: {
            name: "Block Cloud LLMs from Cameras",
            description: "Prevents OpenAI, Claude, and Gemini from accessing camera snapshots or timelines.",
            priority: 10,
            effect: "deny",
            subject_type: "ai_agent",
            subject_id: "cloud_llm",
            target_type: "resource_kind",
            target_id: "camera",
            actions: ["*"],
            conditions: {
                source_zone: "ai_agents",
                dest_zone: "cameras",
                log_matches: true,
            },
        },
    },
    {
        id: "ai-approve-thermostat",
        category: "ai",
        title: "Require Approval for AI Climate Changes",
        subtitle: "Any AI thermostat change requires 1-tap human approval + audit log",
        badge: "AI Safety",
        preset: {
            name: "Require Approval for AI Thermostat Changes",
            description: "Forces explicit human confirmation before any AI agent changes HVAC temperature.",
            priority: 15,
            effect: "require_approval",
            subject_type: "ai_agent",
            subject_id: "*",
            target_type: "ai_tool",
            target_id: "set_thermostat",
            actions: ["control"],
            conditions: {
                source_zone: "ai_agents",
                dest_zone: "climate",
                log_matches: true,
            },
        },
    },
    {
        id: "ai-night-curfew",
        category: "ai",
        title: "AI Overnight Mutation Curfew",
        subtitle: "Require human approval for AI device controls between 10 PM and 6 AM",
        badge: "Schedule",
        preset: {
            name: "AI Overnight Mutation Curfew (22:00–06:00)",
            description: "Guards against unexpected AI mutations while the family is asleep.",
            priority: 12,
            effect: "require_approval",
            subject_type: "ai_agent",
            subject_id: "*",
            target_type: "ai_risk",
            target_id: "safe_reversible_mutation",
            actions: ["control"],
            conditions: {
                source_zone: "ai_agents",
                dest_zone: "ai_tools",
                time_window: { start_hhmm: "22:00", end_hhmm: "06:00", days: [0, 1, 2, 3, 4, 5, 6] },
                log_matches: true,
            },
        },
    },
    {
        id: "mcp-rate-limit",
        category: "ai",
        title: "Rate-Limit External MCP / API Agents",
        subtitle: "Audit all external MCP calls and cap bursts at 30 tool calls/hour",
        badge: "MCP / API",
        preset: {
            name: "Audit & Rate-Limit External MCP Agents",
            description:
                "Caps external coding/automation agents at 30 calls per hour with full audit logging.",
            priority: 25,
            effect: "audit",
            subject_type: "ai_agent",
            subject_id: "mcp",
            target_type: "ai_tool",
            target_id: "*",
            actions: ["*"],
            conditions: {
                source_zone: "api_mcp",
                dest_zone: "ai_tools",
                max_calls_per_hour: 30,
                log_matches: true,
            },
        },
    },
    {
        id: "ai-block-high-impact-cloud",
        category: "ai",
        title: "Block Cloud LLMs from High-Impact Tools",
        subtitle: "Stop cloud AI from toggling automations, sending pushes, or creating passes",
        badge: "Zero Trust",
        preset: {
            name: "Block Cloud LLMs from High-Impact Tools",
            description: "Hard-blocks Cloud LLMs from high-impact household mutations.",
            priority: 8,
            effect: "deny",
            subject_type: "ai_agent",
            subject_id: "cloud_llm",
            target_type: "ai_risk",
            target_id: "guarded_high_impact",
            actions: ["*"],
            conditions: {
                source_zone: "ai_agents",
                dest_zone: "system",
                log_matches: true,
            },
        },
    },
    {
        id: "phone-service-allow",
        category: "services",
        title: "Phone → Self-Hosted Service Allowlist",
        subtitle: "Allow one specific paired phone through Sentinel Forward-Auth SSO",
        badge: "SSO Gate",
        preset: {
            name: "Allow Service for Specific Phone",
            priority: 20,
            effect: "allow",
            subject_type: "device",
            target_type: "service",
            actions: ["access"],
            conditions: {
                source_zone: "devices",
                dest_zone: "services",
                require_approved_device: true,
            },
        },
    },
    {
        id: "phone-cameras-view",
        category: "household",
        title: "Family Phone → Cameras View-Only (LAN)",
        subtitle: "View live feeds on home Wi-Fi/Tailscale without changing camera settings",
        badge: "Privacy",
        preset: {
            name: "Cameras View-Only (Home Wi-Fi Only)",
            priority: 30,
            effect: "allow",
            subject_type: "device",
            target_type: "resource_kind",
            target_id: "camera",
            actions: ["view"],
            conditions: {
                source_zone: "devices",
                dest_zone: "cameras",
                lan_only: true,
                require_approved_device: true,
            },
        },
    },
    {
        id: "external-deny-services",
        category: "services",
        title: "Block Non-LAN Access to Services",
        subtitle: "Drop external/WAN traffic to all self-hosted services unless allowlisted above",
        badge: "Perimeter",
        preset: {
            name: "Block External / WAN Access to Services",
            description: "Default-deny perimeter rule for remote non-LAN traffic.",
            priority: 90,
            effect: "deny",
            subject_type: "zone",
            subject_id: "external",
            target_type: "service",
            target_id: "*",
            actions: ["access"],
            conditions: {
                source_zone: "external",
                dest_zone: "services",
                log_matches: true,
            },
        },
    },
];

export function classifyPolicySourceZone(
    pol: AccessPolicyRecord,
    roleNameById?: Map<string, string>,
): SourceZoneId {
    const explicit = pol.conditions?.source_zone?.toLowerCase();
    if (
        explicit === "household" ||
        explicit === "devices" ||
        explicit === "ai_agents" ||
        explicit === "api_mcp" ||
        explicit === "guests" ||
        explicit === "external"
    ) {
        return explicit;
    }
    if (pol.subject_type === "ai_agent") {
        return pol.subject_id?.toLowerCase() === "mcp" ? "api_mcp" : "ai_agents";
    }
    if (pol.subject_type === "api_token") return "api_mcp";
    if (pol.subject_type === "device") return "devices";
    if (pol.subject_type === "zone") {
        const z = (pol.subject_id ?? "").toLowerCase();
        if (z === "ai_agents" || z === "api_mcp" || z === "devices" || z === "guests" || z === "external") {
            return z;
        }
        return "household";
    }
    if (pol.subject_type === "role") {
        const rn = (pol.subject_id ? roleNameById?.get(pol.subject_id) : "")?.toLowerCase() ?? "";
        if (rn.includes("guest") || (pol.subject_id ?? "").toLowerCase().includes("guest")) {
            return "guests";
        }
        return "household";
    }
    if (pol.subject_type === "any") {
        return "external";
    }
    return "household";
}

export function classifyPolicyDestZone(
    pol: AccessPolicyRecord,
    resourceKindById?: Map<string, string>,
): DestZoneId {
    const explicit = pol.conditions?.dest_zone?.toLowerCase();
    if (
        explicit === "smart_home" ||
        explicit === "cameras" ||
        explicit === "climate" ||
        explicit === "services" ||
        explicit === "ai_tools" ||
        explicit === "system"
    ) {
        return explicit;
    }
    if (pol.target_type === "service") return "services";
    if (pol.target_type === "ai_tool") {
        const t = (pol.target_id ?? "").toLowerCase();
        if (t.includes("camera") || t.includes("doorbell")) return "cameras";
        if (t.includes("thermostat") || t.includes("climate")) return "climate";
        if (t.includes("automation") || t.includes("push") || t.includes("guest_wifi")) return "system";
        return "ai_tools";
    }
    if (pol.target_type === "ai_risk") return "ai_tools";
    if (pol.target_type === "automation" || pol.target_type === "section") return "system";
    if (pol.target_type === "resource_kind") {
        const k = (pol.target_id ?? "").toLowerCase();
        if (k.includes("camera") || k.includes("doorbell")) return "cameras";
        if (k.includes("thermostat") || k.includes("sensor")) return "climate";
        if (k.includes("network")) return "system";
        return "smart_home";
    }
    if (pol.target_type === "resource" && pol.target_id) {
        const k = (resourceKindById?.get(pol.target_id) ?? "").toLowerCase();
        if (k.includes("camera") || k.includes("doorbell")) return "cameras";
        if (k.includes("thermostat") || k.includes("sensor")) return "climate";
        if (k.includes("network")) return "system";
        return "smart_home";
    }
    if (pol.target_type === "command") {
        const c = (pol.target_id ?? "").toLowerCase();
        if (c.startsWith("climate.")) return "climate";
        if (c.startsWith("camera.") || c.startsWith("doorbell.")) return "cameras";
        return "smart_home";
    }
    return "smart_home";
}

export function defaultZonePosture(
    src: SourceZoneId,
    dst: DestZoneId,
): { label: string; tone: "ok" | "warn" | "err" | "neutral" } {
    if (src === "household") {
        if (dst === "system") return { label: "Admin", tone: "warn" };
        return { label: "Allow", tone: "ok" };
    }
    if (src === "devices") {
        if (dst === "services") return { label: "Allowlist", tone: "neutral" };
        if (dst === "system") return { label: "Role Gate", tone: "warn" };
        return { label: "Trusted", tone: "ok" };
    }
    if (src === "ai_agents") {
        if (dst === "system") return { label: "Approve", tone: "warn" };
        if (dst === "ai_tools") return { label: "Guarded", tone: "warn" };
        if (dst === "services") return { label: "Block", tone: "err" };
        return { label: "Guarded", tone: "ok" };
    }
    if (src === "api_mcp") {
        if (dst === "system" || dst === "services") return { label: "Scoped", tone: "warn" };
        return { label: "Token", tone: "neutral" };
    }
    if (src === "guests") {
        if (dst === "smart_home") return { label: "Portal", tone: "neutral" };
        return { label: "Block", tone: "err" };
    }
    // external
    return { label: "Block", tone: "err" };
}
