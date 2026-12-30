import { createContext, useCallback, useContext, useMemo, useState, type ReactNode } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { setCsrfToken } from "../api/http";
import { shellApi } from "../api/shellApi";
import type {
    AuthSessionInfo,
    PermissionScope,
    RoleBadgeColor,
    RoleSectionKey,
    UpdateUserProfileRequest,
} from "../api/typesCore";
import { toast } from "../store/toastStore";

export const ROLE_SCOPE_CATALOG: ReadonlyArray<{
    id: PermissionScope;
    label: string;
    description: string;
}> = [
    {
        id: "observe",
        label: "Observe",
        description: "View rooms, device states, weather, and house manuals.",
    },
    {
        id: "control",
        label: "Control",
        description: "Toggle lights, adjust thermostats, control appliances, and update house records.",
    },
    {
        id: "security",
        label: "Security",
        description: "Watch live cameras, review timeline clips, and use doorbell screens & intercom.",
    },
    {
        id: "admin",
        label: "Admin",
        description: "Full access: manage users, roles, integrations, automations, network, and backups.",
    },
];

export const ROLE_SECTION_CATALOG: ReadonlyArray<{
    id: RoleSectionKey;
    label: string;
    description: string;
    recommendedScope: PermissionScope;
}> = [
    {
        id: "home",
        label: "Home",
        description: "Personal launcher, quick scenes, and overview dashboard",
        recommendedScope: "observe",
    },
    {
        id: "cameras",
        label: "Cameras",
        description: "Live camera feeds, package cam, and recorded timeline",
        recommendedScope: "security",
    },
    {
        id: "doorbell_messages",
        label: "Doorbell Messages & Intercom",
        description: "Change doorbell LCD screen messages and speak through intercom",
        recommendedScope: "security",
    },
    {
        id: "climate",
        label: "Climate",
        description: "Thermostats, temperature schedules, and air quality",
        recommendedScope: "control",
    },
    {
        id: "lights",
        label: "Lights",
        description: "Room dimmers, color controls, and lighting scenes",
        recommendedScope: "control",
    },
    {
        id: "appliances",
        label: "Devices",
        description: "Air purifiers, smart plugs, and connected appliances",
        recommendedScope: "control",
    },
    {
        id: "automations",
        label: "Automations",
        description: "View and manage smart home schedules and rules",
        recommendedScope: "admin",
    },
    {
        id: "house",
        label: "House Registry & Manuals",
        description: "Equipment inventory, electrical panel, and PDF manuals vault",
        recommendedScope: "observe",
    },
    {
        id: "network",
        label: "Network & Guest Wi-Fi",
        description: "Network topology, connected clients, and Guest Wi-Fi QR",
        recommendedScope: "admin",
    },
    {
        id: "homekit",
        label: "Apple Home",
        description: "HomeKit bridge pairing and published accessories",
        recommendedScope: "admin",
    },
    {
        id: "system",
        label: "People & Settings",
        description: "Household members, roles, backups, integrations, and diagnostics",
        recommendedScope: "admin",
    },
    {
        id: "themes",
        label: "Appearance & Themes",
        description: "Switch color themes and display density",
        recommendedScope: "observe",
    },
];

export function roleColorToBadgeTone(color?: string | null): "accent" | "ok" | "info" | "warn" | "neutral" {
    switch (color) {
        case "accent":
        case "ok":
        case "info":
        case "warn":
        case "neutral":
            return color;
        default:
            return "neutral";
    }
}

export function routeRequirement(pathname: string): {
    section: RoleSectionKey;
    scope?: PermissionScope;
    label: string;
} {
    const p = pathname === "/" ? "/" : pathname.replace(/\/+$/, "");
    if (
        p === "/" ||
        p === "/apps" ||
        p === "/reader" ||
        p === "/overview" ||
        p.startsWith("/stats") ||
        p.startsWith("/assistant")
    ) {
        return { section: "home", scope: "observe", label: "Home" };
    }
    if (p.startsWith("/security")) {
        return { section: "cameras", scope: "security", label: "Cameras" };
    }
    if (p.startsWith("/climate")) {
        return { section: "climate", scope: "observe", label: "Climate" };
    }
    if (p.startsWith("/lights")) {
        return { section: "lights", scope: "observe", label: "Lights" };
    }
    if (p.startsWith("/appliances")) {
        return { section: "appliances", scope: "observe", label: "Devices" };
    }
    if (p.startsWith("/automations")) {
        return { section: "automations", scope: "observe", label: "Automations" };
    }
    if (p.startsWith("/house")) {
        return { section: "house", scope: "observe", label: "House Registry & Manuals" };
    }
    if (p.startsWith("/runbook")) {
        return { section: "house", scope: "observe", label: "Infrastructure Runbook" };
    }
    if (p.startsWith("/telemetry")) {
        return { section: "network", scope: "observe", label: "Telemetry" };
    }
    if (p.startsWith("/network")) {
        return { section: "network", scope: "observe", label: "Network" };
    }
    if (p.startsWith("/homekit")) {
        return { section: "homekit", scope: "observe", label: "Apple Home" };
    }
    if (p.startsWith("/themes")) {
        return { section: "themes", scope: "observe", label: "Appearance" };
    }
    if (
        p.startsWith("/system") ||
        p.startsWith("/integrations") ||
        p.startsWith("/trust") ||
        p.startsWith("/ai-api") ||
        p.startsWith("/runtime") ||
        p.startsWith("/activity") ||
        p.startsWith("/resources") ||
        p.startsWith("/spaces") ||
        p.startsWith("/lab")
    ) {
        return { section: "system", scope: "admin", label: "People & Settings" };
    }
    return { section: "home", scope: "observe", label: "Home" };
}

export interface SessionContextValue {
    session: AuthSessionInfo;
    isAdmin: boolean;
    isImpersonating: boolean;
    canImpersonate: boolean;
    isSwitchingRole: boolean;
    hasScope: (scope: PermissionScope) => boolean;
    canAccessSection: (section: RoleSectionKey | string) => boolean;
    canAccessPath: (pathname: string) => boolean;
    impersonateRole: (roleId: string | null) => Promise<void>;
    updateMyProfile: (payload: UpdateUserProfileRequest) => Promise<void>;
    applySessionUpdate: (next: AuthSessionInfo) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({
    session,
    onSessionChange,
    children,
}: {
    session: AuthSessionInfo;
    onSessionChange: (next: AuthSessionInfo) => void;
    children: ReactNode;
}) {
    const queryClient = useQueryClient();
    const [isSwitchingRole, setIsSwitchingRole] = useState(false);

    const applySessionUpdate = useCallback(
        (next: AuthSessionInfo) => {
            setCsrfToken(next.csrf_token);
            onSessionChange(next);
            queryClient.setQueryData(["auth-status"], {
                setup_required: false,
                authenticated: true,
                session: next,
            });
        },
        [onSessionChange, queryClient],
    );

    const hasScope = useCallback(
        (scope: PermissionScope) => {
            const scopes = session.scopes ?? [];
            return scopes.includes("admin") || scopes.includes(scope);
        },
        [session.scopes],
    );

    const isAdmin = useMemo(() => hasScope("admin"), [hasScope]);
    const isImpersonating = Boolean(session.impersonating_role_id);
    const canImpersonate = Boolean(session.can_impersonate);

    const canAccessSection = useCallback(
        (section: RoleSectionKey | string) => {
            if (isAdmin) return true;
            const allowed = session.allowed_sections ?? [];
            return allowed.includes(section);
        },
        [isAdmin, session.allowed_sections],
    );

    const canAccessPath = useCallback(
        (pathname: string) => {
            if (isAdmin) return true;
            const req = routeRequirement(pathname);
            if (!canAccessSection(req.section)) return false;
            if (req.scope && !hasScope(req.scope)) return false;
            return true;
        },
        [canAccessSection, hasScope, isAdmin],
    );

    const impersonateRole = useCallback(
        async (roleId: string | null) => {
            setIsSwitchingRole(true);
            try {
                const updated = await shellApi.impersonateRole(roleId);
                applySessionUpdate(updated);
                await queryClient.invalidateQueries({
                    predicate: (q) => q.queryKey[0] !== "auth-status",
                });
                if (updated.impersonating_role_name) {
                    toast.info(`Inspecting Sentinel as ${updated.impersonating_role_name}`);
                } else {
                    toast.ok(`Returned to ${updated.real_role_name} view`);
                }
            } catch (err) {
                toast.err(err instanceof Error ? err.message : "Could not switch role inspection");
            } finally {
                setIsSwitchingRole(false);
            }
        },
        [applySessionUpdate, queryClient],
    );

    const updateMyProfile = useCallback(
        async (payload: UpdateUserProfileRequest) => {
            const updated = await shellApi.updateMyProfile(payload);
            applySessionUpdate(updated);
            await queryClient.invalidateQueries({ queryKey: ["users"] });
            toast.ok("Profile updated");
        },
        [applySessionUpdate, queryClient],
    );

    const value = useMemo<SessionContextValue>(
        () => ({
            session,
            isAdmin,
            isImpersonating,
            canImpersonate,
            isSwitchingRole,
            hasScope,
            canAccessSection,
            canAccessPath,
            impersonateRole,
            updateMyProfile,
            applySessionUpdate,
        }),
        [
            session,
            isAdmin,
            isImpersonating,
            canImpersonate,
            isSwitchingRole,
            hasScope,
            canAccessSection,
            canAccessPath,
            impersonateRole,
            updateMyProfile,
            applySessionUpdate,
        ],
    );

    return <SessionContext.Provider value={value}>{children}</SessionContext.Provider>;
}

export function useSession(): SessionContextValue {
    const ctx = useContext(SessionContext);
    if (!ctx) {
        throw new Error("useSession must be used inside SessionProvider");
    }
    return ctx;
}

export function useOptionalSession(): SessionContextValue | null {
    return useContext(SessionContext);
}

export const ROLE_BADGE_COLORS: ReadonlyArray<{
    id: RoleBadgeColor;
    label: string;
    swatch: string;
}> = [
    { id: "accent", label: "Accent", swatch: "var(--accent)" },
    { id: "ok", label: "Green", swatch: "var(--status-ok)" },
    { id: "info", label: "Blue", swatch: "var(--status-info)" },
    { id: "warn", label: "Amber", swatch: "var(--status-warn)" },
    { id: "neutral", label: "Neutral", swatch: "var(--text-muted)" },
];
