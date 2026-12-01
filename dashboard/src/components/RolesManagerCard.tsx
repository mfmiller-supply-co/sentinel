import { useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Check, Eye, Lock, Pencil, Plus, Shield, Trash2, Users } from "lucide-react";
import {
    api,
    type PermissionScope,
    type RoleBadgeColor,
    type RoleSummary,
    type SaveRoleRequest,
} from "../api/client";
import {
    ROLE_BADGE_COLORS,
    ROLE_SCOPE_CATALOG,
    ROLE_SECTION_CATALOG,
    roleColorToBadgeTone,
    useSession,
} from "../auth/useSession";
import { toast } from "../store/toastStore";
import { Badge, Button, ModalDialog, Section } from "./ui";

const DEFAULT_CUSTOM_SECTIONS = ["home", "lights", "climate", "themes"];

export function RolesManagerCard() {
    const qc = useQueryClient();
    const { session, isAdmin, canImpersonate, impersonateRole, isSwitchingRole } = useSession();

    const { data: roles = [], isLoading } = useQuery({
        queryKey: ["roles"],
        queryFn: api.listRoles,
    });

    const [editorOpen, setEditorOpen] = useState(false);
    const [editingRole, setEditingRole] = useState<RoleSummary | null>(null);
    const [name, setName] = useState("");
    const [description, setDescription] = useState("");
    const [color, setColor] = useState<RoleBadgeColor>("info");
    const [scopes, setScopes] = useState<PermissionScope[]>(["observe", "control"]);
    const [sections, setSections] = useState<string[]>(DEFAULT_CUSTOM_SECTIONS);
    const [formError, setFormError] = useState<string | null>(null);

    const openCreate = () => {
        setEditingRole(null);
        setName("");
        setDescription("");
        setColor("info");
        setScopes(["observe", "control"]);
        setSections(DEFAULT_CUSTOM_SECTIONS);
        setFormError(null);
        setEditorOpen(true);
    };

    const openEdit = (role: RoleSummary) => {
        setEditingRole(role);
        setName(role.name);
        setDescription(role.description);
        setColor(
            (["accent", "ok", "info", "warn", "neutral"].includes(role.color)
                ? role.color
                : "accent") as RoleBadgeColor,
        );
        setScopes(role.scopes);
        setSections(role.allowed_sections);
        setFormError(null);
        setEditorOpen(true);
    };

    const saveMut = useMutation({
        mutationFn: (payload: SaveRoleRequest) =>
            editingRole ? api.updateRole(editingRole.id, payload) : api.createRole(payload),
        onSuccess: (saved) => {
            setEditorOpen(false);
            toast.ok(editingRole ? `Updated role "${saved.name}"` : `Created role "${saved.name}"`);
            void qc.invalidateQueries({ queryKey: ["roles"] });
            void qc.invalidateQueries({ queryKey: ["users"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => setFormError(err instanceof Error ? err.message : "Failed to save role"),
    });

    const deleteMut = useMutation({
        mutationFn: (role: RoleSummary) => api.deleteRole(role.id),
        onSuccess: (_res, role) => {
            toast.ok(`Deleted role "${role.name}"`);
            void qc.invalidateQueries({ queryKey: ["roles"] });
            void qc.invalidateQueries({ queryKey: ["audit"] });
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to delete role"),
    });

    const isBuiltInAdmin = editingRole?.id === "admin";
    const hasAdminScope = scopes.includes("admin");

    const toggleScope = (scope: PermissionScope) => {
        if (isBuiltInAdmin) return;
        setScopes((prev) => {
            if (prev.includes(scope)) {
                const next = prev.filter((s) => s !== scope);
                if (scope === "observe" && next.length > 0) {
                    return prev; // Observe is implied by any higher scope
                }
                return next;
            }
            if (scope === "admin") {
                setSections(ROLE_SECTION_CATALOG.map((s) => s.id));
                return ["observe", "control", "security", "admin"];
            }
            const next = new Set<PermissionScope>([...prev, scope, "observe"]);
            return Array.from(next);
        });
    };

    const toggleSection = (sectionId: string) => {
        if (isBuiltInAdmin || hasAdminScope) return;
        if (sectionId === "home") return; // Home is always available so users always have a landing screen
        setSections((prev) => {
            if (prev.includes(sectionId)) {
                return prev.filter((s) => s !== sectionId);
            }
            // Auto-assist: enabling Cameras or Doorbell Messages also ensures Security scope is on
            if (sectionId === "cameras" || sectionId === "doorbell_messages") {
                setScopes((curr) =>
                    curr.includes("security") ? curr : Array.from(new Set([...curr, "observe", "security"])),
                );
            }
            return [...prev, sectionId];
        });
    };

    const handleSubmit = (e: FormEvent) => {
        e.preventDefault();
        setFormError(null);
        const cleanName = name.trim();
        if (cleanName.length < 2) {
            setFormError("Role name must be at least 2 characters.");
            return;
        }
        if (scopes.length === 0) {
            setFormError("Select at least one permission scope.");
            return;
        }
        saveMut.mutate({
            id: editingRole?.id ?? null,
            name: cleanName,
            description: description.trim(),
            color,
            scopes,
            allowed_sections: hasAdminScope ? ROLE_SECTION_CATALOG.map((s) => s.id) : sections,
        });
    };

    return (
        <>
            <Section
                title="Roles & Permissions"
                subtitle="Control which rooms, cameras, and settings each household role can use — or inspect Sentinel as any role without losing Admin access."
                actions={
                    isAdmin ? (
                        <Button size="sm" variant="primary" onClick={openCreate}>
                            <Plus className="h-3.5 w-3.5" />
                            New Role
                        </Button>
                    ) : undefined
                }
            >
                {isLoading ? (
                    <p className="text-xs text-[var(--text-muted)]">Loading roles…</p>
                ) : (
                    <div className="grid gap-3 sm:grid-cols-2">
                        {roles.map((role) => {
                            const isInspectingThis = session.impersonating_role_id === role.id;
                            const isOwnRealRole = session.real_role_id === role.id;
                            const sectionCount = role.scopes.includes("admin")
                                ? ROLE_SECTION_CATALOG.length
                                : role.allowed_sections.length;

                            return (
                                <div
                                    key={role.id}
                                    className={`flex flex-col justify-between gap-3 rounded-2xl border p-4 transition ${
                                        isInspectingThis
                                            ? "border-[var(--status-warn)] bg-[var(--status-warn-bg)]/40"
                                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45"
                                    }`}
                                >
                                    <div className="space-y-2.5">
                                        <div className="flex items-start justify-between gap-2">
                                            <div className="min-w-0">
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    <Badge tone={roleColorToBadgeTone(role.color)}>
                                                        {role.name}
                                                    </Badge>
                                                    {role.is_system && (
                                                        <span className="inline-flex items-center gap-1 rounded-full border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-0.5 text-[10.5px] font-medium text-[var(--text-muted)]">
                                                            <Lock className="h-2.5 w-2.5" />
                                                            Built-in
                                                        </span>
                                                    )}
                                                    <span className="inline-flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                                        <Users className="h-3 w-3" />
                                                        {role.user_count}{" "}
                                                        {role.user_count === 1 ? "member" : "members"}
                                                    </span>
                                                </div>
                                                {role.description && (
                                                    <p className="mt-1.5 text-[12px] leading-relaxed text-[var(--text-muted)]">
                                                        {role.description}
                                                    </p>
                                                )}
                                            </div>
                                        </div>

                                        {/* Scope Badges */}
                                        <div className="flex flex-wrap items-center gap-1">
                                            {role.scopes.map((sc) => (
                                                <span
                                                    key={sc}
                                                    className="rounded-md border border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/75 px-2 py-0.5 font-mono text-[10.5px] font-semibold uppercase tracking-wide text-[var(--text-secondary)]"
                                                >
                                                    {sc}
                                                </span>
                                            ))}
                                            <span className="ml-auto text-[11px] text-[var(--text-muted)]">
                                                {sectionCount}/{ROLE_SECTION_CATALOG.length} areas
                                            </span>
                                        </div>
                                    </div>

                                    {/* Actions */}
                                    <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)]/60 pt-2.5">
                                        {canImpersonate && !isOwnRealRole ? (
                                            <Button
                                                size="sm"
                                                variant={isInspectingThis ? "primary" : "secondary"}
                                                disabled={isSwitchingRole}
                                                onClick={() =>
                                                    void impersonateRole(isInspectingThis ? null : role.id)
                                                }
                                            >
                                                <Eye className="h-3.5 w-3.5" />
                                                {isInspectingThis ? "Stop Inspecting" : "Inspect as Role"}
                                            </Button>
                                        ) : (
                                            <span className="inline-flex items-center gap-1 text-[11.5px] text-[var(--text-muted)]">
                                                <Shield className="h-3.5 w-3.5 text-[var(--accent)]" />
                                                {isOwnRealRole ? "Your real role" : "Assigned role"}
                                            </span>
                                        )}

                                        {isAdmin && (
                                            <div className="flex items-center gap-1.5">
                                                <Button
                                                    size="sm"
                                                    variant="ghost"
                                                    title={`Edit ${role.name}`}
                                                    onClick={() => openEdit(role)}
                                                >
                                                    <Pencil className="h-3.5 w-3.5" />
                                                    <span>Edit</span>
                                                </Button>
                                                {!role.is_system && (
                                                    <Button
                                                        size="sm"
                                                        variant="danger"
                                                        title={
                                                            role.user_count > 0
                                                                ? "Reassign members before deleting"
                                                                : `Delete ${role.name}`
                                                        }
                                                        disabled={deleteMut.isPending || role.user_count > 0}
                                                        onClick={() => deleteMut.mutate(role)}
                                                    >
                                                        <Trash2 className="h-3.5 w-3.5" />
                                                    </Button>
                                                )}
                                            </div>
                                        )}
                                    </div>
                                </div>
                            );
                        })}
                    </div>
                )}
            </Section>

            {/* Create / Edit Role Modal */}
            <ModalDialog
                open={editorOpen}
                onOpenChange={setEditorOpen}
                title={editingRole ? `Edit Role · ${editingRole.name}` : "Create Custom Role"}
                description={
                    isBuiltInAdmin
                        ? "The built-in Admin role always retains full privileges so household administrators cannot be locked out."
                        : "Choose what actions this role can execute and which sections of Sentinel it can access."
                }
                size="lg"
                footer={
                    <>
                        <Button type="button" variant="ghost" onClick={() => setEditorOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            form="role-editor-form"
                            variant="primary"
                            disabled={saveMut.isPending}
                        >
                            {saveMut.isPending ? "Saving…" : editingRole ? "Save Changes" : "Create Role"}
                        </Button>
                    </>
                }
            >
                <form id="role-editor-form" onSubmit={handleSubmit} className="min-w-0 space-y-4">
                    <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                        <div className="min-w-0">
                            <label
                                htmlFor="role-name"
                                className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                            >
                                Role Name
                            </label>
                            <input
                                id="role-name"
                                type="text"
                                maxLength={48}
                                value={name}
                                onChange={(e) => setName(e.target.value)}
                                placeholder="e.g. Babysitter, Kids, Contractor"
                                className="h-10 w-full min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                            />
                        </div>
                        <div className="min-w-0">
                            <div className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Badge Color
                            </div>
                            <div className="flex flex-wrap items-center gap-1.5">
                                {ROLE_BADGE_COLORS.map((c) => {
                                    const active = color === c.id;
                                    return (
                                        <button
                                            key={c.id}
                                            type="button"
                                            onClick={() => setColor(c.id)}
                                            className={`inline-flex h-8 cursor-pointer items-center gap-1.5 rounded-full border px-2.5 text-xs font-medium transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            <span
                                                className="h-2.5 w-2.5 shrink-0 rounded-full"
                                                style={{ backgroundColor: c.swatch }}
                                            />
                                            <span>{c.label}</span>
                                        </button>
                                    );
                                })}
                            </div>
                        </div>
                    </div>

                    <div className="min-w-0">
                        <label
                            htmlFor="role-description"
                            className="mb-1 block text-xs font-medium text-[var(--text-secondary)]"
                        >
                            Description
                        </label>
                        <input
                            id="role-description"
                            type="text"
                            maxLength={160}
                            value={description}
                            onChange={(e) => setDescription(e.target.value)}
                            placeholder="Brief summary of who should receive this role"
                            className="h-10 w-full min-w-0 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-sm text-[var(--text-primary)] outline-none focus:border-[var(--accent)]"
                        />
                    </div>

                    {/* Backend Enforcement Scopes */}
                    <div className="min-w-0 space-y-2">
                        <div className="text-xs font-semibold text-[var(--text-secondary)]">
                            Capabilities (Enforced by Backend API)
                        </div>
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {ROLE_SCOPE_CATALOG.map((item) => {
                                const checked = scopes.includes(item.id) || hasAdminScope;
                                const locked =
                                    isBuiltInAdmin ||
                                    (item.id === "observe" && scopes.some((s) => s !== "observe"));
                                return (
                                    <button
                                        key={item.id}
                                        type="button"
                                        disabled={locked}
                                        onClick={() => toggleScope(item.id)}
                                        className={`flex w-full min-w-0 cursor-pointer items-start gap-2.5 rounded-xl border p-3 text-left transition ${
                                            checked
                                                ? "border-[var(--accent)]/60 bg-[var(--accent-soft)]/50"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 hover:border-[var(--border-strong)]"
                                        } ${locked ? "cursor-default opacity-75" : ""}`}
                                    >
                                        <span
                                            className={`mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                                checked
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                            }`}
                                        >
                                            {checked && <Check className="h-3 w-3" />}
                                        </span>
                                        <div className="min-w-0 flex-1">
                                            <div className="text-[13px] font-semibold text-[var(--text-primary)]">
                                                {item.label}
                                            </div>
                                            <div className="mt-0.5 break-words text-[11.5px] leading-snug text-[var(--text-muted)]">
                                                {item.description}
                                            </div>
                                        </div>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {/* Granular Visible Sections */}
                    <div className="min-w-0 space-y-2">
                        <div className="flex flex-wrap items-center justify-between gap-1">
                            <span className="text-xs font-semibold text-[var(--text-secondary)]">
                                Accessible Areas &amp; Pages
                            </span>
                            {hasAdminScope && (
                                <span className="text-[11px] text-[var(--accent)]">
                                    Admin scope grants all areas
                                </span>
                            )}
                        </div>
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-2">
                            {ROLE_SECTION_CATALOG.map((sec) => {
                                const checked = hasAdminScope || sections.includes(sec.id);
                                const locked = isBuiltInAdmin || hasAdminScope || sec.id === "home";
                                return (
                                    <button
                                        key={sec.id}
                                        type="button"
                                        disabled={locked}
                                        onClick={() => toggleSection(sec.id)}
                                        className={`flex w-full min-w-0 cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2 text-left transition ${
                                            checked
                                                ? "border-[var(--accent)]/50 bg-[var(--accent-soft)]/35 text-[var(--text-primary)]"
                                                : "border-[var(--border-subtle)]/80 bg-[var(--bg-canvas)]/55 text-[var(--text-muted)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                        } ${locked ? "cursor-default opacity-80" : ""}`}
                                    >
                                        <div className="min-w-0 flex-1">
                                            <div className="truncate text-[12.5px] font-semibold">
                                                {sec.label}
                                            </div>
                                            <div className="truncate text-[11px] text-[var(--text-muted)]">
                                                {sec.description}
                                            </div>
                                        </div>
                                        <span
                                            className={`flex h-4 w-4 shrink-0 items-center justify-center rounded border ${
                                                checked
                                                    ? "border-[var(--accent)] bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "border-[var(--border-strong)] bg-[var(--bg-canvas)]"
                                            }`}
                                        >
                                            {checked && <Check className="h-3 w-3" />}
                                        </span>
                                    </button>
                                );
                            })}
                        </div>
                    </div>

                    {formError && (
                        <div className="rounded-xl bg-[var(--status-err-bg)] px-3 py-2 text-xs text-[var(--status-err)]">
                            {formError}
                        </div>
                    )}
                </form>
            </ModalDialog>
        </>
    );
}
