import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
    Baby,
    Check,
    Clock,
    Copy,
    ExternalLink,
    Lightbulb,
    Moon,
    Phone,
    Plus,
    Share2,
    Thermometer,
    Trash2,
} from "lucide-react";
import QRCode from "qrcode";
import {
    api,
    type BabysitterProfile,
    type GuestAllowedDevice,
    type GuestPassRecord,
    type Resource,
    type SitterContact,
} from "../api/client";
import { hapticTap, shareNativeOrCopy } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, HapticTapButton, Section } from "./ui";
import { hasCap } from "./LightControls";

const DEFAULT_SITTER_PROFILE: BabysitterProfile = {
    child_name: "",
    bedtime_hhmm: "19:00",
    monitor_notes:
        "Dedicated baby monitor is on the kitchen counter — no nursery cameras are exposed in this portal.",
    bedtime_routine: "Dim lights, start the sound machine, and check the room temperature sensor below.",
    allergies_notes: "",
    house_address: "",
    emergency_contacts: [],
    allowed_devices: [],
};

function isSoundMachineResource(r: Resource): boolean {
    const st = (r.state ?? {}) as Record<string, unknown>;
    return hasCap(r, "sound_machine") || st.appliance_type === "sound_machine";
}

function isTempSensorResource(r: Resource): boolean {
    if (r.kind !== "sensor") return false;
    const st = (r.state ?? {}) as Record<string, unknown>;
    return st.temperature_f !== undefined || st.temperature !== undefined;
}

/**
 * Babysitter / Sitter Mode Wizard & Pass Launcher:
 * Tailored specifically for Sound Machine + Room Temp Sensor + Approved Lights + Bedtime & Emergency Card
 * (zero nursery cameras exposed!).
 */
export function BabysitterModePanel({
    initialProfile,
    publicUrl,
    resources,
    onProfileSaved,
}: {
    initialProfile?: BabysitterProfile;
    publicUrl?: string;
    resources: Resource[];
    onProfileSaved?: (next: BabysitterProfile) => void;
}) {
    const qc = useQueryClient();
    const [profile, setProfile] = useState<BabysitterProfile>(() => ({
        ...DEFAULT_SITTER_PROFILE,
        ...(initialProfile ?? {}),
        emergency_contacts: initialProfile?.emergency_contacts ?? [],
        allowed_devices: initialProfile?.allowed_devices ?? [],
    }));
    const [durationHours, setDurationHours] = useState<number>(6);
    const [passLabel, setPassLabel] = useState<string>("");
    const [activePass, setActivePass] = useState<GuestPassRecord | null>(null);
    const [qrUrl, setQrUrl] = useState<string | null>(null);

    const [newContactName, setNewContactName] = useState("");
    const [newContactRole, setNewContactRole] = useState("Parent");
    const [newContactPhone, setNewContactPhone] = useState("");

    const { data: passes = [] } = useQuery({
        queryKey: ["guest-passes"],
        queryFn: api.listGuestPasses,
        staleTime: 15_000,
    });

    const [nowMs, setNowMs] = useState<number>(() => Date.now());

    useEffect(() => {
        const timer = window.setInterval(() => setNowMs(Date.now()), 30_000);
        return () => window.clearInterval(timer);
    }, []);

    const activeSitterPasses = useMemo(
        () =>
            passes.filter(
                (p) =>
                    p.pass_type === "sitter" &&
                    !p.revoked &&
                    (!p.expires_at || new Date(p.expires_at).getTime() > nowMs),
            ),
        [nowMs, passes],
    );

    const sitterCandidates = useMemo(
        () =>
            resources.filter(
                (r) =>
                    isSoundMachineResource(r) ||
                    isTempSensorResource(r) ||
                    r.kind === "light" ||
                    r.kind === "light_group" ||
                    r.kind === "switch",
            ),
        [resources],
    );

    const origin = typeof window !== "undefined" ? window.location.origin : "http://127.0.0.1:8443";
    const displayedPass = activePass ?? activeSitterPasses[0] ?? null;
    const passShareUrl = useMemo(() => {
        if (!displayedPass) return null;
        const base = publicUrl?.trim() ? publicUrl.trim().replace(/\/$/, "") : `${origin}/guest`;
        const sep = base.includes("?") ? "&" : "?";
        return `${base}${sep}pass=${encodeURIComponent(displayedPass.token)}`;
    }, [displayedPass, origin, publicUrl]);

    useEffect(() => {
        if (!passShareUrl) {
            return;
        }
        let cancelled = false;
        void QRCode.toDataURL(passShareUrl, { width: 196, margin: 1 })
            .then((url) => {
                if (!cancelled) setQrUrl(url);
            })
            .catch(() => {});
        return () => {
            cancelled = true;
        };
    }, [passShareUrl]);

    const mintMut = useMutation({
        mutationFn: () =>
            api.createQuickBabysitterPass({
                label: passLabel.trim() || undefined,
                expires_in_hours: durationHours,
                include_wifi: true,
                babysitter: profile,
            }),
        onSuccess: (res) => {
            hapticTap("success");
            setActivePass(res.pass);
            setProfile(res.babysitter);
            onProfileSaved?.(res.babysitter);
            void qc.invalidateQueries({ queryKey: ["guest-passes"] });
            void qc.invalidateQueries({ queryKey: ["admin-guest-portal"] });
            toast.ok(`Created Babysitter Pass "${res.pass.label}" (auto-expires in ${durationHours}h)`);
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Could not create Babysitter Pass");
        },
    });

    const revokeMut = useMutation({
        mutationFn: (id: string) => api.revokeGuestPass(id),
        onSuccess: (_res, id) => {
            hapticTap("medium");
            if (activePass?.id === id) setActivePass(null);
            void qc.invalidateQueries({ queryKey: ["guest-passes"] });
            toast.ok("Babysitter Pass revoked immediately");
        },
    });

    const toggleDevice = (res: Resource) => {
        hapticTap("light");
        setProfile((prev) => {
            const exists = prev.allowed_devices.some((d) => d.resource_id === res.id);
            if (exists) {
                return {
                    ...prev,
                    allowed_devices: prev.allowed_devices.filter((d) => d.resource_id !== res.id),
                };
            }
            const hatch = isSoundMachineResource(res);
            const sensor = isTempSensorResource(res);
            const nextDev: GuestAllowedDevice = {
                resource_id: res.id,
                label: res.name,
                allow_power: !sensor,
                allow_brightness: !sensor,
                allow_climate: false,
                allow_hatch: hatch,
                read_only: sensor,
            };
            return {
                ...prev,
                allowed_devices: [...prev.allowed_devices, nextDev],
            };
        });
    };

    const addContact = () => {
        if (!newContactName.trim() || !newContactPhone.trim()) return;
        const entry: SitterContact = {
            name: newContactName.trim(),
            role: newContactRole.trim() || "Parent",
            phone: newContactPhone.trim(),
        };
        setProfile((prev) => ({
            ...prev,
            emergency_contacts: [...prev.emergency_contacts, entry],
        }));
        setNewContactName("");
        setNewContactPhone("");
    };

    const sharePass = async () => {
        if (!passShareUrl || !displayedPass) return;
        const result = await shareNativeOrCopy({
            title: `Sentinel Babysitter Pass · ${displayedPass.label}`,
            text: `Tap to open our babysitter control panel (sound machine, room temp, lights & bedtime notes):`,
            url: passShareUrl,
        });
        if (result === "copied") toast.ok("Copied Babysitter Pass link!");
    };

    return (
        <Section
            title="Babysitter Mode (Sound Machine · Temp Sensor · Approved Lights)"
            subtitle="Create a time-boxed QR or shareable link with sleep machine controls, read-only room temperature, approved lights, bedtime routine & 1-tap emergency numbers — zero cameras exposed."
            actions={
                <Badge tone={activeSitterPasses.length > 0 ? "ok" : "neutral"}>
                    <Baby className="h-3 w-3" />
                    {activeSitterPasses.length > 0
                        ? `${activeSitterPasses.length} Active Pass${activeSitterPasses.length === 1 ? "" : "es"}`
                        : "Ready"}
                </Badge>
            }
        >
            <div className="grid gap-4 lg:grid-cols-12">
                {/* Left: Bedtime Profile, Contacts & Allowed Devices */}
                <div className="space-y-4 lg:col-span-7">
                    <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className="space-y-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <span>Child Name</span>
                            <input
                                type="text"
                                value={profile.child_name}
                                onChange={(e) => setProfile((p) => ({ ...p, child_name: e.target.value }))}
                                placeholder="e.g. Freddy"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="space-y-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <span>Bedtime</span>
                            <input
                                type="time"
                                value={profile.bedtime_hhmm}
                                onChange={(e) => setProfile((p) => ({ ...p, bedtime_hhmm: e.target.value }))}
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                            />
                        </label>
                    </div>

                    <label className="block space-y-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                        <span>Bedtime Routine &amp; Sleep Instructions</span>
                        <textarea
                            rows={2}
                            value={profile.bedtime_routine}
                            onChange={(e) => setProfile((p) => ({ ...p, bedtime_routine: e.target.value }))}
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                        />
                    </label>

                    <div className="grid gap-2.5 sm:grid-cols-2">
                        <label className="space-y-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <span>Baby Monitor Note</span>
                            <input
                                type="text"
                                value={profile.monitor_notes}
                                onChange={(e) => setProfile((p) => ({ ...p, monitor_notes: e.target.value }))}
                                placeholder="Where the dedicated monitor lives…"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                            />
                        </label>
                        <label className="space-y-1 text-[11.5px] font-semibold text-[var(--text-secondary)]">
                            <span>House Address (for 911 / Emergencies)</span>
                            <input
                                type="text"
                                value={profile.house_address}
                                onChange={(e) => setProfile((p) => ({ ...p, house_address: e.target.value }))}
                                placeholder="Optional street address"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-[12.5px] text-[var(--text-primary)]"
                            />
                        </label>
                    </div>

                    {/* Emergency Contacts */}
                    <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3">
                        <div className="text-[12px] font-semibold text-[var(--text-primary)]">
                            1-Tap Emergency Contacts
                        </div>
                        {profile.emergency_contacts.length > 0 && (
                            <div className="space-y-1.5">
                                {profile.emergency_contacts.map((c, idx) => (
                                    <div
                                        key={`${c.name}-${idx}`}
                                        className="flex items-center justify-between gap-2 rounded-xl bg-[var(--bg-surface)] px-3 py-1.5 text-[12px]"
                                    >
                                        <span>
                                            <strong>{c.name}</strong> ({c.role}) ·{" "}
                                            <span className="font-mono text-[var(--accent)]">{c.phone}</span>
                                        </span>
                                        <button
                                            type="button"
                                            onClick={() =>
                                                setProfile((p) => ({
                                                    ...p,
                                                    emergency_contacts: p.emergency_contacts.filter(
                                                        (_, i) => i !== idx,
                                                    ),
                                                }))
                                            }
                                            className="cursor-pointer text-[var(--text-muted)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                        <div className="grid grid-cols-1 gap-1.5 sm:grid-cols-[1fr_100px_1fr_auto]">
                            <input
                                type="text"
                                value={newContactName}
                                onChange={(e) => setNewContactName(e.target.value)}
                                placeholder="Name (e.g. Mom)"
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
                            />
                            <input
                                type="text"
                                value={newContactRole}
                                onChange={(e) => setNewContactRole(e.target.value)}
                                placeholder="Role"
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
                            />
                            <input
                                type="tel"
                                value={newContactPhone}
                                onChange={(e) => setNewContactPhone(e.target.value)}
                                placeholder="Phone number"
                                className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-[12px] text-[var(--text-primary)]"
                            />
                            <Button size="sm" variant="secondary" onClick={addContact}>
                                <Plus className="h-3.5 w-3.5" />
                            </Button>
                        </div>
                    </div>

                    {/* Scoped Sitter Devices (Sound Machine, Room Temp Sensor, Approved Lights — Zero Cameras) */}
                    <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/60 p-3">
                        <div className="flex items-center justify-between gap-2">
                            <span className="text-[12px] font-semibold text-[var(--text-primary)]">
                                Allowed Devices (Leave empty to auto-include Sound Machine &amp; Nursery
                                Sensor)
                            </span>
                            <span className="text-[11px] text-[var(--text-muted)]">
                                {profile.allowed_devices.length} selected
                            </span>
                        </div>
                        <div className="flex max-h-40 flex-wrap gap-1.5 overflow-y-auto">
                            {sitterCandidates.map((res) => {
                                const selected = profile.allowed_devices.some(
                                    (d) => d.resource_id === res.id,
                                );
                                const hatch = isSoundMachineResource(res);
                                const sensor = isTempSensorResource(res);
                                return (
                                    <button
                                        key={res.id}
                                        type="button"
                                        onClick={() => toggleDevice(res)}
                                        className={`inline-flex min-h-[34px] cursor-pointer items-center gap-1.5 rounded-full border px-3 text-[11.5px] font-semibold transition active:scale-95 ${
                                            selected
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {hatch ? (
                                            <Moon className="h-3 w-3" />
                                        ) : sensor ? (
                                            <Thermometer className="h-3 w-3" />
                                        ) : (
                                            <Lightbulb className="h-3 w-3" />
                                        )}
                                        <span className="max-w-[140px] truncate">{res.name}</span>
                                        {selected && <Check className="h-3 w-3" />}
                                    </button>
                                );
                            })}
                        </div>
                    </div>
                </div>

                {/* Right: 1-Tap Pass Launcher + Live QR Code + Instant Revoke */}
                <div className="flex flex-col justify-between gap-4 rounded-2xl border border-[var(--accent)]/35 bg-[var(--bg-canvas)]/75 p-4 lg:col-span-5">
                    <div className="space-y-3">
                        <div className="text-[14px] font-bold text-[var(--text-primary)]">
                            1-Tap Babysitter Pass
                        </div>
                        <input
                            type="text"
                            value={passLabel}
                            onChange={(e) => setPassLabel(e.target.value)}
                            placeholder="Label (e.g. Date Night · Sarah)"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 py-2 text-[13px] text-[var(--text-primary)]"
                        />
                        <div className="space-y-1">
                            <div className="text-[11px] font-semibold text-[var(--text-muted)]">
                                Auto-Expire After
                            </div>
                            <div className="grid grid-cols-4 gap-1.5">
                                {[3, 5, 8, 12].map((h) => (
                                    <button
                                        key={h}
                                        type="button"
                                        onClick={() => {
                                            hapticTap("light");
                                            setDurationHours(h);
                                        }}
                                        className={`h-9 cursor-pointer rounded-xl border font-mono text-[12px] font-bold transition ${
                                            durationHours === h
                                                ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-surface)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {h}h
                                    </button>
                                ))}
                            </div>
                        </div>
                        <HapticTapButton
                            disabled={mintMut.isPending}
                            hapticStyle="success"
                            onClick={() => mintMut.mutate()}
                            className="sentinel-btn sentinel-btn-primary flex min-h-[44px] w-full cursor-pointer items-center justify-center gap-2 rounded-xl px-4 text-[13px] font-bold text-[var(--accent-fg)] active:scale-95"
                        >
                            <Baby className="h-4 w-4" />
                            <span>
                                {mintMut.isPending ? "Creating Pass…" : "Save Profile & Mint Babysitter Pass"}
                            </span>
                        </HapticTapButton>
                    </div>

                    {displayedPass && passShareUrl && (
                        <div className="space-y-3 border-t border-[var(--border-subtle)] pt-3">
                            <div className="flex items-center justify-between gap-2">
                                <div className="min-w-0">
                                    <div className="truncate text-[13px] font-semibold text-[var(--text-primary)]">
                                        {displayedPass.label}
                                    </div>
                                    <div className="flex items-center gap-1 text-[11px] text-[var(--text-muted)]">
                                        <Clock className="h-3 w-3" />
                                        {displayedPass.expires_at
                                            ? `Expires ${new Date(displayedPass.expires_at).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" })}`
                                            : "Active"}
                                    </div>
                                </div>
                                <button
                                    type="button"
                                    onClick={() => revokeMut.mutate(displayedPass.id)}
                                    className="cursor-pointer rounded-lg border border-[var(--status-err)]/35 bg-[var(--status-err-bg)] px-2.5 py-1 text-[11px] font-semibold text-[var(--status-err)]"
                                >
                                    Revoke Now
                                </button>
                            </div>
                            {qrUrl && (
                                <div className="flex justify-center">
                                    <img
                                        src={qrUrl}
                                        alt="Babysitter Pass QR"
                                        className="h-40 w-40 rounded-2xl border border-white/15 bg-white p-2"
                                    />
                                </div>
                            )}
                            <div className="grid grid-cols-3 gap-1.5">
                                <Button size="sm" variant="primary" onClick={() => void sharePass()}>
                                    <Share2 className="h-3.5 w-3.5" />
                                    Share
                                </Button>
                                <Button
                                    size="sm"
                                    variant="secondary"
                                    onClick={() => {
                                        hapticTap("light");
                                        void navigator.clipboard?.writeText(passShareUrl);
                                        toast.ok("Copied Babysitter link");
                                    }}
                                >
                                    <Copy className="h-3.5 w-3.5" />
                                    Copy
                                </Button>
                                <a
                                    href={passShareUrl}
                                    target="_blank"
                                    rel="noreferrer"
                                    className="inline-flex min-h-[34px] items-center justify-center gap-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 text-xs font-semibold text-[var(--text-primary)]"
                                >
                                    <ExternalLink className="h-3.5 w-3.5" />
                                    Preview
                                </a>
                            </div>
                        </div>
                    )}

                    {!displayedPass && (
                        <div className="flex items-center gap-2 rounded-xl bg-[var(--bg-surface)]/70 p-3 text-[11.5px] text-[var(--text-muted)]">
                            <Phone className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span>
                                Scan the QR or AirDrop/iMessage the link to your sitter—no app install or
                                account required, and it locks itself automatically when the timer ends.
                            </span>
                        </div>
                    )}
                </div>
            </div>
        </Section>
    );
}
