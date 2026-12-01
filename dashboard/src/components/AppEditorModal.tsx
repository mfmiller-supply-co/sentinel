import { useState } from "react";
import { useForm } from "@tanstack/react-form";
import { Activity, AlertCircle, ChevronDown, ChevronRight, Loader2, Star } from "lucide-react";
import type { AppOpenMode, HealthCheckKind, IconRef, LauncherApp } from "../api/client";
import { IconPicker } from "./IconPicker";
import { Button, ModalDialog } from "./ui";

export function createEmptyLauncherApp(): LauncherApp {
    const now = new Date().toISOString();
    return {
        id: `app-${Date.now().toString(36)}`,
        name: "",
        description: "",
        url: "",
        local_url: null,
        external_url: null,
        icon: { kind: "favicon", site_url: "", cached_hash: null },
        categories: [],
        tags: [],
        group_name: "General",
        favorite: false,
        open_mode: "new_tab",
        shortcut: null,
        resource_id: null,
        health_check: null,
        health_status: { state: "unknown" },
        launch_count: 0,
        last_launched_at: null,
        archived: false,
        display_order: 0,
        display_prefs: {},
        created_at: now,
        updated_at: now,
    };
}

export function AppEditorModal({
    app,
    onClose,
    onSave,
    saving,
    errorMessage,
}: {
    app: LauncherApp;
    onClose: () => void;
    onSave: (next: LauncherApp) => void;
    saving: boolean;
    errorMessage?: string | null;
}) {
    const [icon, setIcon] = useState<IconRef>(app.icon);
    const [showIconPicker, setShowIconPicker] = useState(app.icon.kind !== "favicon");
    const [healthEnabled, setHealthEnabled] = useState(Boolean(app.health_check?.enabled));
    const [healthKind, setHealthKind] = useState<HealthCheckKind>(app.health_check?.kind ?? "http");
    const [allowLan, setAllowLan] = useState(Boolean(app.health_check?.allow_local_lan ?? true));
    const [intervalSecs, setIntervalSecs] = useState(app.health_check?.interval_secs ?? 120);
    const [localError, setLocalError] = useState<string | null>(null);

    const formId = `app-editor-form-${app.id}`;

    const form = useForm({
        defaultValues: {
            name: app.name,
            description: app.description ?? "",
            url: app.url,
            group_name: app.group_name ?? "General",
            open_mode: app.open_mode as AppOpenMode,
            favorite: app.favorite,
            tags: app.tags.join(", "),
        },
        onSubmit: async ({ value }) => {
            setLocalError(null);
            const cleanName = value.name.trim();
            let cleanUrl = value.url.trim();
            if (!cleanName || !cleanUrl) {
                setLocalError("Please enter both an application name and URL.");
                return;
            }
            if (
                !cleanUrl.startsWith("http://") &&
                !cleanUrl.startsWith("https://") &&
                !cleanUrl.startsWith("/")
            ) {
                cleanUrl = `https://${cleanUrl}`;
            }

            const tags = value.tags
                .split(",")
                .map((t) => t.trim())
                .filter(Boolean);

            const resolvedIcon: IconRef =
                icon.kind === "favicon"
                    ? {
                          kind: "favicon",
                          site_url: cleanUrl,
                          cached_hash: icon.site_url === cleanUrl ? icon.cached_hash : null,
                      }
                    : icon;

            onSave({
                ...app,
                name: cleanName,
                description: value.description.trim() || null,
                url: cleanUrl,
                group_name: value.group_name.trim() || null,
                open_mode: value.open_mode,
                favorite: value.favorite,
                tags,
                icon: resolvedIcon,
                health_check: healthEnabled
                    ? {
                          enabled: true,
                          kind: healthKind,
                          target_url: null,
                          interval_secs: intervalSecs,
                          timeout_ms: 4000,
                          expected_status: 200,
                          allow_local_lan: allowLan,
                      }
                    : null,
                updated_at: new Date().toISOString(),
            });
        },
    });

    const displayedError = localError || errorMessage;

    return (
        <ModalDialog
            open
            size="lg"
            onOpenChange={(o) => {
                if (!o && !saving) onClose();
            }}
            title={app.name ? `Edit ${app.name}` : "Add Application or Bookmark"}
            description="Enter a name and URL—Sentinel automatically inherits and caches the site's favicon unless you pick a custom icon."
            footer={
                <>
                    <Button disabled={saving} onClick={onClose}>
                        Cancel
                    </Button>
                    <Button variant="primary" type="submit" form={formId} disabled={saving}>
                        {saving ? (
                            <>
                                <Loader2 className="h-4 w-4 animate-spin" />
                                Saving & fetching favicon…
                            </>
                        ) : app.name ? (
                            "Save Changes"
                        ) : (
                            "Add to Launcher"
                        )}
                    </Button>
                </>
            }
        >
            <form
                id={formId}
                onSubmit={(e) => {
                    e.preventDefault();
                    e.stopPropagation();
                    void form.handleSubmit();
                }}
                className="space-y-4 text-xs"
            >
                {displayedError && (
                    <div className="flex items-start gap-2.5 rounded-[var(--radius-md)] border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] px-3.5 py-2.5 text-xs text-[var(--status-err)]">
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{displayedError}</span>
                    </div>
                )}

                <div className="grid gap-3.5 sm:grid-cols-2">
                    <form.Field name="name">
                        {(field) => (
                            <label className="block">
                                <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-secondary)] sm:text-xs">
                                    Application Name *
                                </span>
                                <input
                                    required
                                    autoFocus
                                    value={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.value)}
                                    placeholder="Proxmox, Plex, GitHub…"
                                    className="h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:px-3 sm:text-[13.5px]"
                                />
                            </label>
                        )}
                    </form.Field>
                    <form.Field name="group_name">
                        {(field) => (
                            <label className="block">
                                <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-secondary)] sm:text-xs">
                                    Group
                                </span>
                                <input
                                    value={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.value)}
                                    placeholder="Homelab, Media, Daily"
                                    className="h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:px-3 sm:text-[13.5px]"
                                />
                            </label>
                        )}
                    </form.Field>
                </div>

                <form.Field name="url">
                    {(field) => (
                        <label className="block">
                            <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-secondary)] sm:text-xs">
                                URL *
                            </span>
                            <input
                                required
                                value={field.state.value}
                                onChange={(e) => field.handleChange(e.target.value)}
                                placeholder="https://192.168.1.10:8006 or github.com"
                                className="h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 font-mono text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-10 sm:px-3 sm:text-[13px]"
                            />
                        </label>
                    )}
                </form.Field>

                <div className="grid gap-3.5 sm:grid-cols-2">
                    <form.Field name="description">
                        {(field) => (
                            <label className="block">
                                <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-secondary)] sm:text-xs">
                                    Description
                                </span>
                                <input
                                    value={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.value)}
                                    placeholder="Optional short subtitle"
                                    className="h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 text-[16px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none sm:h-9 sm:px-3 sm:text-[13px]"
                                />
                            </label>
                        )}
                    </form.Field>

                    <form.Field name="open_mode">
                        {(field) => (
                            <label className="block">
                                <span className="mb-1.5 block text-[13.5px] font-medium text-[var(--text-secondary)] sm:text-xs">
                                    Open Behavior
                                </span>
                                <select
                                    value={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.value as AppOpenMode)}
                                    className="h-11 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3.5 text-[16px] text-[var(--text-primary)] sm:h-9 sm:px-3 sm:text-[13px]"
                                >
                                    <option value="new_tab">New Tab</option>
                                    <option value="same_tab">Same Tab</option>
                                    <option value="popup">Focused Window</option>
                                </select>
                            </label>
                        )}
                    </form.Field>
                </div>

                <div className="grid items-center gap-3.5 sm:grid-cols-2">
                    <form.Field name="tags">
                        {(field) => (
                            <label className="block">
                                <span className="mb-1.5 block text-xs font-medium text-[var(--text-secondary)]">
                                    Tags (comma-separated)
                                </span>
                                <input
                                    value={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.value)}
                                    placeholder="homelab, vm, admin"
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)] px-3 text-[13px] text-[var(--text-primary)]"
                                />
                            </label>
                        )}
                    </form.Field>

                    <form.Field name="favorite">
                        {(field) => (
                            <label className="mt-4 flex cursor-pointer items-center gap-2.5 rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/60 px-3 py-2 text-[13px] font-medium text-[var(--text-primary)]">
                                <input
                                    type="checkbox"
                                    checked={field.state.value}
                                    onChange={(e) => field.handleChange(e.target.checked)}
                                />
                                <Star className="h-3.5 w-3.5 text-[var(--status-warn)]" />
                                Pin to Favorites
                            </label>
                        )}
                    </form.Field>
                </div>

                {/* Collapsible Icon Customization (Auto Favicon by default so adding an app is effortless) */}
                <div className="overflow-hidden rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50">
                    <button
                        type="button"
                        onClick={() => setShowIconPicker((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between gap-2 px-3.5 py-2.5 text-left text-xs font-medium text-[var(--text-primary)] hover:bg-[var(--bg-hover)]/50"
                    >
                        <span className="flex items-center gap-2">
                            {showIconPicker ? (
                                <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            ) : (
                                <ChevronRight className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                            )}
                            <span>Icon Customization</span>
                        </span>
                        <span className="font-mono text-[11px] text-[var(--accent)]">
                            {icon.kind === "favicon" ? "Auto Favicon" : icon.kind}
                        </span>
                    </button>
                    {showIconPicker && (
                        <div className="border-t border-[var(--border-subtle)] p-3">
                            <form.Subscribe selector={(s) => [s.values.name, s.values.url] as const}>
                                {([liveName, liveUrl]) => (
                                    <IconPicker
                                        value={icon}
                                        onChange={setIcon}
                                        appName={liveName}
                                        appUrl={liveUrl}
                                    />
                                )}
                            </form.Subscribe>
                        </div>
                    )}
                </div>

                {/* Opt-in Health Monitoring */}
                <div className="space-y-2.5 rounded-[var(--radius-md)] border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5">
                    <label className="flex cursor-pointer items-center gap-2.5 text-[13px] font-medium text-[var(--text-primary)]">
                        <input
                            type="checkbox"
                            checked={healthEnabled}
                            onChange={(e) => setHealthEnabled(e.target.checked)}
                        />
                        <Activity className="h-4 w-4 text-[var(--accent)]" />
                        Enable opt-in availability health probe
                    </label>
                    {healthEnabled && (
                        <div className="grid gap-3 pt-1 sm:grid-cols-2">
                            <label className="block">
                                <span className="mb-1 block text-[var(--text-muted)]">Probe Type</span>
                                <select
                                    value={healthKind}
                                    onChange={(e) => setHealthKind(e.target.value as HealthCheckKind)}
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 text-xs"
                                >
                                    <option value="http">HTTP / HTTPS Status</option>
                                    <option value="tcp">TCP Port Connect</option>
                                </select>
                            </label>
                            <label className="block">
                                <span className="mb-1 block text-[var(--text-muted)]">
                                    Interval (seconds)
                                </span>
                                <input
                                    type="number"
                                    min={30}
                                    max={3600}
                                    value={intervalSecs}
                                    onChange={(e) => setIntervalSecs(Number(e.target.value))}
                                    className="h-9 w-full rounded-[var(--radius-sm)] border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 font-mono text-xs"
                                />
                            </label>
                            <label className="flex cursor-pointer items-center gap-2 text-xs text-[var(--text-secondary)] sm:col-span-2">
                                <input
                                    type="checkbox"
                                    checked={allowLan}
                                    onChange={(e) => setAllowLan(e.target.checked)}
                                />
                                Allow local LAN target (192.168.x.x / 10.x.x.x; loopback & metadata always
                                blocked)
                            </label>
                        </div>
                    )}
                </div>
            </form>
        </ModalDialog>
    );
}
