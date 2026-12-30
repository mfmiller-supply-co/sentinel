import { useMemo } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Compass,
    Cpu,
    ExternalLink,
    HardDrive,
    MemoryStick,
    Plus,
    Server,
    Sparkles,
    Thermometer,
    X,
} from "lucide-react";
import { api } from "../api/client";
import { formatShortcutParts, resolveShortcutKey, type ShortcutOverrides } from "../hotkeys/registry";
import { useAiDockStore } from "../store/aiDockStore";
import { KbdChord } from "./ui";

export interface PageAiContext {
    label: string;
    summary: string;
    pinnedModules: string[];
    prompts: string[];
}

export function describePageAiContext(pathname: string): PageAiContext {
    if (pathname === "/" || pathname.startsWith("/workspace")) {
        return {
            label: "Home Workspace",
            summary: "Main household dashboard with widgets, weather, lights, and quick controls",
            pinnedModules: [],
            prompts: [
                "Give me a quick household status summary",
                "What lights are currently on?",
                "Any alerts or maintenance due this week?",
            ],
        };
    }
    if (pathname.startsWith("/lights")) {
        return {
            label: "Lights & Scenes",
            summary: "Smart lighting, Hue/LIFX/Matter rooms, dimmers, and scenes",
            pinnedModules: ["smart_home"],
            prompts: [
                "Which lights are currently on?",
                "Turn off all downstairs lights",
                "Set the living room to a warm evening scene",
            ],
        };
    }
    if (pathname.startsWith("/climate")) {
        return {
            label: "Climate & HVAC",
            summary: "Thermostats, room temperature sensors, humidity, and HVAC runtime",
            pinnedModules: ["smart_home"],
            prompts: [
                "Show temperatures across every room",
                "How much has the HVAC run today?",
                "Check humidity levels around the house",
            ],
        };
    }
    if (pathname.startsWith("/weather") || pathname.startsWith("/radar")) {
        return {
            label: pathname.startsWith("/radar") ? "Live Doppler Radar" : "Weather & Forecast",
            summary: "Local weather forecast, Doppler radar, air quality, and outdoor sensors",
            pinnedModules: [],
            prompts: [
                "Check outdoor sensors and home climate vs outside",
                "Remind me of any weather-sensitive maintenance",
                "Summarize today's home & comfort status",
            ],
        };
    }
    if (pathname.startsWith("/security")) {
        return {
            label: "Cameras & Security",
            summary: "UniFi Protect cameras, smart detections, door/window sensors, and locks",
            pinnedModules: ["security"],
            prompts: [
                "What happened at the front door in the last 24 hours?",
                "Are any doors, windows, or locks open?",
                "Summarize recent camera detections",
            ],
        };
    }
    if (pathname.startsWith("/network")) {
        return {
            label: "Network & UniFi",
            summary: "UniFi gateway, switches, PoE budget, Wi-Fi clients, and WAN health",
            pinnedModules: ["network"],
            prompts: [
                "How is network & WAN health right now?",
                "Which PoE ports or devices are drawing the most power?",
                "Are any critical network devices offline?",
            ],
        };
    }
    if (pathname.startsWith("/runbook")) {
        return {
            label: "Runbook",
            summary:
                "Live NAS-backed Infrastructure Runbook wiki — Sentinel can search, cross-check against live telemetry, and propose updates",
            pinnedModules: [],
            prompts: [
                "Check if any Runbook page is outdated compared to live Telemetry",
                "Summarize our backup & recovery strategy from the Runbook",
                "Look up our VLANs and firewall rules in the Runbook",
            ],
        };
    }
    if (pathname.startsWith("/telemetry")) {
        return {
            label: "Telemetry",
            summary: "Live Prometheus compute hosts, UniFi Wi-Fi 7 & PoE switch metrics, and NUT UPS power",
            pinnedModules: [],
            prompts: [
                "Summarize live host CPU, WAN throughput, and UPS status",
                "Compare live Telemetry specs against our Runbook and flag anything outdated",
                "Which PoE ports or APs have the highest load right now?",
            ],
        };
    }
    if (pathname.startsWith("/house")) {
        return {
            label: "House Operations",
            summary: "Home assets, appliances, electrical panels, manuals, and maintenance binder",
            pinnedModules: ["house"],
            prompts: [
                "What maintenance tasks are due soon?",
                "Search my house manuals for filter sizes",
                "Summarize key house assets and warranties",
            ],
        };
    }
    if (pathname.startsWith("/stats")) {
        return {
            label: "Energy & Stats",
            summary: "HVAC runtime, PoE energy draw, cost estimates, and home analytics",
            pinnedModules: [],
            prompts: [
                "How much are PoE and HVAC costing this month?",
                "Compare today's runtime to this week",
                "Find the biggest energy consumers",
            ],
        };
    }
    if (pathname.startsWith("/automations")) {
        return {
            label: "Automations",
            summary: "Household schedules, triggers, scenes, and automated routines",
            pinnedModules: ["smart_home"],
            prompts: [
                "List my active automations and recent runs",
                "Help me design a bedtime routine",
                "Are any automations failing?",
            ],
        };
    }
    if (pathname.startsWith("/reader")) {
        return {
            label: "News Reader",
            summary: "RSS feeds and unread household news briefings",
            pinnedModules: [],
            prompts: [
                "Summarize my top unread RSS stories",
                "Highlight any important tech or local headlines",
            ],
        };
    }
    const clean = pathname.replace(/^\//, "").split("/")[0] || "Sentinel";
    const label = clean.charAt(0).toUpperCase() + clean.slice(1);
    return {
        label,
        summary: `Sentinel ${label} view (${pathname})`,
        pinnedModules: [],
        prompts: [
            "Give me a household overview",
            "List all sensors and current states",
            "Check if anything needs attention",
        ],
    };
}

function formatGb(bytes: number): string {
    if (!Number.isFinite(bytes) || bytes <= 0) return "0 GB";
    const gb = bytes / 1_073_741_824;
    return gb >= 100 ? `${Math.round(gb)} GB` : `${gb.toFixed(1)} GB`;
}

function formatHostUptime(secs: number | null): string | null {
    if (secs === null || !Number.isFinite(secs) || secs < 60) return null;
    const days = Math.floor(secs / 86400);
    const hours = Math.floor((secs % 86400) / 3600);
    const mins = Math.floor((secs % 3600) / 60);
    if (days > 0) return `${days}d ${hours}h`;
    if (hours > 0) return `${hours}h ${mins}m`;
    return `${mins}m`;
}

function resourceToneClass(pct: number): { bar: string; text: string } {
    if (pct >= 85) return { bar: "bg-[var(--status-err)]", text: "text-[var(--status-err)]" };
    if (pct >= 70) return { bar: "bg-[var(--status-warn)]", text: "text-[var(--status-warn)]" };
    return { bar: "bg-[var(--status-ok)]", text: "text-[var(--text-primary)]" };
}

function HostResourcesFooterStrip() {
    const { data } = useQuery({
        queryKey: ["system-host-resources"],
        queryFn: api.getHostResources,
        refetchInterval: 15_000,
        refetchIntervalInBackground: false,
        staleTime: 10_000,
        retry: false,
    });

    if (!data || (data.ram_total_bytes === 0 && data.storage_total_bytes === 0)) {
        return null;
    }

    const cpuPct = Math.round(data.cpu_used_pct);
    const ramPct = Math.round(data.ram_used_pct);
    const diskPct = Math.round(data.storage_used_pct);
    const cpuTone = resourceToneClass(cpuPct);
    const ramTone = resourceToneClass(ramPct);
    const diskTone = resourceToneClass(diskPct);
    const uptimeLabel = formatHostUptime(data.host_uptime_seconds);

    const tooltipParts = [
        `${data.hostname} (${data.os}/${data.arch})`,
        `CPU ${cpuPct}% (${data.cpu_cores} cores${data.load_avg_1m !== null ? `, load ${data.load_avg_1m.toFixed(2)}` : ""})`,
        data.ram_total_bytes > 0
            ? `RAM ${formatGb(data.ram_used_bytes)} / ${formatGb(data.ram_total_bytes)} (${ramPct}%)`
            : null,
        data.storage_total_bytes > 0
            ? `Storage ${formatGb(data.storage_used_bytes)} / ${formatGb(data.storage_total_bytes)} on ${data.storage_mount} (${diskPct}%)`
            : null,
        data.cpu_temp_c !== null ? `Temp ${Math.round(data.cpu_temp_c)}°C` : null,
        uptimeLabel ? `Up ${uptimeLabel}` : null,
    ].filter(Boolean);

    return (
        <Link
            to="/system"
            title={`${tooltipParts.join(" · ")} — Click for System Diagnostics`}
            aria-label={`Host system resources: CPU ${cpuPct}%, RAM ${ramPct}%, Storage ${diskPct}%`}
            className="hidden h-[24px] shrink-0 items-center gap-2 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-2.5 text-[10.5px] text-[var(--text-muted)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)] lg:inline-flex"
        >
            <span className="hidden max-w-[92px] items-center gap-1 truncate font-medium text-[var(--text-secondary)] 2xl:inline-flex">
                <Server className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                <span className="truncate">{data.hostname}</span>
            </span>
            <span
                className="hidden h-3 w-px bg-[var(--border-subtle)]/75 2xl:inline-block"
                aria-hidden="true"
            />

            {/* CPU */}
            <span className="inline-flex items-center gap-1 font-mono">
                <Cpu className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                <span className={cpuTone.text}>{cpuPct}%</span>
                <span className="hidden h-1 w-4 overflow-hidden rounded-full bg-[var(--border-subtle)]/80 xl:inline-block">
                    <span
                        className={`block h-full rounded-full ${cpuTone.bar}`}
                        style={{ width: `${Math.min(100, Math.max(4, cpuPct))}%` }}
                    />
                </span>
            </span>

            {/* RAM */}
            {data.ram_total_bytes > 0 && (
                <span className="inline-flex items-center gap-1 font-mono">
                    <MemoryStick className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className={ramTone.text}>{ramPct}%</span>
                    <span className="hidden h-1 w-4 overflow-hidden rounded-full bg-[var(--border-subtle)]/80 xl:inline-block">
                        <span
                            className={`block h-full rounded-full ${ramTone.bar}`}
                            style={{ width: `${Math.min(100, Math.max(4, ramPct))}%` }}
                        />
                    </span>
                </span>
            )}

            {/* Storage (xl+ when there's room) */}
            {data.storage_total_bytes > 0 && (
                <span className="hidden items-center gap-1 font-mono xl:inline-flex">
                    <HardDrive className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className={diskTone.text}>{diskPct}%</span>
                    <span className="h-1 w-4 overflow-hidden rounded-full bg-[var(--border-subtle)]/80">
                        <span
                            className={`block h-full rounded-full ${diskTone.bar}`}
                            style={{ width: `${Math.min(100, Math.max(4, diskPct))}%` }}
                        />
                    </span>
                </span>
            )}

            {/* CPU Temp when reported (Linux / Raspberry Pi, xl+) */}
            {data.cpu_temp_c !== null && (
                <span className="hidden items-center gap-0.5 font-mono xl:inline-flex">
                    <Thermometer
                        className={`h-3 w-3 shrink-0 ${
                            data.cpu_temp_c >= 75
                                ? "text-[var(--status-err)]"
                                : data.cpu_temp_c >= 62
                                  ? "text-[var(--status-warn)]"
                                  : "text-[var(--status-info)]"
                        }`}
                    />
                    <span className="text-[var(--text-secondary)]">{Math.round(data.cpu_temp_c)}°C</span>
                </span>
            )}
        </Link>
    );
}

/**
 * Linear-style Fixed Desktop AI Footer bar connected seamlessly to the sidebar via a
 * rounded inner radius. Kept in a lightweight standalone module so the full chat window,
 * rich cards, and QR dependencies only load when the user actually opens Sentinel AI.
 */
export function DesktopAiFooterBar({
    pathname,
    shortcutLabel,
    overrides = {},
    isAssistantRoute,
    connectedToSidebar = false,
    isRightSidebar = false,
    updateReady = false,
    onApplyUpdate,
}: {
    pathname: string;
    shortcutLabel?: string;
    overrides?: ShortcutOverrides;
    isAssistantRoute: boolean;
    connectedToSidebar?: boolean;
    isRightSidebar?: boolean;
    updateReady?: boolean;
    onApplyUpdate?: () => void;
}) {
    const { open, tabs, activeTabId, streamingTabIds, toggleChat, selectTab, openNewTab, closeTab } =
        useAiDockStore();
    const pageCtx = useMemo(() => describePageAiContext(pathname), [pathname]);
    const assistantShortcutParts = useMemo(
        () => formatShortcutParts(resolveShortcutKey("assistant.open", overrides)),
        [overrides],
    );
    const resolvedShortcutLabel = shortcutLabel || assistantShortcutParts.join("");

    return (
        <footer
            aria-label="Desktop AI Chat & Context Footer"
            className={`relative z-20 hidden h-[38px] shrink-0 items-center justify-between gap-2 bg-[var(--bg-surface)]/92 px-3 text-[11.5px] text-[var(--text-secondary)] backdrop-blur-xl select-none md:flex ${
                connectedToSidebar ? "" : "border-t border-[var(--border-subtle)]/80"
            }`}
        >
            {/* Top border starts cleanly at 16px to join the concave SVG inner radius seamlessly */}
            {connectedToSidebar && (
                <span
                    aria-hidden="true"
                    className={`pointer-events-none absolute top-0 h-px bg-[var(--border-subtle)]/80 ${
                        isRightSidebar ? "right-[16px] left-0" : "right-0 left-[16px]"
                    }`}
                />
            )}
            {/* Left: Sentinel AI Toggle + Linear-style Persistent Chat Tabs */}
            <div className="flex min-w-0 flex-1 items-center gap-1 overflow-x-auto no-scrollbar">
                <button
                    type="button"
                    onClick={toggleChat}
                    title={`Toggle Sentinel AI Chat (${resolvedShortcutLabel})`}
                    className={`inline-flex h-[26px] shrink-0 cursor-pointer items-center gap-1.5 rounded-lg border px-2.5 font-semibold transition ${
                        open
                            ? "border-[var(--accent)]/60 bg-[var(--accent-soft)] text-[var(--accent)]"
                            : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 text-[var(--text-primary)] hover:border-[var(--accent)]/50 hover:text-[var(--accent)]"
                    }`}
                >
                    <Sparkles className="h-3 w-3 shrink-0 text-[var(--accent)]" />
                    <span>Sentinel AI</span>
                </button>

                <span
                    className="mx-0.5 h-3.5 w-px shrink-0 bg-[var(--border-subtle)]/75"
                    aria-hidden="true"
                />

                {/* Persistent Multi-Tab Chat Strip */}
                {tabs.map((tab) => {
                    const isActive = open && activeTabId === tab.id;
                    const isStreaming = Boolean(streamingTabIds[tab.id]);
                    return (
                        <div
                            key={tab.id}
                            className={`group flex h-[26px] max-w-[175px] shrink-0 items-center gap-1 rounded-lg border pl-2 pr-1 transition ${
                                isActive
                                    ? "border-[var(--border-strong)] bg-[var(--bg-canvas)] text-[var(--text-primary)] shadow-xs"
                                    : "border-transparent bg-transparent text-[var(--text-muted)] hover:bg-[var(--bg-hover)]/75 hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <button
                                type="button"
                                onClick={() => {
                                    if (isActive) {
                                        toggleChat();
                                    } else {
                                        selectTab(tab.id);
                                    }
                                }}
                                className="flex min-w-0 flex-1 cursor-pointer items-center gap-1.5 text-left"
                            >
                                <span
                                    className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                                        isStreaming
                                            ? "animate-pulse bg-[var(--accent)]"
                                            : isActive
                                              ? "bg-[var(--status-ok)]"
                                              : "bg-[var(--border-strong)]"
                                    }`}
                                />
                                <span className="truncate font-medium">{tab.title}</span>
                            </button>
                            {tabs.length > 1 && (
                                <button
                                    type="button"
                                    onClick={(e) => {
                                        e.stopPropagation();
                                        closeTab(tab.id);
                                    }}
                                    aria-label={`Close ${tab.title}`}
                                    className="flex h-4 w-4 shrink-0 cursor-pointer items-center justify-center rounded opacity-0 transition hover:bg-[var(--bg-subtle)] group-hover:opacity-100"
                                >
                                    <X className="h-2.5 w-2.5" />
                                </button>
                            )}
                        </div>
                    );
                })}

                <button
                    type="button"
                    onClick={() => openNewTab()}
                    title="New AI chat tab"
                    aria-label="New AI chat tab"
                    className="flex h-[26px] w-[26px] shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                >
                    <Plus className="h-3.5 w-3.5" />
                </button>
            </div>

            {/* Right: Host System Resources (when room) + Update Indicator + Live Page Context + Full Page Shortcut */}
            <div className="flex shrink-0 items-center gap-2">
                <HostResourcesFooterStrip />

                {updateReady && onApplyUpdate && (
                    <button
                        type="button"
                        onClick={onApplyUpdate}
                        title="A new Sentinel update is ready — click to reload"
                        className="inline-flex h-[24px] shrink-0 cursor-pointer items-center gap-1.5 rounded-full border border-[var(--accent)]/45 bg-[var(--accent-soft)]/80 px-2.5 text-[11px] font-semibold text-[var(--accent)] transition hover:bg-[var(--accent)] hover:text-[var(--accent-fg)]"
                    >
                        <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-current" />
                        <span>Update ready</span>
                    </button>
                )}

                <button
                    type="button"
                    onClick={toggleChat}
                    title={`Sentinel AI draws context from ${pageCtx.label}`}
                    className="inline-flex h-[24px] cursor-pointer items-center gap-1.5 rounded-full border border-[var(--border-subtle)]/70 bg-[var(--bg-canvas)]/55 px-2.5 text-[11px] text-[var(--text-muted)] transition hover:border-[var(--accent)]/45 hover:text-[var(--text-primary)]"
                >
                    <Compass className="h-3 w-3 text-[var(--accent)]" />
                    <span className="max-w-[140px] truncate">{pageCtx.label}</span>
                </button>

                {!isAssistantRoute && (
                    <Link
                        to="/assistant"
                        title="Open full-page AI studio"
                        className="inline-flex h-[24px] items-center gap-1 rounded-md px-1.5 text-[11px] text-[var(--text-muted)] transition hover:bg-[var(--bg-hover)] hover:text-[var(--text-primary)]"
                    >
                        <ExternalLink className="h-3 w-3" />
                        <span className="hidden lg:inline">Full page</span>
                    </Link>
                )}

                <KbdChord keys={assistantShortcutParts} size="xs" className="hidden xl:inline-flex" />
            </div>
        </footer>
    );
}
