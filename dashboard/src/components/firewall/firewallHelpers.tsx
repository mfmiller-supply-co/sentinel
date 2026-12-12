import {
    ArrowDown,
    ArrowRight,
    ArrowUp,
    Clock,
    Copy,
    Eye,
    Gauge,
    Laptop,
    Smartphone,
    Tablet,
    Trash2,
} from "lucide-react";
import type {
    AccessPolicyRecord,
    AccessTokenSummary,
    AutomationDefinition,
    CreatePolicyInput,
    LauncherApp,
    LinkedDeviceSummary,
    PolicyEffect,
    PolicySubjectType,
    PolicyTargetType,
    Resource,
    RoleSummary,
    Space,
    UserAccountSummary,
} from "../../api/client";
import {
    AI_AGENT_SUBJECT_OPTIONS,
    DEST_ZONES,
    SOURCE_ZONES,
    classifyPolicyDestZone,
    classifyPolicySourceZone,
    type DestZoneId,
    type SourceZoneId,
} from "../firewallCatalog";
import { Badge, Button, IosSwitch } from "../ui";

export type FirewallTab = "matrix" | "policies" | "ai" | "flows" | "devices" | "simulator";

export function DeviceIcon({ kind }: { kind: string }) {
    const k = kind.toLowerCase();
    if (k.includes("ipad") || k.includes("tablet")) return <Tablet className="h-4 w-4" />;
    if (k.includes("iphone") || k.includes("android") || k.includes("phone")) {
        return <Smartphone className="h-4 w-4" />;
    }
    return <Laptop className="h-4 w-4" />;
}

export function effectLabel(effect: string): string {
    if (effect === "allow") return "ALLOW";
    if (effect === "require_approval") return "APPROVE";
    if (effect === "audit") return "AUDIT";
    return "BLOCK";
}

export function effectBadgeTone(effect: string): "ok" | "err" | "warn" | "info" {
    if (effect === "allow") return "ok";
    if (effect === "require_approval") return "warn";
    if (effect === "audit") return "info";
    return "err";
}

export function deriveParentDomain(): string {
    if (typeof window === "undefined") return "home.example";
    const parts = window.location.hostname.split(".");
    if (parts.length >= 2 && !/^\d+$/.test(parts[parts.length - 1] ?? "")) {
        return parts.slice(-2).join(".");
    }
    return window.location.hostname || "home.example";
}

export function buildNginxForwardAuthSnippet(
    serviceName: string,
    serviceUrl: string,
    serviceId: string,
): string {
    const parentDomain = deriveParentDomain();
    let host = `service.${parentDomain}`;
    try {
        host = new URL(serviceUrl).host || host;
    } catch {
        // keep default placeholder
    }
    const sentinelOrigin =
        typeof window !== "undefined" ? window.location.origin : `https://sentinel.${parentDomain}`;
    return `# ${serviceName} — Protected by Sentinel Layer-7 Policy Firewall & SSO
server {
    listen 443 ssl;
    http2 on;
    server_name ${host};

    # Internal Forward-Auth subrequest to Sentinel
    location = /_sentinel_auth {
        internal;
        proxy_pass http://127.0.0.1:8443/api/v1/auth/forward-auth?service=${serviceId};
        proxy_pass_request_body off;
        proxy_set_header Content-Length "";
        proxy_set_header X-Forwarded-Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Cookie $http_cookie;
    }

    error_page 401 = @sentinel_login;
    error_page 403 = @sentinel_denied;

    location @sentinel_login {
        return 302 ${sentinelOrigin}/?redirect=$scheme://$http_host$request_uri;
    }

    location @sentinel_denied {
        return 302 ${sentinelOrigin}/access-denied?service=${encodeURIComponent(serviceName)}&service_id=${encodeURIComponent(serviceId)};
    }

    location / {
        auth_request /_sentinel_auth;
        auth_request_set $sentinel_user $upstream_http_x_sentinel_user;
        auth_request_set $sentinel_role $upstream_http_x_sentinel_role;
        proxy_set_header X-Sentinel-User $sentinel_user;
        proxy_set_header X-Sentinel-Role $sentinel_role;
        proxy_pass http://127.0.0.1:YOUR_SERVICE_PORT;
    }
}`;
}

export function defaultPresetForZonePair(src: SourceZoneId, dst: DestZoneId): Partial<CreatePolicyInput> {
    const srcMeta = SOURCE_ZONES.find((z) => z.id === src);
    const dstMeta = DEST_ZONES.find((z) => z.id === dst);
    const subjectMap: Record<SourceZoneId, { type: PolicySubjectType; id: string }> = {
        household: { type: "zone", id: "household" },
        devices: { type: "device", id: "" },
        ai_agents: { type: "ai_agent", id: "*" },
        api_mcp: { type: "ai_agent", id: "mcp" },
        guests: { type: "zone", id: "guests" },
        external: { type: "zone", id: "external" },
    };
    const targetMap: Record<DestZoneId, { type: PolicyTargetType; id: string; actions: string[] }> = {
        smart_home: { type: "resource_kind", id: "light", actions: ["control"] },
        cameras: { type: "resource_kind", id: "camera", actions: ["view"] },
        climate: { type: "resource_kind", id: "thermostat", actions: ["control"] },
        services: { type: "service", id: "*", actions: ["access"] },
        ai_tools: { type: "ai_tool", id: "*", actions: ["*"] },
        system: { type: "ai_risk", id: "guarded_high_impact", actions: ["*"] },
    };
    const sub = subjectMap[src];
    const tgt = targetMap[dst];
    const defaultEffect: PolicyEffect =
        src === "external" || src === "guests"
            ? "deny"
            : src === "ai_agents" && (dst === "climate" || dst === "system" || dst === "cameras")
              ? "require_approval"
              : "allow";

    return {
        name: `${srcMeta?.shortLabel ?? src} → ${dstMeta?.shortLabel ?? dst}`,
        priority: 30,
        effect: defaultEffect,
        subject_type: sub.type,
        subject_id: sub.id || null,
        target_type: tgt.type,
        target_id: tgt.id || null,
        actions: tgt.actions,
        conditions: {
            source_zone: src,
            dest_zone: dst,
            lan_only: src === "devices" || src === "guests",
            require_approved_device: src === "devices",
            log_matches: src === "ai_agents" || src === "api_mcp" || defaultEffect !== "allow",
        },
    };
}

export interface PolicyLookupMaps {
    userMap: Map<string, UserAccountSummary>;
    roleMap: Map<string, RoleSummary>;
    roleNameMap: Map<string, string>;
    deviceMap: Map<string, LinkedDeviceSummary>;
    tokenMap: Map<string, AccessTokenSummary>;
    spaceMap: Map<string, Space>;
    resourceMap: Map<string, Resource>;
    resourceKindMap: Map<string, string>;
    appMap: Map<string, LauncherApp>;
    automationMap: Map<string, AutomationDefinition>;
}

export function describePolicySubject(pol: AccessPolicyRecord, maps: PolicyLookupMaps): string {
    if (pol.subject_type === "any") return "Any Source";
    if (pol.subject_type === "ai_agent") {
        const opt = AI_AGENT_SUBJECT_OPTIONS.find((o) => o.id === (pol.subject_id || "*"));
        return opt ? `AI · ${opt.label}` : `AI · ${pol.subject_id || "All"}`;
    }
    if (pol.subject_type === "api_token") {
        if (!pol.subject_id || pol.subject_id === "*") return "Any API / MCP Token";
        const t = maps.tokenMap.get(pol.subject_id);
        return `Token: ${t?.name || pol.subject_id}`;
    }
    if (pol.subject_type === "zone") {
        const z = SOURCE_ZONES.find((s) => s.id === pol.subject_id);
        return `Zone: ${z?.label || pol.subject_id || "*"}`;
    }
    if (pol.subject_type === "user") {
        const u = pol.subject_id ? maps.userMap.get(pol.subject_id) : undefined;
        return `Person: ${u?.display_name || u?.username || pol.subject_id || "?"}`;
    }
    if (pol.subject_type === "role") {
        const r = pol.subject_id ? maps.roleMap.get(pol.subject_id) : undefined;
        return `Role: ${r?.name || pol.subject_id || "?"}`;
    }
    if (pol.subject_type === "device") {
        const d = pol.subject_id ? maps.deviceMap.get(pol.subject_id) : undefined;
        return `Device: ${d?.device_name || pol.subject_id || "?"}`;
    }
    return pol.subject_type;
}

export function describePolicyTarget(pol: AccessPolicyRecord, maps: PolicyLookupMaps): string {
    if (pol.target_type === "all") return "Everything";
    if (pol.target_type === "ai_tool") {
        if (!pol.target_id || pol.target_id === "*") return "All AI Tools";
        return `AI Tool: ${pol.target_id}`;
    }
    if (pol.target_type === "ai_risk") {
        if (pol.target_id === "read_only") return "AI Risk: Read-Only";
        if (pol.target_id === "safe_reversible_mutation") return "AI Risk: Safe Mutations";
        if (pol.target_id === "guarded_high_impact") return "AI Risk: High-Impact";
        return `AI Risk: ${pol.target_id || "*"}`;
    }
    if (pol.target_type === "service") {
        if (!pol.target_id || pol.target_id === "*") return "All Services";
        const app = maps.appMap.get(pol.target_id);
        return `Service: ${app?.name || pol.target_id}`;
    }
    if (pol.target_type === "resource") {
        if (!pol.target_id || pol.target_id === "*") return "All Devices";
        const r = maps.resourceMap.get(pol.target_id);
        return `Device: ${r?.name || pol.target_id}`;
    }
    if (pol.target_type === "space") {
        if (!pol.target_id || pol.target_id === "*") return "All Rooms";
        const sp = maps.spaceMap.get(pol.target_id);
        return `Room: ${sp?.name || pol.target_id}`;
    }
    if (pol.target_type === "automation") {
        if (!pol.target_id || pol.target_id === "*") return "All Automations";
        const au = maps.automationMap.get(pol.target_id);
        return `Automation: ${au?.name || pol.target_id}`;
    }
    if (pol.target_type === "resource_kind") {
        return `Category: ${(pol.target_id || "*").replace(/_/g, " ")}`;
    }
    if (pol.target_type === "command") {
        return `Command: ${pol.target_id || "*"}`;
    }
    return `${pol.target_type}: ${pol.target_id || "*"}`;
}

export interface FirewallPolicyRowProps {
    pol: AccessPolicyRecord;
    idx: number;
    total: number;
    maps: PolicyLookupMaps;
    onToggle: (id: string, enabled: boolean) => void;
    onPriorityChange: (id: string, priority: number) => void;
    onDuplicate: (pol: AccessPolicyRecord) => void;
    onEdit: (pol: AccessPolicyRecord) => void;
    onDelete: (id: string) => void;
}

export function FirewallPolicyRow({
    pol,
    idx,
    total,
    maps,
    onToggle,
    onPriorityChange,
    onDuplicate,
    onEdit,
    onDelete,
}: FirewallPolicyRowProps) {
    const srcZone = SOURCE_ZONES.find((z) => z.id === classifyPolicySourceZone(pol, maps.roleNameMap));
    const dstZone = DEST_ZONES.find((z) => z.id === classifyPolicyDestZone(pol, maps.resourceKindMap));
    return (
        <div
            className={`flex flex-col gap-3 p-3.5 transition lg:flex-row lg:items-center lg:justify-between ${
                pol.enabled ? "" : "opacity-50"
            }`}
        >
            <div className="min-w-0 flex-1 space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                    <span className="rounded-md bg-[var(--bg-subtle)] px-1.5 py-0.5 font-mono text-[10.5px] font-bold text-[var(--text-muted)]">
                        #{pol.priority}
                    </span>
                    <Badge tone={effectBadgeTone(pol.effect)}>{effectLabel(pol.effect)}</Badge>
                    {pol.conditions?.dry_run && <Badge tone="neutral">Shadow / Dry-Run</Badge>}
                    <span className="text-[13.5px] font-semibold text-[var(--text-primary)]">{pol.name}</span>
                </div>

                {/* UniFi Source -> Destination Flow Strip */}
                <div className="flex flex-wrap items-center gap-1.5 text-[11.5px] text-[var(--text-secondary)]">
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 font-medium">
                        <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: srcZone?.dotColor ?? "var(--text-muted)" }}
                        />
                        <span className="truncate">{describePolicySubject(pol, maps)}</span>
                    </span>
                    <ArrowRight className="h-3 w-3 shrink-0 text-[var(--text-muted)]" />
                    <span className="inline-flex items-center gap-1.5 rounded-lg border border-[var(--border-subtle)]/80 bg-[var(--bg-surface)] px-2 py-0.5 font-medium">
                        <span
                            className="h-2 w-2 shrink-0 rounded-full"
                            style={{ backgroundColor: dstZone?.dotColor ?? "var(--text-muted)" }}
                        />
                        <span className="truncate">{describePolicyTarget(pol, maps)}</span>
                    </span>
                    <span className="rounded-lg bg-[var(--bg-subtle)] px-2 py-0.5 font-mono text-[10.5px] text-[var(--text-muted)]">
                        {pol.actions.join(", ")}
                    </span>
                </div>

                {/* Condition Badges */}
                {(pol.conditions?.lan_only ||
                    pol.conditions?.time_window ||
                    pol.conditions?.expires_at ||
                    pol.conditions?.max_calls_per_hour ||
                    pol.conditions?.log_matches ||
                    (pol.conditions?.ai_providers && pol.conditions.ai_providers.length > 0)) && (
                    <div className="flex flex-wrap items-center gap-1.5">
                        {pol.conditions.lan_only && <Badge tone="info">LAN / Tailscale</Badge>}
                        {pol.conditions.time_window && (
                            <Badge tone="neutral">
                                <Clock className="mr-1 inline h-2.5 w-2.5" />
                                {pol.conditions.time_window.start_hhmm}–{pol.conditions.time_window.end_hhmm}
                            </Badge>
                        )}
                        {pol.conditions.max_calls_per_hour && (
                            <Badge tone="warn">
                                <Gauge className="mr-1 inline h-2.5 w-2.5" />
                                Max {pol.conditions.max_calls_per_hour}/hr
                            </Badge>
                        )}
                        {pol.conditions.ai_providers && pol.conditions.ai_providers.length > 0 && (
                            <Badge tone="info">AI: {pol.conditions.ai_providers.join(", ")}</Badge>
                        )}
                        {pol.conditions.log_matches && (
                            <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] px-2 py-0.5 text-[10px] font-medium text-[var(--text-muted)]">
                                <Eye className="h-2.5 w-2.5" />
                                Audit Log
                            </span>
                        )}
                        {pol.conditions.expires_at && (
                            <Badge tone="warn">
                                Until {new Date(pol.conditions.expires_at).toLocaleDateString()}
                            </Badge>
                        )}
                    </div>
                )}
            </div>

            <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                <IosSwitch
                    size="sm"
                    checked={pol.enabled}
                    ariaLabel={`Toggle policy ${pol.name}`}
                    onChange={(next) => onToggle(pol.id, next)}
                />
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={idx === 0}
                    title="Higher priority"
                    onClick={() => onPriorityChange(pol.id, Math.max(1, pol.priority - 10))}
                >
                    <ArrowUp className="h-3.5 w-3.5" />
                </Button>
                <Button
                    size="sm"
                    variant="ghost"
                    disabled={idx >= total - 1}
                    title="Lower priority"
                    onClick={() => onPriorityChange(pol.id, pol.priority + 10)}
                >
                    <ArrowDown className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" variant="ghost" title="Duplicate rule" onClick={() => onDuplicate(pol)}>
                    <Copy className="h-3.5 w-3.5" />
                </Button>
                <Button size="sm" variant="secondary" onClick={() => onEdit(pol)}>
                    Edit
                </Button>
                <Button size="sm" variant="ghost" title="Delete rule" onClick={() => onDelete(pol.id)}>
                    <Trash2 className="h-3.5 w-3.5 text-[var(--status-err)]" />
                </Button>
            </div>
        </div>
    );
}
