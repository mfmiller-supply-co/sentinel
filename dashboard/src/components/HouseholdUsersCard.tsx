import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Baby,
    KeyRound,
    Lightbulb,
    LogOut,
    Pencil,
    ShieldCheck,
    Trash2,
    UserPlus,
    Users,
} from "lucide-react";
import {
    api,
    type HouseholdMemberSummary,
    type SaveHouseholdMemberRequest,
    type UpdateUserProfileRequest,
    type UserAccountSummary,
} from "../api/client";
import { roleColorToBadgeTone, useSession } from "../auth/useSession";
import { toast } from "../store/toastStore";
import { MemberDevicesModal, MemberKindBadge } from "./DeviceAssignmentEditor";
import { ProfileEditorModal } from "./ProfileEditorModal";
import { UserAvatar } from "./UserAvatar";
import { Badge, Button, ModalDialog, Section } from "./ui";

const FAMILY_EMOJIS = ["🧸", "🚀", "🦕", "🦄", "⚽", "🎮", "🐾", "🙂", "🏡"];

export function HouseholdUsersCard() {
    const qc = useQueryClient();
    const { isAdmin, updateMyProfile } = useSession();

    const { data: users = [], isLoading } = useQuery({
        queryKey: ["users"],
        queryFn: api.listUsers,
    });
    const { data: roles = [] } = useQuery({
        queryKey: ["roles"],
        queryFn: api.listRoles,
    });
    const { data: householdMembers = [] } = useQuery({
        queryKey: ["household-members"],
        queryFn: api.listHouseholdMembers,
    });
    const { data: resources = [] } = useQuery({
        queryKey: ["resources"],
        queryFn: api.listResources,
    });

    const resourceNameById = new Map(resources.map((r) => [r.id, r.name]));
    const memberById = new Map(householdMembers.map((m) => [m.id, m]));
    const familyProfiles = householdMembers.filter((m) => !m.has_account);

    const [addOpen, setAddOpen] = useState(false);
    const [familyModalOpen, setFamilyModalOpen] = useState(false);
    const [editingFamily, setEditingFamily] = useState<HouseholdMemberSummary | null>(null);
    const [famName, setFamName] = useState("");
    const [famKind, setFamKind] = useState<"child" | "family" | "pet" | "guest">("child");
    const [famEmoji, setFamEmoji] = useState("🧸");
    const [famRoom, setFamRoom] = useState("");
    const [famNicknames, setFamNicknames] = useState("");
    const [assignMember, setAssignMember] = useState<HouseholdMemberSummary | null>(null);
    const [newUsername, setNewUsername] = useState("");
    const [newPassword, setNewPassword] = useState("");
    const [newPasswordConfirm, setNewPasswordConfirm] = useState("");
    const [newRoleId, setNewRoleId] = useState("resident");
    const [formError, setFormError] = useState<string | null>(null);
    const [notice, setNotice] = useState<string | null>(null);

    const [pwTarget, setPwTarget] = useState<UserAccountSummary | null>(null);
    const [resetPw, setResetPw] = useState("");
    const [resetPwConfirm, setResetPwConfirm] = useState("");
    const [resetError, setResetError] = useState<string | null>(null);

    const [profileTarget, setProfileTarget] = useState<UserAccountSummary | null>(null);

    const createMut = useMutation({
        mutationFn: api.createUser,
        onSuccess: (created) => {
            setAddOpen(false);
            setNewUsername("");
            setNewPassword("");
            setNewPasswordConfirm("");
            setNewRoleId("resident");
            setFormError(null);
            setNotice(
                `Created household account "${created.username}" (${created.role_name}). They can sign in immediately.`,
            );
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["roles"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => setFormError(err instanceof Error ? err.message : "Failed to create user"),
    });

    const roleMut = useMutation({
        mutationFn: ({ id, roleId }: { id: string; roleId: string }) => api.updateUserRole(id, roleId),
        onSuccess: (updated) => {
            toast.ok(`${updated.display_name || updated.username} is now ${updated.role_name}`);
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["roles"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to update role"),
    });

    const resetMut = useMutation({
        mutationFn: ({ id, password }: { id: string; password: string }) =>
            api.resetUserPassword(id, password),
        onSuccess: () => {
            const uname = pwTarget?.username ?? "user";
            setPwTarget(null);
            setResetPw("");
            setResetPwConfirm("");
            setResetError(null);
            setNotice(`Updated password for "${uname}".`);
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => setResetError(err instanceof Error ? err.message : "Failed to update password"),
    });

    const revokeMut = useMutation({
        mutationFn: (u: UserAccountSummary) => api.revokeUserSessions(u.id),
        onSuccess: (_res, u) => {
            toast.ok(`Signed out all devices for ${u.username}`);
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to revoke sessions"),
    });

    const deleteMut = useMutation({
        mutationFn: api.deleteUser,
        onSuccess: () => {
            setNotice("Removed household account and revoked its active sessions.");
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["household-members"] });
            void qc.invalidateQueries({ queryKey: ["roles"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => setNotice(err instanceof Error ? err.message : "Failed to delete user"),
    });

    const saveFamilyMut = useMutation({
        mutationFn: async (payload: SaveHouseholdMemberRequest) => {
            if (editingFamily) {
                return api.updateHouseholdMember(editingFamily.id, payload);
            }
            return api.createHouseholdMember(payload);
        },
        onSuccess: (saved) => {
            setFamilyModalOpen(false);
            setEditingFamily(null);
            toast.ok(
                editingFamily
                    ? `Updated ${saved.name}`
                    : `Added ${saved.name} (${saved.member_kind}, no login account)`,
            );
            void qc.invalidateQueries({ queryKey: ["household-members"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not save profile"),
    });

    const deleteFamilyMut = useMutation({
        mutationFn: (id: string) => api.deleteHouseholdMember(id),
        onSuccess: () => {
            toast.ok("Removed family profile");
            void qc.invalidateQueries({ queryKey: ["household-members"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Could not remove profile"),
    });

    const openAddFamily = () => {
        setEditingFamily(null);
        setFamName("");
        setFamKind("child");
        setFamEmoji("🧸");
        setFamRoom("");
        setFamNicknames("");
        setFamilyModalOpen(true);
    };

    const openEditFamily = (m: HouseholdMemberSummary) => {
        setEditingFamily(m);
        setFamName(m.name);
        setFamKind(
            m.member_kind === "pet" || m.member_kind === "guest" || m.member_kind === "family"
                ? m.member_kind
                : "child",
        );
        setFamEmoji(m.avatar_emoji || "🧸");
        setFamRoom(m.room_hint ?? "");
        setFamNicknames(m.nicknames.join(", "));
        setFamilyModalOpen(true);
    };

    const submitFamilyProfile = (e: FormEvent) => {
        e.preventDefault();
        const trimmed = famName.trim();
        if (trimmed.length < 2) {
            toast.err("Enter a name (at least 2 characters)");
            return;
        }
        const nicks = famNicknames
            .split(",")
            .map((s) => s.trim())
            .filter((s) => s.length >= 2);
        saveFamilyMut.mutate({
            name: trimmed,
            member_kind: famKind,
            avatar_emoji: famEmoji,
            room_hint: famRoom.trim() || null,
            nicknames: nicks,
        });
    };

    const submitNewUser = (e: FormEvent) => {
        e.preventDefault();
        setFormError(null);
        const clean = newUsername.trim();
        if (clean.length < 2) {
            setFormError("Username must be at least 2 characters.");
            return;
        }
        if (newPassword.length < 8) {
            setFormError("Password must be at least 8 characters.");
            return;
        }
        if (newPassword !== newPasswordConfirm) {
            setFormError("Passwords do not match.");
            return;
        }
        createMut.mutate({ username: clean, password: newPassword, role_id: newRoleId });
    };

    const submitResetPw = (e: FormEvent) => {
        e.preventDefault();
        if (!pwTarget) return;
        setResetError(null);
        if (resetPw.length < 8) {
            setResetError("Password must be at least 8 characters.");
            return;
        }
        if (resetPw !== resetPwConfirm) {
            setResetError("Passwords do not match.");
            return;
        }
        resetMut.mutate({ id: pwTarget.id, password: resetPw });
    };

    const handleSaveProfile = async (payload: UpdateUserProfileRequest) => {
        if (!profileTarget) return;
        if (profileTarget.is_current_user) {
            await updateMyProfile(payload);
        } else {
            await api.updateUserProfile(profileTarget.id, payload);
            await qc.invalidateQueries({ queryKey: ["users"] });
            toast.ok(`Updated profile for ${payload.username ?? profileTarget.username}`);
        }
    };

    return (
        <>
            <Section
                title="Household Members"
                subtitle="Manage login accounts and child/family profiles (no account needed), and assign lights, room sensors, and devices to each person."
                actions={
                    <div className="flex flex-wrap items-center gap-1.5">
                        <Button size="sm" variant="secondary" onClick={openAddFamily}>
                            <Baby className="h-3.5 w-3.5 text-[var(--accent)]" />
                            <span>Add Child / Family</span>
                        </Button>
                        {isAdmin && (
                            <Button
                                size="sm"
                                variant="primary"
                                onClick={() => {
                                    setFormError(null);
                                    setAddOpen(true);
                                }}
                            >
                                <UserPlus className="h-3.5 w-3.5" /> Add Account
                            </Button>
                        )}
                    </div>
                }
            >
                {notice && (
                    <div className="mb-3 rounded-xl bg-[var(--status-ok-bg)] px-3 py-2 text-xs text-[var(--status-ok)]">
                        {notice}
                    </div>
                )}

                {isLoading ? (
                    <p className="text-xs text-[var(--text-muted)]">Loading accounts…</p>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                        {users.map((u) => {
                            const primaryLabel = u.display_name?.trim() || u.username;
                            const canEditProfile = isAdmin || u.is_current_user;
                            return (
                                <div
                                    key={u.id}
                                    className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 p-3.5"
                                >
                                    <div className="flex items-start justify-between gap-3">
                                        <div className="flex min-w-0 items-center gap-3">
                                            <UserAvatar
                                                username={u.username}
                                                displayName={u.display_name}
                                                avatarUrl={u.avatar_data_url}
                                                size="md"
                                            />
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                        {primaryLabel}
                                                    </span>
                                                    {u.is_current_user && <Badge tone="accent">You</Badge>}
                                                    <Badge tone={roleColorToBadgeTone(u.role_color)}>
                                                        {u.role_name}
                                                    </Badge>
                                                </div>
                                                <div className="mt-0.5 flex flex-wrap items-center gap-1.5 text-[11px] text-[var(--text-muted)]">
                                                    <span className="font-mono">@{u.username}</span>
                                                    <span>·</span>
                                                    <ShieldCheck className="h-3 w-3 text-[var(--status-ok)]" />
                                                    <span>
                                                        {u.active_sessions > 0
                                                            ? `${u.active_sessions} active ${
                                                                  u.active_sessions === 1
                                                                      ? "session"
                                                                      : "sessions"
                                                              }`
                                                            : `Added ${new Date(u.created_at).toLocaleDateString()}`}
                                                    </span>
                                                </div>
                                            </div>
                                        </div>
                                    </div>

                                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                        {(() => {
                                            const hm = memberById.get(u.id);
                                            const assignedNames = (hm?.assigned_resource_ids ?? [])
                                                .map((rid) => resourceNameById.get(rid))
                                                .filter((n): n is string => Boolean(n));
                                            return assignedNames.length > 0 ? (
                                                <div className="flex w-full flex-wrap items-center gap-1 pb-1">
                                                    {assignedNames.slice(0, 5).map((name) => (
                                                        <span
                                                            key={name}
                                                            className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
                                                        >
                                                            <Lightbulb className="h-2.5 w-2.5" />
                                                            {name}
                                                        </span>
                                                    ))}
                                                    {assignedNames.length > 5 && (
                                                        <span className="text-[10.5px] text-[var(--text-muted)]">
                                                            +{assignedNames.length - 5} more
                                                        </span>
                                                    )}
                                                </div>
                                            ) : null;
                                        })()}
                                        {/* Inline Role Selector */}
                                        {isAdmin && roles.length > 0 ? (
                                            <select
                                                aria-label={`Role for ${u.username}`}
                                                value={u.role_id}
                                                disabled={roleMut.isPending || u.is_current_user}
                                                title={
                                                    u.is_current_user
                                                        ? "Use Inspect as Role below to preview another role safely"
                                                        : `Change role for ${u.username}`
                                                }
                                                onChange={(e) =>
                                                    roleMut.mutate({ id: u.id, roleId: e.target.value })
                                                }
                                                className="h-8 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-[12px] font-medium text-[var(--text-primary)] outline-none focus:border-[var(--accent)] disabled:cursor-not-allowed disabled:opacity-60"
                                            >
                                                {roles.map((r) => (
                                                    <option key={r.id} value={r.id}>
                                                        {r.name}
                                                    </option>
                                                ))}
                                            </select>
                                        ) : (
                                            <span className="text-[11.5px] text-[var(--text-muted)]">
                                                Role: {u.role_name}
                                            </span>
                                        )}

                                        <div className="flex shrink-0 items-center gap-1.5">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                title={`Assign lights, sensors & devices to ${primaryLabel}`}
                                                onClick={() => {
                                                    const hm = memberById.get(u.id);
                                                    setAssignMember(
                                                        hm ?? {
                                                            id: u.id,
                                                            name: primaryLabel,
                                                            username: u.username,
                                                            member_kind: "account",
                                                            has_account: true,
                                                            role_name: u.role_name,
                                                            avatar_data_url: u.avatar_data_url,
                                                            nicknames: [],
                                                            assigned_resource_ids: [],
                                                        },
                                                    );
                                                }}
                                            >
                                                <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                <span className="hidden sm:inline">Devices</span>
                                            </Button>
                                            {canEditProfile && (
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    title={`Edit profile & avatar for ${u.username}`}
                                                    onClick={() => setProfileTarget(u)}
                                                >
                                                    <Pencil className="h-3.5 w-3.5" />
                                                </Button>
                                            )}
                                            {isAdmin && u.active_sessions > 0 && (
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    title={`Sign out all devices for ${u.username}`}
                                                    disabled={revokeMut.isPending}
                                                    onClick={() => revokeMut.mutate(u)}
                                                >
                                                    <LogOut className="h-3.5 w-3.5" />
                                                </Button>
                                            )}
                                            {isAdmin && (
                                                <Button
                                                    size="sm"
                                                    variant="secondary"
                                                    title="Change password"
                                                    onClick={() => {
                                                        setPwTarget(u);
                                                        setResetPw("");
                                                        setResetPwConfirm("");
                                                        setResetError(null);
                                                    }}
                                                >
                                                    <KeyRound className="h-3.5 w-3.5" />
                                                </Button>
                                            )}
                                            {isAdmin && !u.is_current_user && users.length > 1 && (
                                                <Button
                                                    size="sm"
                                                    variant="danger"
                                                    title={`Remove ${u.username}`}
                                                    disabled={deleteMut.isPending}
                                                    onClick={() => deleteMut.mutate(u.id)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </Button>
                                            )}
                                        </div>
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}

                {/* Child, Family & Pet Profiles (No Login Account Needed) */}
                <div className="mt-4 space-y-2.5 border-t border-[var(--border-subtle)]/70 pt-4">
                    <div className="flex items-center justify-between gap-2">
                        <div>
                            <h3 className="text-[13px] font-semibold text-[var(--text-primary)]">
                                Family &amp; Child Profiles (No Account)
                            </h3>
                            <p className="text-[11.5px] text-[var(--text-muted)]">
                                Add kids, family members, or pets without creating a login so you can assign
                                their bedroom lamps, room sensors, or cameras.
                            </p>
                        </div>
                    </div>

                    {familyProfiles.length === 0 ? (
                        <div className="flex flex-wrap items-center justify-between gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-canvas)]/45 px-3.5 py-3 text-xs text-[var(--text-muted)]">
                            <span>
                                No child or non-account family profiles yet. Add one to ask things like{" "}
                                <strong className="text-[var(--text-secondary)]">
                                    “How hot is Freddy’s room?”
                                </strong>
                            </span>
                            <Button size="sm" variant="secondary" onClick={openAddFamily}>
                                <Baby className="h-3.5 w-3.5 text-[var(--accent)]" />
                                <span>Add Child / Family</span>
                            </Button>
                        </div>
                    ) : (
                        <div className="grid gap-3 sm:grid-cols-2">
                            {familyProfiles.map((m) => {
                                const assignedNames = m.assigned_resource_ids
                                    .map((rid) => resourceNameById.get(rid))
                                    .filter((n): n is string => Boolean(n));
                                return (
                                    <div
                                        key={m.id}
                                        className="flex flex-col justify-between gap-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5"
                                    >
                                        <div className="flex items-start gap-3">
                                            <div className="flex h-10 w-10 shrink-0 items-center justify-center rounded-full border border-[var(--accent)]/30 bg-[var(--accent-soft)]/55 text-lg">
                                                {m.avatar_emoji || "🧸"}
                                            </div>
                                            <div className="min-w-0 flex-1">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <span className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                        {m.name}
                                                    </span>
                                                    <MemberKindBadge kind={m.member_kind} />
                                                </div>
                                                <div className="mt-0.5 text-[11px] text-[var(--text-muted)]">
                                                    {m.room_hint
                                                        ? `Room: ${m.room_hint}`
                                                        : "No login required"}
                                                    {m.nicknames.length > 0
                                                        ? ` · aka ${m.nicknames.join(", ")}`
                                                        : ""}
                                                </div>
                                                {assignedNames.length > 0 && (
                                                    <div className="mt-2 flex flex-wrap gap-1">
                                                        {assignedNames.slice(0, 5).map((name) => (
                                                            <span
                                                                key={name}
                                                                className="inline-flex items-center gap-1 rounded-full bg-[var(--accent-soft)]/50 px-2 py-0.5 text-[10.5px] font-medium text-[var(--accent)]"
                                                            >
                                                                <Lightbulb className="h-2.5 w-2.5" />
                                                                {name}
                                                            </span>
                                                        ))}
                                                        {assignedNames.length > 5 && (
                                                            <span className="text-[10.5px] text-[var(--text-muted)]">
                                                                +{assignedNames.length - 5} more
                                                            </span>
                                                        )}
                                                    </div>
                                                )}
                                            </div>
                                        </div>

                                        <div className="flex items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                            <Button
                                                size="sm"
                                                variant="secondary"
                                                onClick={() => setAssignMember(m)}
                                            >
                                                <Lightbulb className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                <span>
                                                    Assign Devices
                                                    {assignedNames.length > 0
                                                        ? ` (${assignedNames.length})`
                                                        : ""}
                                                </span>
                                            </Button>
                                            <div className="flex items-center gap-1.5">
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    title={`Edit ${m.name}`}
                                                    onClick={() => openEditFamily(m)}
                                                >
                                                    <Pencil className="h-3.5 w-3.5" />
                                                </Button>
                                                <Button
                                                    size="sm"
                                                    variant="danger"
                                                    title={`Remove ${m.name}`}
                                                    disabled={deleteFamilyMut.isPending}
                                                    onClick={() => deleteFamilyMut.mutate(m.id)}
                                                >
                                                    <Trash2 className="h-3.5 w-3.5" />
                                                </Button>
                                            </div>
                                        </div>
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </div>

                <div className="mt-3 flex items-center gap-2 text-[11.5px] text-[var(--text-muted)]">
                    <Users className="h-3.5 w-3.5 text-[var(--accent)]" />
                    <span>
                        {users.length} login {users.length === 1 ? "account" : "accounts"} ·{" "}
                        {familyProfiles.length} family {familyProfiles.length === 1 ? "profile" : "profiles"}{" "}
                        · Passwords are hashed locally with Argon2id.
                    </span>
                </div>
            </Section>

            <ModalDialog
                open={addOpen}
                onOpenChange={setAddOpen}
                title="Add Household Member"
                description="Create an individual Sentinel account with its own role, permissions, and activity trail."
            >
                <form onSubmit={submitNewUser} className="space-y-3">
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Username
                        </label>
                        <input
                            value={newUsername}
                            onChange={(e) => setNewUsername(e.target.value)}
                            placeholder="e.g. alex"
                            autoComplete="off"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Role
                        </label>
                        <select
                            value={newRoleId}
                            onChange={(e) => setNewRoleId(e.target.value)}
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        >
                            {(roles.length > 0
                                ? roles
                                : [
                                      { id: "resident", name: "Resident" },
                                      { id: "guest", name: "Guest" },
                                      { id: "viewer", name: "Viewer" },
                                      { id: "admin", name: "Admin" },
                                  ]
                            ).map((r) => (
                                <option key={r.id} value={r.id}>
                                    {r.name}
                                </option>
                            ))}
                        </select>
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Password (min 8 characters)
                        </label>
                        <input
                            type="password"
                            value={newPassword}
                            onChange={(e) => setNewPassword(e.target.value)}
                            autoComplete="new-password"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Confirm Password
                        </label>
                        <input
                            type="password"
                            value={newPasswordConfirm}
                            onChange={(e) => setNewPasswordConfirm(e.target.value)}
                            autoComplete="new-password"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    {formError && (
                        <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {formError}
                        </div>
                    )}
                    <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="ghost" onClick={() => setAddOpen(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" disabled={createMut.isPending}>
                            {createMut.isPending ? "Creating…" : "Create User"}
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            <ModalDialog
                open={pwTarget !== null}
                onOpenChange={(open) => {
                    if (!open) setPwTarget(null);
                }}
                title={`Update Password · ${pwTarget?.username ?? ""}`}
                description="Set a new password (at least 8 characters). Changing another user's password signs out their existing sessions."
            >
                <form onSubmit={submitResetPw} className="space-y-3">
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            New Password
                        </label>
                        <input
                            type="password"
                            value={resetPw}
                            onChange={(e) => setResetPw(e.target.value)}
                            autoComplete="new-password"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Confirm New Password
                        </label>
                        <input
                            type="password"
                            value={resetPwConfirm}
                            onChange={(e) => setResetPwConfirm(e.target.value)}
                            autoComplete="new-password"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>
                    {resetError && (
                        <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {resetError}
                        </div>
                    )}
                    <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="ghost" onClick={() => setPwTarget(null)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" disabled={resetMut.isPending}>
                            {resetMut.isPending ? "Updating…" : "Update Password"}
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            <ProfileEditorModal
                open={profileTarget !== null}
                onOpenChange={(open) => {
                    if (!open) setProfileTarget(null);
                }}
                title={
                    profileTarget?.is_current_user
                        ? "My Profile"
                        : `Edit Profile · ${profileTarget?.display_name || profileTarget?.username || ""}`
                }
                initialUsername={profileTarget?.username ?? ""}
                initialDisplayName={profileTarget?.display_name}
                initialAvatarUrl={profileTarget?.avatar_data_url}
                onSave={handleSaveProfile}
            />

            <ModalDialog
                open={familyModalOpen}
                onOpenChange={(open) => {
                    setFamilyModalOpen(open);
                    if (!open) setEditingFamily(null);
                }}
                title={editingFamily ? `Edit ${editingFamily.name}` : "Add Child / Family Profile"}
                description="No password or login required. Assign lights, room sensors, or cameras so Sentinel AI resolves them deterministically."
            >
                <form onSubmit={submitFamilyProfile} className="space-y-3">
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Name
                        </label>
                        <input
                            type="text"
                            value={famName}
                            onChange={(e) => setFamName(e.target.value)}
                            placeholder="e.g. Freddy"
                            required
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[16px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] sm:text-sm"
                        />
                    </div>

                    <div className="grid grid-cols-2 gap-2.5">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Type
                            </label>
                            <select
                                value={famKind}
                                onChange={(e) =>
                                    setFamKind(e.target.value as "child" | "family" | "pet" | "guest")
                                }
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            >
                                <option value="child">Child</option>
                                <option value="family">Family Member</option>
                                <option value="pet">Pet</option>
                                <option value="guest">Frequent Guest</option>
                            </select>
                        </div>

                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Room Hint (Optional)
                            </label>
                            <input
                                type="text"
                                value={famRoom}
                                onChange={(e) => setFamRoom(e.target.value)}
                                placeholder="e.g. Nursery"
                                className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[16px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] sm:text-sm"
                            />
                        </div>
                    </div>

                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Badge Icon
                        </label>
                        <div className="flex flex-wrap gap-1.5">
                            {FAMILY_EMOJIS.map((em) => (
                                <button
                                    key={em}
                                    type="button"
                                    onClick={() => setFamEmoji(em)}
                                    className={`flex h-9 w-9 cursor-pointer items-center justify-center rounded-xl border text-base transition ${
                                        famEmoji === em
                                            ? "border-[var(--accent)] bg-[var(--accent-soft)] shadow-xs"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-canvas)] hover:border-[var(--border-strong)]"
                                    }`}
                                >
                                    {em}
                                </button>
                            ))}
                        </div>
                    </div>

                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Nicknames (Optional, comma-separated)
                        </label>
                        <input
                            type="text"
                            value={famNicknames}
                            onChange={(e) => setFamNicknames(e.target.value)}
                            placeholder="e.g. Fred, Buddy"
                            className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-[16px] text-[var(--text-primary)] outline-none focus:border-[var(--accent)] sm:text-sm"
                        />
                    </div>

                    <div className="flex justify-end gap-2 pt-2">
                        <Button type="button" variant="ghost" onClick={() => setFamilyModalOpen(false)}>
                            Cancel
                        </Button>
                        <Button type="submit" variant="primary" disabled={saveFamilyMut.isPending}>
                            {saveFamilyMut.isPending
                                ? "Saving…"
                                : editingFamily
                                  ? "Save Changes"
                                  : "Add Profile"}
                        </Button>
                    </div>
                </form>
            </ModalDialog>

            <MemberDevicesModal member={assignMember} onClose={() => setAssignMember(null)} />
        </>
    );
}
