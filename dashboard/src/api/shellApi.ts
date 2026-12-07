import { apiFetch } from "./http";
import type {
    AuthSessionInfo,
    AuthStatusResponse,
    IntegrationInstance,
    RoleSummary,
    UpdateUserProfileRequest,
} from "./typesCore";
import type { CustomThemeRecord, FeedSubscription, NotificationCenterFeed, Workspace } from "./typesDomain";

/**
 * Minimal subset of Sentinel REST endpoints required during initial shell boot.
 * Keeping these decoupled from `endpointsCore` / `endpointsDomain` prevents the
 * full 150+ endpoint catalog from entering the cold-load entry chunk.
 */
export const shellApi = {
    authStatus: () => apiFetch<AuthStatusResponse>("/api/v1/auth/status"),
    authLogout: () => apiFetch<void>("/api/v1/auth/logout", { method: "POST" }),
    impersonateRole: (roleId: string | null) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/impersonate", {
            method: "POST",
            body: JSON.stringify({ role_id: roleId }),
        }),
    updateMyProfile: (payload: UpdateUserProfileRequest) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/me", {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    listRoles: () => apiFetch<RoleSummary[]>("/api/v1/roles"),
    listIntegrations: () => apiFetch<IntegrationInstance[]>("/api/v1/integrations"),
    listWorkspaces: () => apiFetch<Workspace[]>("/api/v1/workspaces"),
    listFeeds: () => apiFetch<FeedSubscription[]>("/api/v1/feeds"),
    listNotifications: (limit = 60) =>
        apiFetch<NotificationCenterFeed>(`/api/v1/notifications?limit=${encodeURIComponent(String(limit))}`),
    getPreference: (key: string) =>
        apiFetch<Record<string, unknown>>(`/api/v1/preferences/${encodeURIComponent(key)}`),
    putPreference: (key: string, value: unknown) =>
        apiFetch<{ key: string; value: unknown }>(`/api/v1/preferences/${encodeURIComponent(key)}`, {
            method: "PUT",
            body: JSON.stringify({ value }),
        }),
    listCustomThemes: () => apiFetch<CustomThemeRecord[]>("/api/v1/themes"),
    upsertCustomTheme: (theme: CustomThemeRecord) =>
        apiFetch<CustomThemeRecord>("/api/v1/themes", {
            method: "POST",
            body: JSON.stringify(theme),
        }),
    deleteCustomTheme: (id: string) =>
        apiFetch<void>(`/api/v1/themes/${encodeURIComponent(id)}`, { method: "DELETE" }),
    listCustomSkins: () => apiFetch<unknown[]>("/api/v1/skins"),
    saveCustomSkin: (skin: unknown) =>
        apiFetch<unknown>("/api/v1/skins", {
            method: "POST",
            body: JSON.stringify(skin),
        }),
    deleteCustomSkin: (id: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/skins/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
};
