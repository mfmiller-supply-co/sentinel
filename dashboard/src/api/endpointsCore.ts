import type { CameraTimelineEvent } from "./houseTypes";
import { apiFetch } from "./http";
import type {
    AccessTokenSummary,
    AuditRecord,
    AuthSessionInfo,
    AuthStatusResponse,
    AutomationDefinition,
    AutomationRun,
    CircuitLoadsResponse,
    CommandDescriptor,
    CommandExecution,
    CommandRequest,
    CompiledAutomationResponse,
    CreatedToken,
    DomainEvent,
    DryRunResult,
    FinishPasskeyLoginRequest,
    FinishPasskeyRegisterRequest,
    HomeKitPairing,
    HomeKitPublished,
    HomeKitStatus,
    HouseholdMemberSummary,
    IntegrationDescriptor,
    IntegrationInstance,
    LinkedDeviceSummary,
    LiveResourceState,
    NasBackupConfigView,
    NasBackupRunResult,
    NasBackupTestResult,
    PasskeyChallengeResponse,
    PasskeySummary,
    PermissionScope,
    ProactiveInsightsResponse,
    PushDispatchReport,
    PushSubscriptionSummary,
    Relationship,
    RelationshipKind,
    Resource,
    RoleSummary,
    RuntimeIntrospection,
    SaveHouseholdMemberRequest,
    SaveNasBackupRequest,
    SaveRoleRequest,
    SecurityPosture,
    Space,
    SpaceKind,
    SubscribePushRequest,
    SystemDiagnostics,
    SystemUpdateStatus,
    TrustState,
    UpdateLinkedDeviceRequest,
    UpdateResourceAssignmentRequest,
    UpdateUserProfileRequest,
    UserAccountSummary,
    HostResourcesSnapshot,
    VapidPublicKeyResponse,
    WatchdogHealRequest,
    WatchdogHealResponse,
    WatchdogStatusResponse,
} from "./typesCore";
import type {
    ArchitectureTopologyDto,
    NetworkClientsResponse,
    SendDeviceCommandRequest,
    SendDeviceCommandResponse,
} from "./typesDomain";
import type {
    DiscoveredGoveeLight,
    DiscoveredLifxBulb,
    NormalizedCropBox,
    VisionEventMatchView,
    VisionReindexReport,
    VisionSampleView,
    VisionStatusResponse,
    VisionSubjectView,
    MatterCommissionJob,
    MatterStatusResponse,
    ParsedMatterQr,
} from "./typesExtended";

export const endpointsCore = {
    authStatus: () => apiFetch<AuthStatusResponse>("/api/v1/auth/status"),
    authSetup: (username: string, password: string) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/setup", {
            method: "POST",
            body: JSON.stringify({ username, password }),
        }),
    authLogin: (username: string, password: string) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/login", {
            method: "POST",
            body: JSON.stringify({ username, password }),
        }),
    authLogout: () => apiFetch<void>("/api/v1/auth/logout", { method: "POST" }),

    // ── PWA Web Push (RFC 8291/8292) & Face ID / WebAuthn Passkeys ──────────
    vapidPublicKey: () => apiFetch<VapidPublicKeyResponse>("/api/v1/pwa/vapid-key"),
    listPushSubscriptions: () => apiFetch<PushSubscriptionSummary[]>("/api/v1/pwa/push/subscriptions"),
    subscribePush: (payload: SubscribePushRequest) =>
        apiFetch<PushSubscriptionSummary>("/api/v1/pwa/push/subscribe", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    unsubscribePush: (endpoint: string) =>
        apiFetch<{ unsubscribed: boolean }>("/api/v1/pwa/push/unsubscribe", {
            method: "POST",
            body: JSON.stringify({ endpoint }),
        }),
    sendTestPush: () => apiFetch<PushDispatchReport>("/api/v1/pwa/push/test", { method: "POST" }),

    listPasskeys: () => apiFetch<PasskeySummary[]>("/api/v1/auth/passkeys"),
    getPasskeyPolicy: () =>
        apiFetch<{ passkey_only: boolean; passkey_count: number }>("/api/v1/auth/passkeys/policy"),
    setPasskeyPolicy: (passkey_only: boolean) =>
        apiFetch<{ passkey_only: boolean; passkey_count: number }>("/api/v1/auth/passkeys/policy", {
            method: "PUT",
            body: JSON.stringify({ passkey_only }),
        }),
    startPasskeyRegister: () =>
        apiFetch<PasskeyChallengeResponse>("/api/v1/auth/passkeys/register/start", {
            method: "POST",
        }),
    finishPasskeyRegister: (payload: FinishPasskeyRegisterRequest) =>
        apiFetch<PasskeySummary>("/api/v1/auth/passkeys/register/finish", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    deletePasskey: (credentialId: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/auth/passkeys/${encodeURIComponent(credentialId)}`, {
            method: "DELETE",
        }),
    startPasskeyLogin: (username?: string) =>
        apiFetch<PasskeyChallengeResponse>("/api/v1/auth/passkey/login/start", {
            method: "POST",
            body: JSON.stringify({ username: username?.trim() || null }),
        }),
    finishPasskeyLogin: (payload: FinishPasskeyLoginRequest) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/passkey/login/finish", {
            method: "POST",
            body: JSON.stringify(payload),
        }),

    listLinkedDevices: (scope: "mine" | "household" = "mine") =>
        apiFetch<LinkedDeviceSummary[]>(
            scope === "household" ? "/api/v1/auth/devices?scope=household" : "/api/v1/auth/devices",
        ),
    updateLinkedDevice: (deviceId: string, payload: UpdateLinkedDeviceRequest) =>
        apiFetch<LinkedDeviceSummary>(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}`, {
            method: "PATCH",
            body: JSON.stringify(payload),
        }),
    sendLinkedDeviceCommand: (deviceId: string, payload: SendDeviceCommandRequest) =>
        apiFetch<SendDeviceCommandResponse>(`/api/v1/auth/devices/${encodeURIComponent(deviceId)}/command`, {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    revokeLinkedDevice: (deviceId: string) =>
        apiFetch<{ device_id: string; revoked: boolean }>(
            `/api/v1/auth/devices/${encodeURIComponent(deviceId)}/revoke`,
            { method: "POST" },
        ),
    deleteLinkedDevice: (deviceId: string) =>
        apiFetch<{ device_id: string; deleted: boolean }>(
            `/api/v1/auth/devices/${encodeURIComponent(deviceId)}`,
            { method: "DELETE" },
        ),

    listResources: () => apiFetch<Resource[]>("/api/v1/resources"),
    getResource: (id: string) => apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}`),
    cameraTimeline: (id: string, startMs: number, endMs: number) =>
        apiFetch<CameraTimelineEvent[]>(
            `/api/v1/resources/${encodeURIComponent(id)}/timeline?start=${Math.floor(startMs)}&end=${Math.floor(endMs)}`,
        ),
    warmCameras: (resource_ids?: string[]) =>
        apiFetch<{ warming: number }>("/api/v1/cameras/warm", {
            method: "POST",
            body: JSON.stringify({ resource_ids: resource_ids ?? [] }),
        }),
    updateResourceTrust: (id: string, trust_state: TrustState) =>
        apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}/trust`, {
            method: "POST",
            body: JSON.stringify({ trust_state }),
        }),

    listSpaces: () => apiFetch<Space[]>("/api/v1/spaces"),
    createSpace: (payload: {
        name: string;
        kind: SpaceKind;
        parent_id?: string | null;
        description?: string | null;
    }) => apiFetch<Space>("/api/v1/spaces", { method: "POST", body: JSON.stringify(payload) }),
    listRelationships: () => apiFetch<Relationship[]>("/api/v1/relationships"),
    createRelationship: (payload: { source_id: string; target_id: string; kind: RelationshipKind }) =>
        apiFetch<Relationship>("/api/v1/relationships", { method: "POST", body: JSON.stringify(payload) }),

    listIntegrationDescriptors: () => apiFetch<IntegrationDescriptor[]>("/api/v1/integrations/descriptors"),
    listIntegrations: () => apiFetch<IntegrationInstance[]>("/api/v1/integrations"),
    createIntegration: (payload: {
        provider_key: string;
        name: string;
        enabled: boolean;
        config: Record<string, unknown>;
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    toggleIntegration: (id: string, enabled: boolean) =>
        apiFetch<{ id: string; enabled: boolean }>(`/api/v1/integrations/${encodeURIComponent(id)}/toggle`, {
            method: "POST",
            body: JSON.stringify({ enabled }),
        }),
    invokeSetupFlow: <T = unknown>(endpoint: string, method: string, payload?: Record<string, unknown>) => {
        const upper = method.toUpperCase();
        return apiFetch<T>(endpoint, {
            method: upper,
            body: upper === "GET" || upper === "HEAD" ? undefined : JSON.stringify(payload ?? {}),
        });
    },
    deleteIntegration: (id: string) =>
        apiFetch<void>(`/api/v1/integrations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    restartIntegration: (id: string) =>
        apiFetch<{ integration_id: string; restarted: boolean }>(
            `/api/v1/runtime/integrations/${encodeURIComponent(id)}/restart`,
            { method: "POST" },
        ),

    listCommands: () => apiFetch<CommandDescriptor[]>("/api/v1/commands"),
    listCommandExecutions: (limit = 50) =>
        apiFetch<CommandExecution[]>(`/api/v1/commands/executions?limit=${limit}`),
    executeCommand: (req: Partial<CommandRequest> & { command_name: string }) =>
        apiFetch<CommandExecution>("/api/v1/commands/execute", {
            method: "POST",
            body: JSON.stringify(req),
        }),
    cancelCommand: (id: string) =>
        apiFetch<{ execution_id: string; cancelled: boolean }>(
            `/api/v1/commands/${encodeURIComponent(id)}/cancel`,
            { method: "POST" },
        ),

    listEvents: (params?: { resource_id?: string; correlation_id?: string; limit?: number }) => {
        const q = new URLSearchParams();
        if (params?.resource_id) q.set("resource_id", params.resource_id);
        if (params?.correlation_id) q.set("correlation_id", params.correlation_id);
        if (params?.limit) q.set("limit", String(params.limit));
        const suffix = q.toString() ? `?${q.toString()}` : "";
        return apiFetch<DomainEvent[]>(`/api/v1/events${suffix}`);
    },
    listAudit: (limit = 100) => apiFetch<AuditRecord[]>(`/api/v1/audit?limit=${limit}`),

    listAutomations: () => apiFetch<AutomationDefinition[]>("/api/v1/automations"),
    saveAutomation: (def: AutomationDefinition) =>
        apiFetch<AutomationDefinition>("/api/v1/automations", {
            method: "POST",
            body: JSON.stringify(def),
        }),
    dryRunAutomation: (def: AutomationDefinition) =>
        apiFetch<DryRunResult>("/api/v1/automations/dry-run", {
            method: "POST",
            body: JSON.stringify(def),
        }),
    compileNaturalLanguageAutomation: (prompt: string, profile_id?: string) =>
        apiFetch<CompiledAutomationResponse>("/api/v1/automations/compile-nl", {
            method: "POST",
            body: JSON.stringify({ prompt, profile_id }),
        }),
    getProactiveInsights: () => apiFetch<ProactiveInsightsResponse>("/api/v1/intelligence/insights"),
    getCircuitLoads: () => apiFetch<CircuitLoadsResponse>("/api/v1/stats/circuit-loads"),
    getSystemWatchdog: () => apiFetch<WatchdogStatusResponse>("/api/v1/system/watchdog"),
    runSystemWatchdogHeal: (req: WatchdogHealRequest = {}) =>
        apiFetch<WatchdogHealResponse>("/api/v1/system/watchdog/heal", {
            method: "POST",
            body: JSON.stringify(req),
        }),
    deleteAutomation: (id: string) =>
        apiFetch<void>(`/api/v1/automations/${encodeURIComponent(id)}`, { method: "DELETE" }),
    listAutomationRuns: (limit = 50) => apiFetch<AutomationRun[]>(`/api/v1/automations/runs?limit=${limit}`),

    homekitStatus: () => apiFetch<HomeKitStatus>("/api/v1/homekit/status"),
    homekitPairings: () => apiFetch<HomeKitPairing[]>("/api/v1/homekit/pairings"),
    removeHomekitPairing: (controllerId: string) =>
        apiFetch<void>(`/api/v1/homekit/pairings/${encodeURIComponent(controllerId)}`, { method: "DELETE" }),
    homekitPublished: () => apiFetch<HomeKitPublished[]>("/api/v1/homekit/published"),

    listTokens: () => apiFetch<AccessTokenSummary[]>("/api/v1/tokens"),
    createToken: (payload: {
        name: string;
        agent_type: string;
        scopes: PermissionScope[];
        expires_in_days?: number | null;
    }) => apiFetch<CreatedToken>("/api/v1/tokens", { method: "POST", body: JSON.stringify(payload) }),
    revokeToken: (id: string) =>
        apiFetch<void>(`/api/v1/tokens/${encodeURIComponent(id)}`, { method: "DELETE" }),

    impersonateRole: (roleId: string | null) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/impersonate", {
            method: "POST",
            body: JSON.stringify({ role_id: roleId }),
        }),
    updateMyProfile: (payload: UpdateUserProfileRequest) =>
        apiFetch<AuthSessionInfo>("/api/v1/auth/profile", {
            method: "PUT",
            body: JSON.stringify(payload),
        }),

    listRoles: () => apiFetch<RoleSummary[]>("/api/v1/roles"),
    createRole: (payload: SaveRoleRequest) =>
        apiFetch<RoleSummary>("/api/v1/roles", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateRole: (id: string, payload: SaveRoleRequest) =>
        apiFetch<RoleSummary>(`/api/v1/roles/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteRole: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/roles/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),

    listUsers: () => apiFetch<UserAccountSummary[]>("/api/v1/users"),
    createUser: (payload: { username: string; password: string; role_id?: string }) =>
        apiFetch<UserAccountSummary>("/api/v1/users", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateUserRole: (id: string, roleId: string) =>
        apiFetch<UserAccountSummary>(`/api/v1/users/${encodeURIComponent(id)}/role`, {
            method: "PUT",
            body: JSON.stringify({ role_id: roleId }),
        }),
    updateUserProfile: (id: string, payload: UpdateUserProfileRequest) =>
        apiFetch<UserAccountSummary>(`/api/v1/users/${encodeURIComponent(id)}/profile`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    resetUserPassword: (id: string, password: string) =>
        apiFetch<{ updated: boolean }>(`/api/v1/users/${encodeURIComponent(id)}/password`, {
            method: "POST",
            body: JSON.stringify({ password }),
        }),
    revokeUserSessions: (id: string) =>
        apiFetch<{ revoked: boolean }>(`/api/v1/users/${encodeURIComponent(id)}/revoke-sessions`, {
            method: "POST",
        }),
    deleteUser: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/users/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),

    listHouseholdMembers: () => apiFetch<HouseholdMemberSummary[]>("/api/v1/household/members"),
    createHouseholdMember: (payload: SaveHouseholdMemberRequest) =>
        apiFetch<HouseholdMemberSummary>("/api/v1/household/members", {
            method: "POST",
            body: JSON.stringify(payload),
        }),
    updateHouseholdMember: (id: string, payload: SaveHouseholdMemberRequest) =>
        apiFetch<HouseholdMemberSummary>(`/api/v1/household/members/${encodeURIComponent(id)}`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteHouseholdMember: (id: string) =>
        apiFetch<{ deleted: boolean }>(`/api/v1/household/members/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    updateResourceAssignment: (id: string, payload: UpdateResourceAssignmentRequest) =>
        apiFetch<Resource>(`/api/v1/resources/${encodeURIComponent(id)}/assignment`, {
            method: "PUT",
            body: JSON.stringify(payload),
        }),

    systemDiagnostics: () => apiFetch<SystemDiagnostics>("/api/v1/system/diagnostics"),
    getSystemArchitecture: () => apiFetch<ArchitectureTopologyDto>("/api/v1/system/architecture"),
    listLanClients: () => apiFetch<NetworkClientsResponse>("/api/v1/network/clients"),
    getHostResources: () => apiFetch<HostResourcesSnapshot>("/api/v1/system/host-resources"),
    getSystemUpdateStatus: () => apiFetch<SystemUpdateStatus>("/api/v1/system/update/status"),
    applySystemUpdate: () =>
        apiFetch<{ started: boolean; message: string }>("/api/v1/system/update/apply", {
            method: "POST",
        }),
    securityPosture: () => apiFetch<SecurityPosture>("/api/v1/security/posture"),
    runtimeIntrospection: () => apiFetch<RuntimeIntrospection>("/api/v1/runtime/introspection"),
    listLiveState: () => apiFetch<LiveResourceState[]>("/api/v1/runtime/live-state"),
    createBackup: () =>
        apiFetch<{ path: string; size_bytes: number }>("/api/v1/system/backup", { method: "POST" }),
    getNasBackup: () => apiFetch<NasBackupConfigView>("/api/v1/system/nas-backup"),
    saveNasBackup: (payload: SaveNasBackupRequest) =>
        apiFetch<NasBackupConfigView>("/api/v1/system/nas-backup", {
            method: "PUT",
            body: JSON.stringify(payload),
        }),
    deleteNasBackup: () => apiFetch<{ deleted: boolean }>("/api/v1/system/nas-backup", { method: "DELETE" }),
    testNasBackup: (payload?: SaveNasBackupRequest) =>
        apiFetch<NasBackupTestResult>("/api/v1/system/nas-backup/test", {
            method: "POST",
            body: payload ? JSON.stringify(payload) : undefined,
        }),
    runNasBackupNow: () => apiFetch<NasBackupRunResult>("/api/v1/system/nas-backup/run", { method: "POST" }),

    getPreference: (key: string) =>
        apiFetch<Record<string, unknown>>(`/api/v1/preferences/${encodeURIComponent(key)}`),
    putPreference: (key: string, value: unknown) =>
        apiFetch<{ key: string; value: unknown }>(`/api/v1/preferences/${encodeURIComponent(key)}`, {
            method: "PUT",
            body: JSON.stringify({ value }),
        }),

    // ── Native Matter 1.4 Controller & BLE Commissioning ────────────────────
    getMatterStatus: () => apiFetch<MatterStatusResponse>("/api/v1/matter/status"),
    saveMatterWifiCredentials: (body: {
        wifi_ssid: string;
        wifi_password?: string;
        default_vlan_id?: string;
        default_vlan_name?: string;
        controller_url?: string;
    }) =>
        apiFetch<{
            ok: boolean;
            integration_id: string;
            wifi_ssid: string | null;
            has_wifi_password: boolean;
            default_vlan_id: string | null;
            default_vlan_name: string | null;
            controller_url: string;
        }>("/api/v1/matter/wifi-credentials", {
            method: "PUT",
            body: JSON.stringify(body),
        }),
    startMatterCommission: (body: {
        pairing_code: string;
        name?: string;
        room_name?: string;
        wifi_ssid?: string;
        wifi_password?: string;
        target_network_id?: string;
        target_network_name?: string;
        prefer_ble?: boolean;
    }) =>
        apiFetch<MatterCommissionJob>("/api/v1/matter/commission", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getMatterCommissionJob: (jobId: string) =>
        apiFetch<MatterCommissionJob>(`/api/v1/matter/commission/${encodeURIComponent(jobId)}`),

    // ── Local Visual Recognition & Learning ("Visual Memory") ────────────────
    getVisionStatus: () => apiFetch<VisionStatusResponse>("/api/v1/vision/status"),
    listVisionSubjects: () => apiFetch<VisionSubjectView[]>("/api/v1/vision/subjects"),
    saveVisionSubject: (body: {
        id?: string | null;
        name: string;
        kind: string;
        household_member_id?: string | null;
        notify_mode: string;
        notes?: string | null;
    }) =>
        apiFetch<VisionSubjectView>("/api/v1/vision/subjects", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    deleteVisionSubject: (id: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/vision/subjects/${encodeURIComponent(id)}`, {
            method: "DELETE",
        }),
    syncHouseholdVisionSubjects: () =>
        apiFetch<VisionSubjectView[]>("/api/v1/vision/subjects/sync-household", {
            method: "POST",
        }),
    listVisionSubjectSamples: (subjectId: string) =>
        apiFetch<VisionSampleView[]>(`/api/v1/vision/subjects/${encodeURIComponent(subjectId)}/samples`),
    deleteVisionSample: (sampleId: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/vision/samples/${encodeURIComponent(sampleId)}`, {
            method: "DELETE",
        }),
    listVisionMatches: (params?: {
        event_ids?: string[];
        subject_id?: string;
        status?: string;
        limit?: number;
    }) => {
        const sp = new URLSearchParams();
        if (params?.event_ids && params.event_ids.length > 0) {
            sp.set("event_ids", params.event_ids.join(","));
        }
        if (params?.subject_id) sp.set("subject_id", params.subject_id);
        if (params?.status) sp.set("status", params.status);
        if (params?.limit) sp.set("limit", String(params.limit));
        const qs = sp.toString();
        return apiFetch<VisionEventMatchView[]>(`/api/v1/vision/matches${qs ? `?${qs}` : ""}`);
    },
    deleteVisionMatch: (matchId: string) =>
        apiFetch<{ deleted: boolean; id: string }>(`/api/v1/vision/matches/${encodeURIComponent(matchId)}`, {
            method: "DELETE",
        }),
    tagVisionEvent: (
        eventId: string,
        body: {
            resource_id: string;
            match_id?: string | null;
            box_index?: number | null;
            crop_box?: NormalizedCropBox | null;
            image_source?: "snapshot_at" | "thumbnail" | null;
            subject_id?: string | null;
            create_subject_name?: string | null;
            create_subject_kind?: string | null;
            negative_subject_id?: string | null;
            ignore?: boolean;
            detection_kind?: string | null;
            start_ms?: number | null;
        },
    ) =>
        apiFetch<VisionEventMatchView>(`/api/v1/vision/events/${encodeURIComponent(eventId)}/tag`, {
            method: "POST",
            body: JSON.stringify(body),
        }),
    reindexVisionSamples: () =>
        apiFetch<VisionReindexReport>("/api/v1/vision/reindex", {
            method: "POST",
        }),

    // ── Govee Local LAN & Open API Setup ─────────────────────────────────────
    discoverGoveeLights: (body?: {
        api_key?: string | null;
        target_ips?: string[];
        scan_subnets?: string[];
    }) =>
        apiFetch<DiscoveredGoveeLight[]>("/api/v1/integrations/govee/discover", {
            method: "POST",
            body: JSON.stringify({
                api_key: body?.api_key ?? null,
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
            }),
        }),
    connectGovee: (body?: {
        name?: string | null;
        api_key?: string | null;
        target_ips?: string[];
        scan_subnets?: string[];
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/govee/connect", {
            method: "POST",
            body: JSON.stringify({
                name: body?.name ?? null,
                api_key: body?.api_key ?? null,
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
            }),
        }),

    // ── LIFX Native Wi-Fi LAN & Matter QR Setup ─────────────────────────────
    parseLifxMatterQr: (raw: string) =>
        apiFetch<ParsedMatterQr>("/api/v1/integrations/lifx/parse-qr", {
            method: "POST",
            body: JSON.stringify({ raw }),
        }),
    discoverLifxBulbs: (body?: { target_ips?: string[]; scan_subnets?: string[] }) =>
        apiFetch<DiscoveredLifxBulb[]>("/api/v1/integrations/lifx/discover", {
            method: "POST",
            body: JSON.stringify({
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
            }),
        }),
    connectLifx: (body?: {
        name?: string;
        target_ips?: string[];
        scan_subnets?: string[];
        bulb_matter_codes?: Record<string, string>;
    }) =>
        apiFetch<IntegrationInstance>("/api/v1/integrations/lifx/connect", {
            method: "POST",
            body: JSON.stringify({
                name: body?.name ?? null,
                target_ips: body?.target_ips ?? [],
                scan_subnets: body?.scan_subnets ?? [],
                bulb_matter_codes: body?.bulb_matter_codes ?? {},
            }),
        }),
    configureLifxBulb: (body: {
        resource_id?: string | null;
        serial?: string | null;
        ip?: string | null;
        name?: string | null;
        room_name?: string | null;
        matter_code?: string | null;
        identify?: boolean;
        clear_room?: boolean;
    }) =>
        apiFetch<{
            ok?: boolean;
            identified?: boolean;
            serial: string;
            ip?: string;
            name?: string | null;
            room_name?: string | null;
            integration_id: string;
            synced_resources?: number;
            homekit_published?: boolean;
        }>("/api/v1/integrations/lifx/configure-bulb", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    configureHueBulb: (body: {
        resource_id: string;
        name?: string | null;
        room_name?: string | null;
        identify?: boolean;
        clear_room?: boolean;
    }) =>
        apiFetch<{
            ok: boolean;
            identified?: boolean;
            resource_id: string;
            name?: string | null;
            room_name?: string | null;
            created_room?: boolean;
            synced_resources?: number;
        }>("/api/v1/integrations/hue/configure-bulb", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    provisionLifxWifi: (body: {
        resource_id?: string | null;
        serial?: string | null;
        bulb_ip?: string | null;
        bulb_ap_ip?: string | null;
        ssid: string;
        password?: string | null;
        security?: number;
        target_subnet?: string | null;
    }) =>
        apiFetch<{
            provisioned: boolean;
            acknowledged?: boolean;
            bulb_unreachable?: boolean;
            needs_softap?: boolean;
            ssid: string;
            bulb_ip: string;
            transport: string;
            saved_subnets?: string[];
            used_unifi_passphrase?: boolean;
            note: string;
        }>("/api/v1/integrations/lifx/migrate-wifi", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    getLifxWifiProfile: () =>
        apiFetch<{
            default_ssid: string;
            passwords_by_ssid: Record<string, string>;
            saved_ssids: string[];
            scan_subnets: string[];
        }>("/api/v1/integrations/lifx/wifi-profile"),
    saveLifxWifiProfile: (body: { ssid: string; password?: string | null; target_subnet?: string | null }) =>
        apiFetch<{
            saved: boolean;
            ssid: string;
            password_saved: boolean;
            scan_subnets: string[];
        }>("/api/v1/integrations/lifx/wifi-profile", {
            method: "POST",
            body: JSON.stringify(body),
        }),
    moveLifxBulbVlan: (body: {
        resource_id?: string | null;
        serial?: string | null;
        mac?: string | null;
        network_id?: string | null;
        network_name?: string | null;
        clear?: boolean;
    }) =>
        apiFetch<{
            ok: boolean;
            mac: string;
            override_enabled: boolean;
            network_id: string;
            network_name: string;
            vlan?: number | null;
            subnet?: string;
            bulb_ip?: string;
            reconnected: boolean;
        }>("/api/v1/integrations/lifx/move-vlan", {
            method: "POST",
            body: JSON.stringify(body),
        }),
};
