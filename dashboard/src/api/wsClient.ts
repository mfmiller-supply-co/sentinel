import type { QueryClient } from "@tanstack/react-query";
import { notifyServerBuildSha } from "../pwa/usePwa";
import type {
    CommandExecution,
    DevicePresenceWsMessage,
    DomainEvent,
    LiveResourceState,
    Resource,
    RuntimeIntrospection,
    SubscriptionFilter,
    TelemetrySample,
    WsClientMessage,
    WsServerMessage,
} from "./client";

export type ConnectionState = "disconnected" | "connecting" | "connected" | "reconnecting" | "degraded";

export interface WsStatusSnapshot {
    state: ConnectionState;
    sequence: number;
    reconnectAttempts: number;
    lastPongMs: number | null;
}

type StatusListener = (status: WsStatusSnapshot) => void;

const HEARTBEAT_INTERVAL_MS = 15_000;
const PONG_TIMEOUT_MS = 7_000;
const RESUME_PROBE_TIMEOUT_MS = 4_000;
const ARCH_INVALIDATE_INTERVAL_MS = 8_000;
const TELEMETRY_INVALIDATE_INTERVAL_MS = 5_000;

/**
 * Merges a live runtime snapshot/update into a cached `Resource`, keeping
 * `state`, `health`, and `last_seen_at` synchronized in-place.
 */
export function mergeLiveStateIntoResource(r: Resource, live: LiveResourceState): Resource {
    return {
        ...r,
        state: live.observed_state,
        health: live.availability,
        last_seen_at: live.last_observed_at ?? r.last_seen_at,
    };
}

/**
 * Shared typed bidirectional WebSocket client synchronizing Sentinel runtime state
 * directly into TanStack Query caches with sequence tracking, gap reconciliation,
 * selective subscription restoration, iOS Safari visibility/resume recovery,
 * zombie-socket pong watchdog, and bounded fast backoff reconnect.
 */
export class SentinelWsClient {
    private ws: WebSocket | null = null;
    private queryClient: QueryClient;
    private listeners = new Set<StatusListener>();
    private subscriptions = new Map<string, SubscriptionFilter>();
    private status: WsStatusSnapshot = {
        state: "disconnected",
        sequence: 0,
        reconnectAttempts: 0,
        lastPongMs: null,
    };
    private reconnectTimer: number | null = null;
    private pingTimer: number | null = null;
    private pongTimer: number | null = null;
    private stopped = false;
    private lifecycleAttached = false;
    private checkingAuth = false;
    private devicePresence: Omit<DevicePresenceWsMessage, "type" | "visibility"> | null = null;
    private pendingLiveUpdates = new Map<string, LiveResourceState>();
    private liveFlushTimer: number | null = null;
    private lastArchInvalidatedAt = 0;
    private archInvalidateTimer: number | null = null;
    private lastTelemetryInvalidatedAt = 0;
    private telemetryInvalidateTimer: number | null = null;

    public constructor(queryClient: QueryClient) {
        this.queryClient = queryClient;
    }

    public getStatus(): WsStatusSnapshot {
        return this.status;
    }

    public onStatus(listener: StatusListener): () => void {
        this.listeners.add(listener);
        listener(this.status);
        return () => {
            this.listeners.delete(listener);
        };
    }

    public connect(): void {
        this.stopped = false;
        this.attachLifecycleListeners();
        this.clearReconnectTimer();

        if (
            this.ws &&
            (this.ws.readyState === WebSocket.OPEN || this.ws.readyState === WebSocket.CONNECTING)
        ) {
            return;
        }

        this.updateStatus({
            state: this.status.reconnectAttempts > 0 ? "reconnecting" : "connecting",
        });

        const proto = window.location.protocol === "https:" ? "wss:" : "ws:";
        const url = `${proto}//${window.location.host}/api/v1/ws`;
        const ws = new WebSocket(url);
        this.ws = ws;
        let didOpen = false;

        ws.onopen = () => {
            if (this.ws !== ws) return;
            didOpen = true;
            const wasReconnect = this.status.reconnectAttempts > 0 || this.status.sequence > 0;
            this.updateStatus({ state: "connected", reconnectAttempts: 0 });
            for (const [subId, filter] of this.subscriptions.entries()) {
                this.send({
                    type: "subscribe",
                    subscription_id: subId,
                    filter,
                    last_sequence: this.status.sequence > 0 ? this.status.sequence : null,
                });
            }
            if (wasReconnect) {
                this.send({
                    type: "request_snapshot",
                    request_id: `reconnect-${Date.now()}`,
                    resource_ids: [],
                });
                void this.queryClient.invalidateQueries({ queryKey: ["resources"] });
                void this.queryClient.invalidateQueries({ queryKey: ["live-state"] });
            }
            this.startHeartbeat();
            // Announce this device's identity & active route immediately on connect
            this.sendDevicePresence();
            // Immediate ping so RTT displays quickly and validates end-to-end framing
            this.sendPingWithWatchdog(PONG_TIMEOUT_MS);
        };

        ws.onmessage = (event) => {
            if (this.ws !== ws) return;
            // Any server frame proves the socket is alive
            this.clearPongTimer();
            try {
                const msg = JSON.parse(String(event.data)) as WsServerMessage;
                this.handleMessage(msg);
            } catch {
                // Ignore malformed non-JSON frames
            }
        };

        ws.onerror = () => {
            if (this.ws !== ws) return;
            if (this.status.state === "connected") {
                this.updateStatus({ state: "degraded" });
            }
        };

        ws.onclose = () => {
            if (this.ws !== ws) return;
            this.stopHeartbeat();
            this.ws = null;
            if (this.stopped) {
                this.updateStatus({ state: "disconnected" });
                return;
            }
            if (!didOpen && this.status.reconnectAttempts >= 1) {
                void this.verifySessionIfUnauthorized();
            }
            this.scheduleReconnect();
        };
    }

    /**
     * Immediately drops any wedged/backoff state and reconnects cleanly.
     */
    public reconnectNow(): void {
        if (this.stopped) return;
        this.clearReconnectTimer();
        this.stopHeartbeat();
        const prev = this.ws;
        this.ws = null;
        if (prev) {
            try {
                prev.close();
            } catch {
                // ignore
            }
        }
        this.updateStatus({ reconnectAttempts: 0 });
        this.connect();
    }

    public disconnect(): void {
        this.stopped = true;
        this.detachLifecycleListeners();
        this.stopHeartbeat();
        this.clearReconnectTimer();
        if (this.liveFlushTimer !== null) {
            window.clearTimeout(this.liveFlushTimer);
            this.liveFlushTimer = null;
        }
        if (this.archInvalidateTimer !== null) {
            window.clearTimeout(this.archInvalidateTimer);
            this.archInvalidateTimer = null;
        }
        if (this.telemetryInvalidateTimer !== null) {
            window.clearTimeout(this.telemetryInvalidateTimer);
            this.telemetryInvalidateTimer = null;
        }
        this.pendingLiveUpdates.clear();
        const prev = this.ws;
        this.ws = null;
        if (prev) {
            try {
                prev.close();
            } catch {
                // ignore
            }
        }
        this.updateStatus({ state: "disconnected", reconnectAttempts: 0 });
    }

    public subscribe(subscriptionId: string, filter: SubscriptionFilter): () => void {
        this.subscriptions.set(subscriptionId, filter);
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.send({
                type: "subscribe",
                subscription_id: subscriptionId,
                filter,
                last_sequence: this.status.sequence > 0 ? this.status.sequence : null,
            });
        }
        return () => {
            this.subscriptions.delete(subscriptionId);
            if (this.ws?.readyState === WebSocket.OPEN) {
                this.send({ type: "unsubscribe", subscription_id: subscriptionId });
            }
        };
    }

    public send(msg: WsClientMessage): void {
        if (this.ws?.readyState === WebSocket.OPEN) {
            this.ws.send(JSON.stringify(msg));
        }
    }

    public setDevicePresence(presence: Omit<DevicePresenceWsMessage, "type" | "visibility">): void {
        this.devicePresence = presence;
        this.sendDevicePresence();
    }

    private sendDevicePresence(): void {
        if (!this.devicePresence || this.ws?.readyState !== WebSocket.OPEN) return;
        const visibility: "visible" | "hidden" =
            typeof document !== "undefined" && document.visibilityState === "hidden" ? "hidden" : "visible";
        this.send({
            type: "device_presence",
            ...this.devicePresence,
            visibility,
        });
    }

    private readonly handleResume = (): void => {
        if (this.stopped) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") {
            return;
        }
        if (!this.ws || this.ws.readyState === WebSocket.CLOSED || this.ws.readyState === WebSocket.CLOSING) {
            this.clearReconnectTimer();
            this.updateStatus({ reconnectAttempts: 0 });
            this.connect();
            return;
        }
        if (this.ws.readyState === WebSocket.OPEN) {
            // Probe immediately to catch half-open iOS Safari zombie sockets after wake/background
            this.sendPingWithWatchdog(RESUME_PROBE_TIMEOUT_MS);
        }
    };

    private readonly handleVisibilityChange = (): void => {
        if (this.stopped) return;
        if (document.visibilityState === "hidden") {
            // Notify peers that this device moved to background and pause pong watchdog
            this.sendDevicePresence();
            this.clearPongTimer();
            return;
        }
        this.handleResume();
        this.sendDevicePresence();
    };

    private readonly handleOnline = (): void => {
        if (this.stopped) return;
        this.reconnectNow();
    };

    private attachLifecycleListeners(): void {
        if (this.lifecycleAttached || typeof window === "undefined") return;
        this.lifecycleAttached = true;
        document.addEventListener("visibilitychange", this.handleVisibilityChange);
        window.addEventListener("pageshow", this.handleResume);
        window.addEventListener("online", this.handleOnline);
        window.addEventListener("focus", this.handleResume);
    }

    private detachLifecycleListeners(): void {
        if (!this.lifecycleAttached || typeof window === "undefined") return;
        this.lifecycleAttached = false;
        document.removeEventListener("visibilitychange", this.handleVisibilityChange);
        window.removeEventListener("pageshow", this.handleResume);
        window.removeEventListener("online", this.handleOnline);
        window.removeEventListener("focus", this.handleResume);
    }

    private async verifySessionIfUnauthorized(): Promise<void> {
        if (this.checkingAuth) return;
        this.checkingAuth = true;
        try {
            const resp = await fetch("/api/v1/auth/status", { credentials: "same-origin" });
            if (resp.ok) {
                const data = (await resp.json()) as { authenticated?: boolean };
                if (data.authenticated === false) {
                    void this.queryClient.invalidateQueries({ queryKey: ["auth-status"] });
                }
            }
        } catch {
            // Network still offline — keep reconnecting
        } finally {
            this.checkingAuth = false;
        }
    }

    private handleMessage(msg: WsServerMessage): void {
        switch (msg.type) {
            case "hello":
                this.updateStatus({ sequence: Math.max(this.status.sequence, msg.current_sequence) });
                notifyServerBuildSha((msg as { build_sha?: string | null }).build_sha);
                break;
            case "pong":
                this.updateStatus({ lastPongMs: Math.max(0, Date.now() - msg.ts) });
                break;
            case "subscribed":
                this.updateStatus({ sequence: Math.max(this.status.sequence, msg.current_sequence) });
                if (msg.reconciliation_required) {
                    this.send({
                        type: "request_snapshot",
                        request_id: `reconcile-${Date.now()}`,
                        resource_ids: [],
                    });
                }
                break;
            case "snapshot":
                this.updateStatus({ sequence: Math.max(this.status.sequence, msg.current_sequence) });
                this.applySnapshot(msg.live_states);
                break;
            case "state_update":
                this.trackSequence(msg.sequence);
                this.applyLiveState(msg.live_state);
                break;
            case "event":
                this.trackSequence(msg.sequence);
                if (msg.event.event_type === "device.presence_changed") {
                    void this.queryClient.invalidateQueries({ queryKey: ["linked-devices"] });
                    break;
                }
                this.queryClient.setQueryData<DomainEvent[]>(["events"], (prev) => {
                    const existing = prev ?? [];
                    if (existing.some((e) => e.id === msg.event.id)) {
                        return existing;
                    }
                    return [msg.event, ...existing].slice(0, 150);
                });
                if (msg.event.event_type === "doorbell.ring" && typeof window !== "undefined") {
                    window.dispatchEvent(new CustomEvent("sentinel:doorbell-ring", { detail: msg.event }));
                }
                if (typeof window !== "undefined") {
                    const evType = msg.event.event_type;
                    if (
                        evType === "doorbell.ring" ||
                        evType === "smart.detected" ||
                        evType.startsWith("uptime.") ||
                        evType.startsWith("ai.triage.") ||
                        evType.startsWith("ai.timer.") ||
                        evType === "ai.briefing.ready" ||
                        evType === "automation.failed"
                    ) {
                        window.dispatchEvent(new CustomEvent("sentinel:live-event", { detail: msg.event }));
                    }
                    if (evType.startsWith("ai.timer.")) {
                        void this.queryClient.invalidateQueries({ queryKey: ["ai-timers-active"] });
                    }
                    if (evType.startsWith("ai.triage.")) {
                        void this.queryClient.invalidateQueries({ queryKey: ["ai-triage-briefs"] });
                    }
                }
                if (msg.event.event_type === "integration.synced") {
                    void this.queryClient.invalidateQueries({ queryKey: ["resources"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["resource"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["live-state"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["integrations"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["launcher-suggestions"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["discovered-devices"] });
                }
                if (msg.event.event_type === "audit.recorded") {
                    void this.queryClient.invalidateQueries({ queryKey: ["audit"] });
                }
                if (msg.event.event_type === "command.completed") {
                    // command_progress WS frames update ["command-executions"] live in-place,
                    // and audit.recorded already invalidates ["audit"] without a duplicate refetch.
                }
                if (msg.event.event_type === "discovery.device_found") {
                    void this.queryClient.invalidateQueries({ queryKey: ["discovered-devices"] });
                }
                if (msg.event.event_type.startsWith("security.")) {
                    void this.queryClient.invalidateQueries({ queryKey: ["security-posture"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["policies"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["enrollments"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["access-requests"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["access-matrix"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["linked-devices"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["resources"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
                }
                if (
                    msg.event.event_type.startsWith("launcher.app") ||
                    msg.event.event_type === "launcher.health_changed"
                ) {
                    void this.queryClient.invalidateQueries({ queryKey: ["launcher-apps"] });
                }
                if (msg.event.event_type.startsWith("launcher.workspace")) {
                    void this.queryClient.invalidateQueries({ queryKey: ["workspaces"] });
                }
                if (msg.event.event_type.startsWith("launcher.theme")) {
                    void this.queryClient.invalidateQueries({ queryKey: ["custom-themes"] });
                }
                if (msg.event.event_type === "launcher.preference_updated") {
                    const key = (msg.event.payload as { key?: string } | null)?.key;
                    if (key) {
                        void this.queryClient.invalidateQueries({ queryKey: ["preference", key] });
                    }
                }
                if (msg.event.event_type.startsWith("feed.")) {
                    void this.queryClient.invalidateQueries({ queryKey: ["feeds"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["feed-articles"] });
                }
                if (msg.event.event_type.startsWith("house.")) {
                    void this.queryClient.invalidateQueries({ queryKey: ["house-overview"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-assets"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-asset"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-circuits"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-relationships"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-documents"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-maintenance-entries"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-maintenance-tasks"] });
                    void this.queryClient.invalidateQueries({ queryKey: ["house-questions"] });
                }
                break;
            case "command_progress":
                this.trackSequence(msg.sequence);
                this.queryClient.setQueryData<CommandExecution[]>(["command-executions"], (prev) => {
                    const list = prev ?? [];
                    const idx = list.findIndex((c) => c.id === msg.execution.id);
                    if (idx >= 0) {
                        const copy = [...list];
                        copy[idx] = msg.execution;
                        return copy;
                    }
                    return [msg.execution, ...list].slice(0, 80);
                });
                break;
            case "integration_lifecycle":
                this.trackSequence(msg.sequence);
                void this.queryClient.invalidateQueries({ queryKey: ["integrations"] });
                this.scheduleArchitectureInvalidation();
                break;
            case "runtime_health":
                this.trackSequence(msg.sequence);
                this.queryClient.setQueryData<RuntimeIntrospection>(
                    ["runtime-introspection"],
                    msg.introspection,
                );
                this.scheduleArchitectureInvalidation();
                break;
            case "telemetry_sample":
                this.applyTelemetrySample(msg.sample);
                this.scheduleArchitectureInvalidation();
                break;
            case "device_command":
                if (typeof window !== "undefined") {
                    window.dispatchEvent(new CustomEvent("sentinel:device-command", { detail: msg }));
                }
                break;
            default:
                break;
        }
    }

    private applySnapshot(liveStates: LiveResourceState[]): void {
        if (this.liveFlushTimer !== null) {
            window.clearTimeout(this.liveFlushTimer);
            this.liveFlushTimer = null;
        }
        if (this.archInvalidateTimer !== null) {
            window.clearTimeout(this.archInvalidateTimer);
            this.archInvalidateTimer = null;
        }
        if (this.telemetryInvalidateTimer !== null) {
            window.clearTimeout(this.telemetryInvalidateTimer);
            this.telemetryInvalidateTimer = null;
        }
        this.pendingLiveUpdates.clear();
        this.queryClient.setQueryData<LiveResourceState[]>(["live-state"], liveStates);
        if (liveStates.length === 0) return;
        const byId = new Map(liveStates.map((s) => [s.resource_id, s]));
        this.queryClient.setQueryData<Resource[]>(["resources"], (prev) => {
            if (!prev) return prev;
            let changed = false;
            const next = prev.map((r) => {
                const live = byId.get(r.id);
                if (!live) return r;
                changed = true;
                return mergeLiveStateIntoResource(r, live);
            });
            return changed ? next : prev;
        });
        for (const live of liveStates) {
            this.queryClient.setQueryData<Resource>(["resource", live.resource_id], (prev) =>
                prev ? mergeLiveStateIntoResource(prev, live) : prev,
            );
        }
    }

    private applyLiveState(live: LiveResourceState): void {
        // Coalesce bursts of WebSocket state_update frames (e.g. a room toggle updating 8 bulbs
        // within a few ms) into a single React Query cache pass so the dashboard re-renders once.
        this.pendingLiveUpdates.set(live.resource_id, live);
        if (this.liveFlushTimer !== null) return;
        this.liveFlushTimer = window.setTimeout(() => {
            this.liveFlushTimer = null;
            this.flushPendingLiveUpdates();
        }, 16);
    }

    private flushPendingLiveUpdates(): void {
        if (this.pendingLiveUpdates.size === 0) return;
        const batch = new Map(this.pendingLiveUpdates);
        this.pendingLiveUpdates.clear();

        this.queryClient.setQueryData<LiveResourceState[]>(["live-state"], (prev) => {
            const list = prev ? [...prev] : [];
            const idxById = new Map<string, number>();
            for (let i = 0; i < list.length; i += 1) {
                idxById.set(list[i]!.resource_id, i);
            }
            for (const [resId, live] of batch) {
                const idx = idxById.get(resId);
                if (idx !== undefined) {
                    list[idx] = live;
                } else {
                    idxById.set(resId, list.length);
                    list.push(live);
                }
            }
            return list;
        });

        this.queryClient.setQueryData<Resource[]>(["resources"], (prev) => {
            if (!prev) return prev;
            let anyChanged = false;
            const next = prev.map((r) => {
                const live = batch.get(r.id);
                if (!live) return r;
                anyChanged = true;
                return mergeLiveStateIntoResource(r, live);
            });
            return anyChanged ? next : prev;
        });

        for (const [resId, live] of batch) {
            this.queryClient.setQueryData<Resource>(["resource", resId], (prev) =>
                prev ? mergeLiveStateIntoResource(prev, live) : prev,
            );
        }
    }

    private applyTelemetrySample(sample: TelemetrySample): void {
        this.queryClient.setQueryData<TelemetrySample[]>(["telemetry-live-samples"], (prev) => {
            const list = prev ?? [];
            if (list.some((item) => item.id === sample.id)) {
                return list;
            }
            return [sample, ...list].slice(0, 200);
        });
        if (typeof window !== "undefined") {
            window.dispatchEvent(new CustomEvent("sentinel:telemetry-sample", { detail: sample }));
        }
        const now = Date.now();
        const elapsed = now - this.lastTelemetryInvalidatedAt;
        if (elapsed >= TELEMETRY_INVALIDATE_INTERVAL_MS) {
            if (this.telemetryInvalidateTimer !== null) {
                window.clearTimeout(this.telemetryInvalidateTimer);
                this.telemetryInvalidateTimer = null;
            }
            this.lastTelemetryInvalidatedAt = now;
            void this.queryClient.invalidateQueries({ queryKey: ["telemetry-series"] });
            return;
        }
        if (this.telemetryInvalidateTimer === null && typeof window !== "undefined") {
            this.telemetryInvalidateTimer = window.setTimeout(() => {
                this.telemetryInvalidateTimer = null;
                this.lastTelemetryInvalidatedAt = Date.now();
                void this.queryClient.invalidateQueries({ queryKey: ["telemetry-series"] });
            }, TELEMETRY_INVALIDATE_INTERVAL_MS - elapsed);
        }
    }

    private scheduleArchitectureInvalidation(): void {
        const now = Date.now();
        const elapsed = now - this.lastArchInvalidatedAt;
        if (elapsed >= ARCH_INVALIDATE_INTERVAL_MS) {
            if (this.archInvalidateTimer !== null) {
                window.clearTimeout(this.archInvalidateTimer);
                this.archInvalidateTimer = null;
            }
            this.lastArchInvalidatedAt = now;
            void this.queryClient.invalidateQueries({ queryKey: ["system-architecture"] });
            return;
        }
        if (this.archInvalidateTimer === null && typeof window !== "undefined") {
            this.archInvalidateTimer = window.setTimeout(() => {
                this.archInvalidateTimer = null;
                this.lastArchInvalidatedAt = Date.now();
                void this.queryClient.invalidateQueries({ queryKey: ["system-architecture"] });
            }, ARCH_INVALIDATE_INTERVAL_MS - elapsed);
        }
    }

    private trackSequence(seq: number): void {
        if (this.status.sequence > 0 && seq > this.status.sequence + 10) {
            this.send({
                type: "request_snapshot",
                request_id: `gap-${seq}`,
                resource_ids: [],
            });
        }
        if (seq > this.status.sequence) {
            this.updateStatus({ sequence: seq });
        }
    }

    private sendPingWithWatchdog(timeoutMs: number): void {
        if (!this.ws || this.ws.readyState !== WebSocket.OPEN) return;
        if (typeof document !== "undefined" && document.visibilityState === "hidden") return;
        const target = this.ws;
        this.send({ type: "ping", ts: Date.now() });
        this.clearPongTimer();
        this.pongTimer = window.setTimeout(() => {
            if (this.ws !== target || this.stopped) return;
            // Half-open zombie socket (common on iOS Safari wake): force clean reconnect
            this.ws = null;
            this.stopHeartbeat();
            try {
                target.close();
            } catch {
                // ignore
            }
            this.scheduleReconnect();
        }, timeoutMs);
    }

    private startHeartbeat(): void {
        this.stopHeartbeat();
        this.pingTimer = window.setInterval(() => {
            this.sendPingWithWatchdog(PONG_TIMEOUT_MS);
        }, HEARTBEAT_INTERVAL_MS);
    }

    private stopHeartbeat(): void {
        if (this.pingTimer !== null) {
            window.clearInterval(this.pingTimer);
            this.pingTimer = null;
        }
        this.clearPongTimer();
    }

    private clearPongTimer(): void {
        if (this.pongTimer !== null) {
            window.clearTimeout(this.pongTimer);
            this.pongTimer = null;
        }
    }

    private clearReconnectTimer(): void {
        if (this.reconnectTimer !== null) {
            window.clearTimeout(this.reconnectTimer);
            this.reconnectTimer = null;
        }
    }

    private scheduleReconnect(): void {
        this.clearReconnectTimer();
        const attempt = this.status.reconnectAttempts + 1;
        this.updateStatus({ state: "reconnecting", reconnectAttempts: attempt });
        // Fast first retry (300ms) for instant recovery on Safari wake / server reload, capped at 10s
        const baseDelay = attempt === 1 ? 300 : Math.min(10_000, Math.pow(2, Math.min(attempt - 1, 4)) * 600);
        const delayMs = baseDelay + Math.random() * 250;
        this.reconnectTimer = window.setTimeout(() => {
            this.reconnectTimer = null;
            this.connect();
        }, delayMs);
    }

    private updateStatus(patch: Partial<WsStatusSnapshot>): void {
        this.status = { ...this.status, ...patch };
        for (const l of this.listeners) {
            l(this.status);
        }
    }
}
