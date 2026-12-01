import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    AlertTriangle,
    CheckCircle2,
    CloudUpload,
    FolderOpen,
    HardDrive,
    Loader2,
    Plug,
    Save,
    ShieldCheck,
    Trash2,
} from "lucide-react";
import {
    api,
    type NasBackupConfigView,
    type NasBackupMode,
    type NasBackupTestResult,
    type SaveNasBackupRequest,
} from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, Section, formatBytes } from "./ui";

const MODE_LABELS: Array<{ id: NasBackupMode; label: string; hint: string }> = [
    {
        id: "synology_dsm",
        label: "Synology DSM",
        hint: "Uses DSM's built-in FileStation API (zero extra packages needed).",
    },
    {
        id: "webdav",
        label: "WebDAV",
        hint: "HTTP/HTTPS WebDAV server (Synology WebDAV, Nextcloud, TrueNAS).",
    },
    {
        id: "local_mount",
        label: "Mounted Folder",
        hint: "Copy directly to an NFS/SMB share mounted on this Linux host.",
    },
];

function SynologyBackupForm({ initial }: { initial: NasBackupConfigView }) {
    const qc = useQueryClient();
    const [mode, setMode] = useState<NasBackupMode>(initial.mode);
    const [hostUrl, setHostUrl] = useState(initial.host_url || "");
    const [username, setUsername] = useState(initial.username);
    const [password, setPassword] = useState("");
    const [folderPath, setFolderPath] = useState(initial.folder_path || "/backups/sentinel");
    const [manualsFolderPath, setManualsFolderPath] = useState(initial.manuals_folder_path || "");
    const [acceptInvalidCerts, setAcceptInvalidCerts] = useState(initial.accept_invalid_certs);
    const [autoDaily, setAutoDaily] = useState(initial.auto_daily);
    const [keepBackups, setKeepBackups] = useState(initial.keep_backups || 14);
    const [testResult, setTestResult] = useState<NasBackupTestResult | null>(null);
    const [banner, setBanner] = useState<{ tone: "ok" | "err"; text: string } | null>(null);
    const [confirmRemove, setConfirmRemove] = useState(false);

    const buildPayload = (): SaveNasBackupRequest => ({
        enabled: true,
        mode,
        host_url: hostUrl.trim(),
        username: username.trim(),
        password: password.trim() ? password.trim() : undefined,
        folder_path: folderPath.trim() || "/backups/sentinel",
        manuals_folder_path: manualsFolderPath.trim() ? manualsFolderPath.trim() : "",
        accept_invalid_certs: acceptInvalidCerts,
        auto_daily: autoDaily,
        keep_backups: Math.max(1, Math.min(90, keepBackups)),
    });

    const saveMut = useMutation({
        mutationFn: api.saveNasBackup,
        onSuccess: (saved) => {
            setPassword("");
            const msg = `Saved Synology NAS target (${saved.folder_path})${saved.auto_daily ? " · daily auto-sync enabled." : "."}`;
            setBanner({ tone: "ok", text: msg });
            toast.ok("NAS backup settings saved");
            void qc.invalidateQueries({ queryKey: ["nas-backup"] });
        },
        onError: (err) => {
            const msg = err instanceof Error ? err.message : "Failed to save NAS settings";
            setBanner({ tone: "err", text: msg });
            toast.err(msg);
        },
    });

    const testMut = useMutation({
        mutationFn: () => api.testNasBackup(buildPayload()),
        onSuccess: (res) => {
            setTestResult(res);
            setBanner(null);
        },
        onError: (err) => {
            setTestResult({
                ok: false,
                message: err instanceof Error ? err.message : "Connection test failed",
                shares: [],
            });
        },
    });

    const runMut = useMutation({
        mutationFn: async () => {
            // Save current form first if needed, then trigger backup immediately
            await api.saveNasBackup(buildPayload());
            return api.runNasBackupNow();
        },
        onSuccess: (res) => {
            setPassword("");
            const msg = `Backed up ${formatBytes(res.size_bytes)} to ${res.destination}`;
            setBanner({ tone: "ok", text: msg });
            toast.ok(msg);
            void qc.invalidateQueries({ queryKey: ["nas-backup"] });
        },
        onError: (err) => {
            const msg = err instanceof Error ? err.message : "NAS backup failed";
            setBanner({ tone: "err", text: msg });
            toast.err(msg);
        },
    });

    const syncManualsMut = useMutation({
        mutationFn: async () => {
            await api.saveNasBackup(buildPayload());
            const target =
                manualsFolderPath.trim() ||
                `${(folderPath.trim() || "/backups/sentinel").replace(/\/+$/, "")}/manuals`;
            return api.houseSyncManualsWithNas(target);
        },
        onSuccess: (res) => {
            setPassword("");
            setManualsFolderPath(res.folder_path);
            setBanner({ tone: "ok", text: res.message });
            toast.ok(res.message);
            void qc.invalidateQueries({ queryKey: ["nas-backup"] });
            void qc.invalidateQueries({ queryKey: ["house-documents"] });
            void qc.invalidateQueries({ queryKey: ["house-overview"] });
        },
        onError: (err) => {
            const msg = err instanceof Error ? err.message : "Manuals NAS sync failed";
            setBanner({ tone: "err", text: msg });
            toast.err(msg);
        },
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteNasBackup,
        onSuccess: () => {
            setConfirmRemove(false);
            setTestResult(null);
            setBanner({ tone: "ok", text: "Disconnected Synology NAS backup target." });
            toast.info("Disconnected NAS backup target");
            void qc.invalidateQueries({ queryKey: ["nas-backup"] });
        },
    });

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        setBanner(null);
        saveMut.mutate(buildPayload());
    };

    const currentModeMeta = MODE_LABELS.find((m) => m.id === mode) ?? MODE_LABELS[0]!;

    return (
        <div className="space-y-4">
            {/* Live Off-Box Backup Status Banner */}
            {initial.configured && initial.enabled && (
                <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3.5 py-2.5 text-xs">
                    <div className="flex items-center gap-2">
                        <HardDrive className="h-4 w-4 text-[var(--accent)]" />
                        <div>
                            <div className="font-semibold text-[var(--text-primary)]">
                                {initial.last_backup_at
                                    ? `Last synced ${new Date(initial.last_backup_at).toLocaleString()}`
                                    : "Target configured · waiting for first backup"}
                            </div>
                            <div className="text-[11px] text-[var(--text-muted)]">
                                {initial.last_backup_filename
                                    ? `${initial.last_backup_filename}${
                                          initial.last_backup_bytes
                                              ? ` · ${formatBytes(initial.last_backup_bytes)}`
                                              : ""
                                      }`
                                    : `${initial.host_url || initial.folder_path}`}
                            </div>
                        </div>
                    </div>
                    <div className="flex items-center gap-1.5">
                        {initial.auto_daily && <Badge tone="ok">Daily Auto-Sync</Badge>}
                        <Badge
                            tone={
                                initial.last_status === "ok"
                                    ? "ok"
                                    : initial.last_status === "error"
                                      ? "err"
                                      : "neutral"
                            }
                        >
                            {initial.last_status === "ok"
                                ? "Healthy"
                                : initial.last_status === "error"
                                  ? "Last Run Failed"
                                  : "Ready"}
                        </Badge>
                    </div>
                </div>
            )}

            {initial.last_error && !banner && (
                <div className="flex items-start gap-2 rounded-xl border border-[var(--status-err)]/30 bg-[var(--status-err-bg)] px-3.5 py-2.5 text-xs text-[var(--status-err)]">
                    <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                    <span>Last error: {initial.last_error}</span>
                </div>
            )}

            {/* Mode Switcher */}
            <div className="space-y-1.5">
                <div className="inline-flex flex-wrap rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-1">
                    {MODE_LABELS.map((item) => (
                        <button
                            key={item.id}
                            type="button"
                            onClick={() => {
                                setMode(item.id);
                                setTestResult(null);
                            }}
                            className={`min-h-[34px] cursor-pointer rounded-lg px-3 text-xs font-semibold transition ${
                                mode === item.id
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            {item.label}
                        </button>
                    ))}
                </div>
                <p className="text-[11.5px] text-[var(--text-muted)]">{currentModeMeta.hint}</p>
            </div>

            <form onSubmit={handleSubmit} className="space-y-3.5">
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    {mode !== "local_mount" && (
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                {mode === "synology_dsm" ? "Synology DSM URL" : "WebDAV Server URL"}
                            </label>
                            <input
                                type="url"
                                value={hostUrl}
                                onChange={(e) => setHostUrl(e.target.value)}
                                placeholder={
                                    mode === "synology_dsm"
                                        ? "https://nas.local:5001"
                                        : "https://nas.local:5006"
                                }
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>
                    )}

                    <div className={mode === "local_mount" ? "sm:col-span-2" : ""}>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            {mode === "local_mount" ? "Mounted Backup Folder Path" : "Backups Shared Folder"}
                        </label>
                        <input
                            type="text"
                            value={folderPath}
                            onChange={(e) => setFolderPath(e.target.value)}
                            placeholder={
                                mode === "local_mount" ? "/mnt/synology/sentinel" : "/backups/sentinel"
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                    </div>

                    <div className="sm:col-span-2">
                        <label className="mb-1 flex items-center justify-between gap-2 text-xs font-medium text-[var(--text-secondary)]">
                            <span>House Manuals Folder (PDF Sync)</span>
                            <span className="text-[11px] font-normal text-[var(--text-muted)]">
                                Two-way sync with House → Manuals
                            </span>
                        </label>
                        <input
                            type="text"
                            value={manualsFolderPath}
                            onChange={(e) => setManualsFolderPath(e.target.value)}
                            placeholder={
                                mode === "local_mount"
                                    ? "/mnt/synology/sentinel/manuals"
                                    : `${(folderPath.trim() || "/backups/sentinel").replace(/\/+$/, "")}/manuals`
                            }
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                        />
                        {initial.last_manuals_sync_summary && (
                            <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                                {initial.last_manuals_sync_summary}
                            </p>
                        )}
                    </div>

                    {mode !== "local_mount" && (
                        <>
                            <div>
                                <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                    Username
                                </label>
                                <input
                                    type="text"
                                    value={username}
                                    onChange={(e) => setUsername(e.target.value)}
                                    placeholder="sentinel-backup"
                                    autoComplete="off"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                            <div>
                                <label className="mb-1 flex items-center justify-between text-xs font-medium text-[var(--text-secondary)]">
                                    <span>Password</span>
                                    {initial.has_password && (
                                        <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--status-ok)]">
                                            <ShieldCheck className="h-3 w-3" />
                                            Encrypted in vault
                                        </span>
                                    )}
                                </label>
                                <input
                                    type="password"
                                    value={password}
                                    onChange={(e) => setPassword(e.target.value)}
                                    placeholder={
                                        initial.has_password
                                            ? "Leave blank to keep saved password"
                                            : "DSM password"
                                    }
                                    autoComplete="new-password"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                        </>
                    )}
                </div>

                {/* Clickable Discovered Synology Shares (populated after clicking Test Connection!) */}
                {testResult && (
                    <div
                        className={`space-y-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                            testResult.ok
                                ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "border-[var(--status-warn)]/35 bg-[var(--status-warn-bg)] text-[var(--status-warn)]"
                        }`}
                    >
                        <div className="flex items-start gap-2">
                            {testResult.ok ? (
                                <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
                            ) : (
                                <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                            )}
                            <span>{testResult.message}</span>
                        </div>
                        {testResult.shares.length > 0 && (
                            <div className="flex flex-wrap items-center gap-1.5 pt-1">
                                <span className="text-[11px] opacity-85">Pick a shared folder:</span>
                                {testResult.shares.map((share) => (
                                    <button
                                        key={share}
                                        type="button"
                                        onClick={() => setFolderPath(`${share}/sentinel`)}
                                        className="inline-flex cursor-pointer items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1 font-mono text-[11px] font-medium text-[var(--text-primary)] transition hover:border-[var(--accent)] hover:text-[var(--accent)]"
                                    >
                                        <FolderOpen className="h-3 w-3" />
                                        {share}/sentinel
                                    </button>
                                ))}
                            </div>
                        )}
                    </div>
                )}

                {banner && (
                    <div
                        className={`flex items-center gap-2 rounded-xl border px-3.5 py-2.5 text-xs ${
                            banner.tone === "ok"
                                ? "border-[var(--status-ok)]/35 bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                : "border-[var(--status-err)]/35 bg-[var(--status-err-bg)] text-[var(--status-err)]"
                        }`}
                    >
                        {banner.tone === "ok" ? (
                            <CheckCircle2 className="h-4 w-4 shrink-0" />
                        ) : (
                            <AlertTriangle className="h-4 w-4 shrink-0" />
                        )}
                        <span>{banner.text}</span>
                    </div>
                )}

                {/* Schedule & Retention Controls */}
                <div className="flex flex-wrap items-center gap-x-5 gap-y-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                    <label className="inline-flex cursor-pointer items-center gap-2">
                        <input
                            type="checkbox"
                            checked={autoDaily}
                            onChange={(e) => setAutoDaily(e.target.checked)}
                            className="h-4 w-4 rounded accent-[var(--accent)]"
                        />
                        <span>Auto-sync daily backups</span>
                    </label>

                    {mode !== "local_mount" && (
                        <label className="inline-flex cursor-pointer items-center gap-2">
                            <input
                                type="checkbox"
                                checked={acceptInvalidCerts}
                                onChange={(e) => setAcceptInvalidCerts(e.target.checked)}
                                className="h-4 w-4 rounded accent-[var(--accent)]"
                            />
                            <span>Allow self-signed LAN HTTPS</span>
                        </label>
                    )}

                    <label className="inline-flex items-center gap-2">
                        <span>Keep last</span>
                        <input
                            type="number"
                            min={1}
                            max={90}
                            value={keepBackups}
                            onChange={(e) => setKeepBackups(Number(e.target.value) || 14)}
                            className="w-16 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2 py-1 text-center font-mono text-xs text-[var(--text-primary)]"
                        />
                        <span>backups</span>
                    </label>
                </div>

                {/* Action Row */}
                <div className="flex flex-wrap items-center justify-between gap-2 pt-1">
                    <div className="flex flex-wrap items-center gap-2">
                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={testMut.isPending}
                            onClick={() => testMut.mutate()}
                        >
                            {testMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <Plug className="h-3.5 w-3.5" />
                            )}
                            Test Connection
                        </Button>

                        <Button type="submit" size="sm" variant="secondary" disabled={saveMut.isPending}>
                            <Save className="h-3.5 w-3.5" />
                            {saveMut.isPending ? "Saving..." : "Save Settings"}
                        </Button>

                        <Button
                            size="sm"
                            variant="primary"
                            disabled={runMut.isPending}
                            onClick={() => runMut.mutate()}
                        >
                            {runMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <CloudUpload className="h-3.5 w-3.5" />
                            )}
                            {runMut.isPending ? "Uploading..." : "Back Up Now"}
                        </Button>

                        <Button
                            size="sm"
                            variant="secondary"
                            disabled={syncManualsMut.isPending}
                            onClick={() => syncManualsMut.mutate()}
                        >
                            {syncManualsMut.isPending ? (
                                <Loader2 className="h-3.5 w-3.5 animate-spin" />
                            ) : (
                                <HardDrive className="h-3.5 w-3.5" />
                            )}
                            {syncManualsMut.isPending ? "Syncing Manuals..." : "Sync Manuals Folder"}
                        </Button>
                    </div>

                    {initial.configured &&
                        initial.enabled &&
                        (confirmRemove ? (
                            <div className="flex items-center gap-1.5">
                                <Button
                                    size="sm"
                                    variant="danger"
                                    disabled={deleteMut.isPending}
                                    onClick={() => deleteMut.mutate()}
                                >
                                    Confirm Disconnect
                                </Button>
                                <Button size="sm" variant="ghost" onClick={() => setConfirmRemove(false)}>
                                    Cancel
                                </Button>
                            </div>
                        ) : (
                            <Button
                                size="sm"
                                variant="ghost"
                                onClick={() => setConfirmRemove(true)}
                                className="text-[var(--text-muted)] hover:text-[var(--status-err)]"
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                            </Button>
                        ))}
                </div>
            </form>
        </div>
    );
}

export function SynologyBackupCard() {
    const { data, isLoading } = useQuery({
        queryKey: ["nas-backup"],
        queryFn: api.getNasBackup,
    });

    return (
        <Section
            title="Synology NAS Off-Box Backups"
            subtitle="Push encrypted-at-rest consistent SQLite snapshots straight to your Synology NAS with automatic rotation."
            actions={
                data?.configured && data.enabled ? (
                    <Badge tone="ok">Connected</Badge>
                ) : (
                    <Badge tone="neutral">Optional</Badge>
                )
            }
        >
            {isLoading || !data ? (
                <div className="h-36 animate-pulse rounded-xl bg-[var(--bg-subtle)]/40" />
            ) : (
                <SynologyBackupForm
                    key={`${data.configured}-${data.host_url}-${data.folder_path}-${data.manuals_folder_path ?? ""}-${data.last_backup_at ?? ""}-${data.last_manuals_sync_at ?? ""}`}
                    initial={data}
                />
            )}
        </Section>
    );
}
