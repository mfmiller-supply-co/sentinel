import { useRef, useState, type ChangeEvent, type FormEvent } from "react";
import { Camera, Fingerprint, Laptop, Trash2, Upload, User } from "lucide-react";
import type { UpdateUserProfileRequest } from "../api/client";
import { LinkedDevicesPanel } from "./LinkedDevicesPanel";
import { PasskeyManagementPanel, PushAlertsPanel } from "./PwaManager";
import { UserAvatar } from "./UserAvatar";
import { Button, ModalDialog, SegmentedControl } from "./ui";

async function resizeAvatarToDataUrl(file: File): Promise<string> {
    const imgUrl = URL.createObjectURL(file);
    try {
        const img = await new Promise<HTMLImageElement>((resolve, reject) => {
            const el = new Image();
            el.onload = () => resolve(el);
            el.onerror = () => reject(new Error("Could not read image file"));
            el.src = imgUrl;
        });
        const side = Math.min(img.naturalWidth || img.width, img.naturalHeight || img.height);
        const sx = Math.max(0, Math.floor(((img.naturalWidth || img.width) - side) / 2));
        const sy = Math.max(0, Math.floor(((img.naturalHeight || img.height) - side) / 2));

        const targetSize = 256;
        const canvas = document.createElement("canvas");
        canvas.width = targetSize;
        canvas.height = targetSize;
        const ctx = canvas.getContext("2d");
        if (!ctx) throw new Error("Browser image processing unavailable");
        ctx.imageSmoothingEnabled = true;
        ctx.imageSmoothingQuality = "high";
        ctx.drawImage(img, sx, sy, side, side, 0, 0, targetSize, targetSize);

        const webp = canvas.toDataURL("image/webp", 0.86);
        if (webp.startsWith("data:image/webp;base64,") && webp.length < 280_000) {
            return webp;
        }
        return canvas.toDataURL("image/jpeg", 0.86);
    } finally {
        URL.revokeObjectURL(imgUrl);
    }
}

function ProfileEditorForm({
    initialUsername,
    initialDisplayName,
    initialAvatarUrl,
    onClose,
    onSave,
}: {
    initialUsername: string;
    initialDisplayName?: string | null;
    initialAvatarUrl?: string | null;
    onClose: () => void;
    onSave: (payload: UpdateUserProfileRequest) => Promise<void>;
}) {
    const fileInputRef = useRef<HTMLInputElement>(null);
    const [username, setUsername] = useState(initialUsername);
    const [displayName, setDisplayName] = useState(initialDisplayName ?? "");
    const [avatarPreview, setAvatarPreview] = useState<string | null>(initialAvatarUrl ?? null);
    const [avatarDirty, setAvatarDirty] = useState(false);
    const [busy, setBusy] = useState(false);
    const [error, setError] = useState<string | null>(null);

    const handleFilePick = async (e: ChangeEvent<HTMLInputElement>) => {
        const file = e.target.files?.[0];
        e.target.value = "";
        if (!file) return;
        if (!file.type.startsWith("image/")) {
            setError("Please select an image file (PNG, JPEG, WebP, or GIF).");
            return;
        }
        setError(null);
        try {
            const dataUrl = await resizeAvatarToDataUrl(file);
            setAvatarPreview(dataUrl);
            setAvatarDirty(true);
        } catch (err) {
            setError(err instanceof Error ? err.message : "Could not process profile photo");
        }
    };

    const handleSubmit = async (e: FormEvent) => {
        e.preventDefault();
        setError(null);
        const cleanUsername = username.trim();
        if (cleanUsername.length < 2 || cleanUsername.length > 48) {
            setError("Username must be between 2 and 48 characters.");
            return;
        }
        if (!/^[a-zA-Z0-9._-]+$/.test(cleanUsername)) {
            setError("Username may only contain letters, numbers, '.', '-', or '_'.");
            return;
        }
        setBusy(true);
        try {
            const payload: UpdateUserProfileRequest = {
                username: cleanUsername,
                display_name: displayName.trim(),
            };
            if (avatarDirty) {
                payload.avatar_data_url = avatarPreview ?? "";
            }
            await onSave(payload);
            onClose();
        } catch (err) {
            setError(err instanceof Error ? err.message : "Failed to save profile");
        } finally {
            setBusy(false);
        }
    };

    return (
        <form onSubmit={(e) => void handleSubmit(e)} className="space-y-4">
            {/* Profile Image Picker */}
            <div className="flex items-center gap-4 rounded-2xl border border-[var(--border-subtle)]/80 bg-[var(--bg-subtle)]/60 p-3.5">
                <div className="relative">
                    <UserAvatar
                        username={username || initialUsername}
                        displayName={displayName}
                        avatarUrl={avatarPreview}
                        size="xl"
                    />
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        aria-label="Upload profile photo"
                        className="absolute right-0 bottom-0 flex h-7 w-7 cursor-pointer items-center justify-center rounded-full border border-[var(--border-strong)] bg-[var(--accent)] text-[var(--accent-fg)] shadow-md transition hover:bg-[var(--accent-hover)] active:scale-95"
                    >
                        <Camera className="h-3.5 w-3.5" />
                    </button>
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                    <div className="text-[13px] font-semibold text-[var(--text-primary)]">Profile Photo</div>
                    <div className="text-[11.5px] text-[var(--text-muted)]">
                        Auto-cropped to a crisp square avatar and stored locally with your backups.
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                        <Button
                            type="button"
                            size="sm"
                            variant="secondary"
                            onClick={() => fileInputRef.current?.click()}
                        >
                            <Upload className="h-3.5 w-3.5" />
                            {avatarPreview ? "Change Photo" : "Upload Photo"}
                        </Button>
                        {avatarPreview && (
                            <Button
                                type="button"
                                size="sm"
                                variant="ghost"
                                onClick={() => {
                                    setAvatarPreview(null);
                                    setAvatarDirty(true);
                                }}
                            >
                                <Trash2 className="h-3.5 w-3.5" />
                                Remove
                            </Button>
                        )}
                    </div>
                </div>
                <input
                    ref={fileInputRef}
                    type="file"
                    accept="image/*"
                    onChange={(e) => void handleFilePick(e)}
                    className="hidden"
                />
            </div>

            <div>
                <label
                    htmlFor="profile-display-name"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                    Display Name (optional)
                </label>
                <input
                    id="profile-display-name"
                    type="text"
                    maxLength={64}
                    value={displayName}
                    onChange={(e) => setDisplayName(e.target.value)}
                    placeholder="e.g. Alex"
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
            </div>

            <div>
                <label
                    htmlFor="profile-username"
                    className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                >
                    Login Username
                </label>
                <input
                    id="profile-username"
                    type="text"
                    maxLength={48}
                    value={username}
                    onChange={(e) => setUsername(e.target.value)}
                    autoComplete="username"
                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 font-mono text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                />
                <p className="mt-1 text-[11px] text-[var(--text-muted)]">
                    Changing your username keeps you signed in — use the new username next time you log in.
                </p>
            </div>

            {error && (
                <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                    {error}
                </div>
            )}

            <div className="flex justify-end gap-2 pt-1">
                <Button type="button" variant="ghost" onClick={onClose}>
                    Cancel
                </Button>
                <Button type="submit" variant="primary" disabled={busy}>
                    {busy ? "Saving…" : "Save Profile"}
                </Button>
            </div>
        </form>
    );
}

export function ProfileEditorModal({
    open,
    onOpenChange,
    title = "Edit Profile",
    allowDeviceSecurity = false,
    initialUsername,
    initialDisplayName,
    initialAvatarUrl,
    onSave,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    title?: string;
    allowDeviceSecurity?: boolean;
    initialUsername: string;
    initialDisplayName?: string | null;
    initialAvatarUrl?: string | null;
    onSave: (payload: UpdateUserProfileRequest) => Promise<void>;
}) {
    const [tab, setTab] = useState<"profile" | "devices" | "security">("profile");

    return (
        <ModalDialog
            open={open}
            onOpenChange={(next) => {
                if (!next) setTab("profile");
                onOpenChange(next);
            }}
            title={title}
            description={
                allowDeviceSecurity
                    ? "Manage your profile, linked devices, Face ID / Touch ID passkeys, and alerts."
                    : "Update your display name, login username, and profile picture."
            }
            size={allowDeviceSecurity ? "md" : "sm"}
        >
            {open && (
                <div className="space-y-4">
                    {allowDeviceSecurity && (
                        <SegmentedControl
                            ariaLabel="Profile sections"
                            value={tab}
                            onChange={setTab}
                            size="sm"
                            options={[
                                {
                                    value: "profile",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <User className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            Profile
                                        </span>
                                    ),
                                },
                                {
                                    value: "devices",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Laptop className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            Devices
                                        </span>
                                    ),
                                },
                                {
                                    value: "security",
                                    label: (
                                        <span className="inline-flex items-center gap-1.5">
                                            <Fingerprint className="h-3.5 w-3.5 text-[var(--accent)]" />
                                            Security
                                        </span>
                                    ),
                                },
                            ]}
                        />
                    )}

                    <div className={!allowDeviceSecurity || tab === "profile" ? "" : "hidden"}>
                        <ProfileEditorForm
                            key={`${initialUsername}:${initialDisplayName ?? ""}:${initialAvatarUrl ? "img" : "none"}`}
                            initialUsername={initialUsername}
                            initialDisplayName={initialDisplayName}
                            initialAvatarUrl={initialAvatarUrl}
                            onClose={() => onOpenChange(false)}
                            onSave={onSave}
                        />
                    </div>
                    {allowDeviceSecurity && tab === "devices" && (
                        <div className="space-y-3">
                            <LinkedDevicesPanel compact showHouseholdToggle />
                            <div className="flex justify-end pt-1">
                                <Button variant="ghost" onClick={() => onOpenChange(false)}>
                                    Done
                                </Button>
                            </div>
                        </div>
                    )}
                    {allowDeviceSecurity && tab === "security" && (
                        <div className="space-y-3">
                            <PasskeyManagementPanel />
                            <PushAlertsPanel />
                            <div className="flex justify-end pt-1">
                                <Button variant="ghost" onClick={() => onOpenChange(false)}>
                                    Done
                                </Button>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </ModalDialog>
    );
}
