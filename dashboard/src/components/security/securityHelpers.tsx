import { Bell, Car, Film, Package, PawPrint, User } from "lucide-react";
import type { CameraTimelineEvent, DomainEvent, Resource } from "../../api/client";
import { formatLcdSummary } from "../DoorbellMessageSheet";
import { hasCap } from "../LightControls";

export const LIVE_GRID_PREF_KEY = "sentinel.cameras.live_grid.v1";

export const WINDOW_OPTIONS = [
    { label: "15m", hours: 0.25 },
    { label: "1h", hours: 1 },
    { label: "6h", hours: 6 },
    { label: "24h", hours: 24 },
    { label: "3d", hours: 72 },
] as const;

export const QUICK_INTERCOM_PHRASES = [
    { label: "Be right there", text: "Hi! We will be right there." },
    { label: "Leave package", text: "Please leave the package at the door. Thank you!" },
    { label: "No soliciting", text: "No soliciting please. Have a great day." },
] as const;

export type TimelineFilter = "all" | "person" | "package" | "vehicle" | "animal" | "ring";

export function formatAgeShort(iso: string): string {
    const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
    if (diffSec < 60) return "just now";
    const mins = Math.floor(diffSec / 60);
    if (mins < 60) return `${mins}m ago`;
    const hrs = Math.floor(mins / 60);
    if (hrs < 24) return `${hrs}h ago`;
    return `${Math.floor(hrs / 24)}d ago`;
}

export function formatClock(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
        second: "2-digit",
    });
}

export function formatShortTime(ms: number): string {
    return new Date(ms).toLocaleTimeString([], {
        hour: "numeric",
        minute: "2-digit",
    });
}

export function formatDuration(startMs: number, endMs?: number | null): string {
    if (!endMs || endMs <= startMs) return "Clip";
    const secs = Math.max(1, Math.round((endMs - startMs) / 1000));
    if (secs < 60) return `${secs}s`;
    const mins = Math.floor(secs / 60);
    const rem = secs % 60;
    return rem > 0 ? `${mins}m ${rem}s` : `${mins}m`;
}

export function eventAppearance(ev: CameraTimelineEvent): {
    label: string;
    color: string;
    icon: "person" | "vehicle" | "animal" | "package" | "ring" | "motion";
} {
    const rawKind = (ev as CameraTimelineEvent & { detection_kind?: unknown }).detection_kind;
    const detKind = typeof rawKind === "string" ? rawKind.toLowerCase() : null;
    if (detKind === "ring" || ev.event_type === "ring") {
        return { label: "Doorbell", color: "var(--status-err)", icon: "ring" };
    }
    if (detKind === "person") return { label: "Person", color: "var(--accent)", icon: "person" };
    if (detKind === "vehicle") return { label: "Vehicle", color: "var(--status-info)", icon: "vehicle" };
    if (detKind === "package") return { label: "Package", color: "var(--status-ok)", icon: "package" };
    if (detKind === "animal") return { label: "Animal", color: "var(--chart-6)", icon: "animal" };
    const smart = ev.smart_detect_types.map((s) => s.toLowerCase());
    if (smart.includes("person")) return { label: "Person", color: "var(--accent)", icon: "person" };
    if (smart.includes("vehicle")) return { label: "Vehicle", color: "var(--status-info)", icon: "vehicle" };
    if (smart.includes("package")) return { label: "Package", color: "var(--status-ok)", icon: "package" };
    if (smart.includes("animal")) return { label: "Animal", color: "var(--chart-6)", icon: "animal" };
    return { label: "Motion", color: "var(--status-warn)", icon: "motion" };
}

export function EventIcon({ kind }: { kind: ReturnType<typeof eventAppearance>["icon"] }) {
    switch (kind) {
        case "person":
            return <User className="h-3.5 w-3.5" />;
        case "vehicle":
            return <Car className="h-3.5 w-3.5" />;
        case "animal":
            return <PawPrint className="h-3.5 w-3.5" />;
        case "package":
            return <Package className="h-3.5 w-3.5" />;
        case "ring":
            return <Bell className="h-3.5 w-3.5" />;
        default:
            return <Film className="h-3.5 w-3.5" />;
    }
}

export interface CameraLensDescriptor {
    id: string;
    label: string;
    default?: boolean;
}

export function getCameraLenses(cam: Resource): CameraLensDescriptor[] {
    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
    if (Array.isArray(meta.lenses)) {
        const parsed = meta.lenses
            .filter((l): l is Record<string, unknown> => typeof l === "object" && l !== null)
            .map((l) => ({
                id: typeof l.id === "string" && l.id.trim() ? l.id.trim() : "main",
                label: typeof l.label === "string" && l.label.trim() ? l.label.trim() : "Camera",
                default: typeof l.default === "boolean" ? l.default : undefined,
            }));
        if (parsed.length > 0) return parsed;
    }
    if (hasCap(cam, "multi_lens")) {
        return [
            { id: "main", label: "Main Camera", default: true },
            { id: "package", label: "Package Camera", default: false },
        ];
    }
    return [{ id: "main", label: "Main Camera", default: true }];
}

export function resourceHasPackageCamera(cam: Resource): boolean {
    if (hasCap(cam, "multi_lens")) return true;
    const state = (cam.state ?? {}) as Record<string, unknown>;
    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
    if (state.has_package_camera === true || meta.has_package_camera === true) {
        return true;
    }
    return getCameraLenses(cam).some((l) => l.id === "package");
}

export function resourceSupportsTimeline(cam?: Resource | null): boolean {
    if (!cam) return true;
    const meta = (cam.metadata ?? {}) as Record<string, unknown>;
    return meta.supports_timeline !== false;
}

export function describeCameraLogEvent(
    ev: DomainEvent,
    camById: Map<string, Resource>,
): {
    category: "messages" | "detections";
    title: string;
    detail: string;
    cameraName: string;
    actor: string | null;
} | null {
    const payload = (ev.payload ?? {}) as Record<string, unknown>;
    const cam = ev.resource_id ? camById.get(ev.resource_id) : undefined;
    const cameraName =
        cam?.name ??
        (typeof payload.resource_name === "string"
            ? payload.resource_name
            : typeof payload.camera === "string"
              ? payload.camera
              : "Camera");

    if (ev.event_type === "command.completed") {
        const cmd = typeof payload.command_name === "string" ? payload.command_name : "";
        const input = (payload.input ?? {}) as Record<string, unknown>;
        const actor = typeof payload.actor_label === "string" ? payload.actor_label : null;
        if (cmd === "camera.set_lcd_message") {
            const mt = String(input.message_type ?? "CUSTOM_MESSAGE").toUpperCase();
            const text = typeof input.text === "string" ? input.text : null;
            const mins = typeof input.duration_minutes === "number" ? input.duration_minutes : 0;
            const summary =
                mt === "RESET"
                    ? "Reset screen to Welcome"
                    : mt === "DO_NOT_DISTURB"
                      ? "Set screen: Do Not Disturb"
                      : mt === "LEAVE_PACKAGE_AT_DOOR"
                        ? "Set screen: Leave Package"
                        : `Set screen: "${text ?? "Welcome"}"`;
            return {
                category: "messages",
                title: summary,
                detail: mins > 0 ? `${cameraName} · ${mins}m timer` : cameraName,
                cameraName,
                actor,
            };
        }
        if (cmd === "camera.speak") {
            const text = typeof input.text === "string" ? input.text : null;
            return {
                category: "messages",
                title: text ? `Spoke: "${text}"` : "Played recorded voice clip",
                detail: cameraName,
                cameraName,
                actor,
            };
        }
        if (cmd === "camera.set_speaker_volume") {
            return {
                category: "messages",
                title: `Speaker volume → ${String(input.volume ?? 80)}%`,
                detail: cameraName,
                cameraName,
                actor,
            };
        }
        return null;
    }

    if (ev.event_type === "doorbell.lcd_message_changed") {
        const lcd = (payload.lcd_message ?? null) as Record<string, unknown> | null;
        const summary = lcd
            ? formatLcdSummary({
                  type: typeof lcd.type === "string" ? lcd.type : null,
                  text: typeof lcd.text === "string" ? lcd.text : null,
              })
            : null;
        return {
            category: "messages",
            title: summary ? `Screen changed: "${summary}"` : "Screen reset to Welcome",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    if (ev.event_type === "doorbell.ring") {
        return {
            category: "detections",
            title: "Doorbell rang",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    if (ev.event_type === "motion.detected" || ev.event_type === "smart.detected") {
        const raw =
            payload.raw && typeof payload.raw === "object" ? (payload.raw as Record<string, unknown>) : null;
        if (payload.motion === false || raw?.motion === false) return null;
        const detectionKind =
            typeof payload.detection_kind === "string" && payload.detection_kind.trim()
                ? payload.detection_kind.trim()
                : Array.isArray(payload.detection_kinds) && typeof payload.detection_kinds[0] === "string"
                  ? payload.detection_kinds[0]
                  : null;
        const smartTypes = Array.isArray(payload.smart_detect_types)
            ? payload.smart_detect_types
            : Array.isArray(raw?.smart_detect_types)
              ? raw.smart_detect_types
              : [];
        const rawSmart =
            detectionKind ??
            (typeof payload.smart_type === "string"
                ? payload.smart_type
                : typeof raw?.smart_type === "string"
                  ? raw.smart_type
                  : typeof smartTypes[0] === "string"
                    ? smartTypes[0]
                    : null);
        return {
            category: "detections",
            title:
                rawSmart && rawSmart.toLowerCase() !== "motion"
                    ? `${rawSmart.charAt(0).toUpperCase()}${rawSmart.slice(1)} detected`
                    : "Motion detected",
            detail: cameraName,
            cameraName,
            actor: null,
        };
    }

    return null;
}
