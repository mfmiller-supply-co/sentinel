import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Home, Plus, Search, Smartphone, Trash2, Wifi } from "lucide-react";
import { api, sentinelQueries, type Resource } from "../api/client";
import { toast } from "../store/toastStore";
import { Badge, Button, ModalDialog } from "./ui";

export interface PresenceMemberConfig {
    name: string;
    mac: string;
}

export interface PresenceConfig {
    members: PresenceMemberConfig[];
    grace_minutes: number;
}

export interface PresenceMemberLive {
    name: string;
    mac: string;
    home: boolean;
    last_seen_at?: string | null;
}

export interface PresenceLiveState {
    members: PresenceMemberLive[];
    home_count: number;
    total_count: number;
    occupied: boolean;
}

export interface UniFiActiveClient {
    mac: string;
    name: string;
    ip: string;
    is_wired: boolean;
    signal?: number | null;
    essid?: string | null;
}

export function extractUniFiClients(resources: Resource[]): UniFiActiveClient[] {
    const out: UniFiActiveClient[] = [];
    const seen = new Set<string>();
    for (const r of resources) {
        if ((r.kind as string) !== "network_device") continue;
        const st = (r.state ?? {}) as Record<string, unknown>;
        if (!Array.isArray(st.active_clients)) continue;
        for (const item of st.active_clients) {
            if (!item || typeof item !== "object") continue;
            const obj = item as Record<string, unknown>;
            const mac = typeof obj.mac === "string" ? obj.mac.toLowerCase() : "";
            if (!mac || seen.has(mac)) continue;
            seen.add(mac);
            out.push({
                mac,
                name: typeof obj.name === "string" && obj.name.length > 0 ? obj.name : mac,
                ip: typeof obj.ip === "string" ? obj.ip : "",
                is_wired: Boolean(obj.is_wired),
                signal: typeof obj.signal === "number" ? obj.signal : null,
                essid: typeof obj.essid === "string" ? obj.essid : null,
            });
        }
    }
    return out;
}

export function HouseholdPresenceCard() {
    const qc = useQueryClient();
    const { data: resources = [] } = useQuery(sentinelQueries.resources());
    const { data: cfgRaw } = useQuery({
        queryKey: ["preference", "household_presence"],
        queryFn: () => api.getPreference("household_presence") as Promise<Partial<PresenceConfig> | null>,
    });
    const { data: liveRaw } = useQuery({
        queryKey: ["preference", "household_presence_state"],
        queryFn: () =>
            api.getPreference("household_presence_state") as Promise<Partial<PresenceLiveState> | null>,
        refetchInterval: 20_000,
    });

    const [sheetOpen, setSheetOpen] = useState(false);
    const [searchText, setSearchText] = useState("");
    const [selectedMac, setSelectedMac] = useState("");
    const [memberName, setMemberName] = useState("");

    const config: PresenceConfig = useMemo(
        () => ({
            members: Array.isArray(cfgRaw?.members) ? cfgRaw.members : [],
            grace_minutes: typeof cfgRaw?.grace_minutes === "number" ? cfgRaw.grace_minutes : 3,
        }),
        [cfgRaw],
    );

    const clients = useMemo(() => extractUniFiClients(resources), [resources]);
    const connectedSet = useMemo(() => new Set(clients.map((c) => c.mac)), [clients]);

    const liveMembers = useMemo(() => {
        const liveByMac = new Map<string, PresenceMemberLive>();
        if (Array.isArray(liveRaw?.members)) {
            for (const m of liveRaw.members) {
                liveByMac.set(m.mac.toLowerCase(), m);
            }
        }
        return config.members.map((m) => {
            const mac = m.mac.toLowerCase();
            const live = liveByMac.get(mac);
            const home = live ? live.home : connectedSet.has(mac);
            return {
                name: m.name,
                mac,
                home,
                last_seen_at: live?.last_seen_at ?? null,
            };
        });
    }, [config.members, liveRaw, connectedSet]);

    const saveMut = useMutation({
        mutationFn: (next: PresenceConfig) => api.putPreference("household_presence", next),
        onSuccess: (_res, next) => {
            qc.setQueryData(["preference", "household_presence"], next);
            toast.ok("Presence settings saved");
            setSheetOpen(false);
            setSelectedMac("");
            setMemberName("");
        },
        onError: (err) => toast.err(err instanceof Error ? err.message : "Failed to save presence"),
    });

    const filteredWifiClients = useMemo(() => {
        const q = searchText.trim().toLowerCase();
        const configuredMacs = new Set(config.members.map((m) => m.mac.toLowerCase()));
        return clients
            .filter((c) => !c.is_wired && !configuredMacs.has(c.mac))
            .filter((c) => !q || c.name.toLowerCase().includes(q) || c.mac.includes(q) || c.ip.includes(q));
    }, [clients, config.members, searchText]);

    const handleAddMember = (e: FormEvent) => {
        e.preventDefault();
        const mac = selectedMac.trim().toLowerCase();
        const name = memberName.trim();
        if (!mac || !name) return;
        const nextMembers = [...config.members.filter((m) => m.mac.toLowerCase() !== mac), { name, mac }];
        saveMut.mutate({ ...config, members: nextMembers });
    };

    const handleRemoveMember = (mac: string) => {
        saveMut.mutate({
            ...config,
            members: config.members.filter((m) => m.mac.toLowerCase() !== mac.toLowerCase()),
        });
    };

    const homeCount = liveMembers.filter((m) => m.home).length;

    return (
        <>
            <section className="sentinel-surface-card space-y-3.5 rounded-[22px] p-4 sm:p-5">
                <div className="flex flex-wrap items-center justify-between gap-2.5">
                    <div className="flex items-center gap-2.5">
                        <span className="flex h-10 w-10 items-center justify-center rounded-2xl bg-[var(--accent-soft)] text-[var(--accent)]">
                            <Home className="h-5 w-5" />
                        </span>
                        <div>
                            <div className="flex items-center gap-2">
                                <h2 className="text-[16px] font-semibold tracking-tight text-[var(--text-primary)]">
                                    Home &amp; Away Presence
                                </h2>
                                {liveMembers.length > 0 && (
                                    <Badge tone={homeCount > 0 ? "ok" : "neutral"}>
                                        {homeCount > 0 ? `${homeCount} Home` : "Everyone Away"}
                                    </Badge>
                                )}
                            </div>
                            <p className="text-[12.5px] text-[var(--text-muted)]">
                                Automatic local Wi-Fi presence via UniFi — zero phone battery drain
                            </p>
                        </div>
                    </div>

                    <button
                        type="button"
                        onClick={() => setSheetOpen(true)}
                        className="inline-flex min-h-[36px] cursor-pointer items-center gap-1.5 rounded-full bg-[var(--accent)] px-3.5 text-[13px] font-semibold text-[var(--accent-fg)] shadow-sm transition hover:bg-[var(--accent-hover)] active:scale-[0.97]"
                    >
                        <Plus className="h-3.5 w-3.5" />
                        Add Phone
                    </button>
                </div>

                {liveMembers.length === 0 ? (
                    <div className="rounded-2xl bg-[var(--bg-subtle)]/50 px-4 py-5 text-center">
                        <p className="text-[13px] font-medium text-[var(--text-primary)]">
                            Pick your phones from Wi-Fi to enable automatic Home &amp; Away
                        </p>
                        <p className="mt-1 text-[12px] text-[var(--text-muted)]">
                            {clients.filter((c) => !c.is_wired).length} Wi-Fi devices currently connected
                        </p>
                    </div>
                ) : (
                    <div className="space-y-3">
                        <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                            {liveMembers.map((m) => (
                                <div
                                    key={m.mac}
                                    className="flex items-center justify-between gap-3 rounded-2xl bg-[var(--bg-subtle)]/65 px-3.5 py-3"
                                >
                                    <div className="flex min-w-0 items-center gap-2.5">
                                        <span
                                            className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-full ${
                                                m.home
                                                    ? "bg-[var(--status-ok-bg)] text-[var(--status-ok)]"
                                                    : "bg-[var(--bg-canvas)] text-[var(--text-muted)]"
                                            }`}
                                        >
                                            <Smartphone className="h-4 w-4" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="truncate text-[14px] font-semibold text-[var(--text-primary)]">
                                                {m.name}
                                            </div>
                                            <div className="text-[11.5px] text-[var(--text-muted)]">
                                                {m.home ? "Home on Wi-Fi" : "Away"}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        <Badge tone={m.home ? "ok" : "neutral"}>
                                            {m.home ? "Home" : "Away"}
                                        </Badge>
                                        <button
                                            type="button"
                                            aria-label={`Remove ${m.name}`}
                                            onClick={() => handleRemoveMember(m.mac)}
                                            className="flex h-8 w-8 cursor-pointer items-center justify-center rounded-full text-[var(--text-muted)] hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)]"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                </div>
                            ))}
                        </div>

                        <div className="flex flex-wrap items-center justify-between gap-2 text-[12px] text-[var(--text-muted)]">
                            <span>Away delay (prevents Wi-Fi sleep false triggers)</span>
                            <div className="inline-flex gap-1">
                                {[3, 5, 10].map((mins) => (
                                    <button
                                        key={mins}
                                        type="button"
                                        onClick={() => saveMut.mutate({ ...config, grace_minutes: mins })}
                                        className={`cursor-pointer rounded-full px-2.5 py-1 text-[11.5px] font-semibold transition ${
                                            config.grace_minutes === mins
                                                ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                : "bg-[var(--bg-subtle)] text-[var(--text-secondary)]"
                                        }`}
                                    >
                                        {mins}m
                                    </button>
                                ))}
                            </div>
                        </div>
                    </div>
                )}
            </section>

            <ModalDialog
                open={sheetOpen}
                onOpenChange={setSheetOpen}
                title="Track Household Phone"
                description="Tap a phone connected to your Wi-Fi to detect when someone comes home or leaves."
                size="sm"
                footer={
                    <>
                        <Button variant="ghost" size="sm" onClick={() => setSheetOpen(false)}>
                            Cancel
                        </Button>
                        <Button
                            type="submit"
                            form="presence-add-form"
                            variant="primary"
                            size="sm"
                            disabled={saveMut.isPending || !selectedMac.trim() || !memberName.trim()}
                        >
                            Save Phone
                        </Button>
                    </>
                }
            >
                <form id="presence-add-form" onSubmit={handleAddMember} className="space-y-4">
                    <div>
                        <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                            Person&apos;s Name
                        </label>
                        <input
                            type="text"
                            value={memberName}
                            onChange={(e) => setMemberName(e.target.value)}
                            placeholder="e.g. Andy or Sarah"
                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3.5 py-2.5 text-[14px] text-[var(--text-primary)]"
                        />
                    </div>

                    <div className="space-y-2">
                        <label className="block text-xs font-medium text-[var(--text-secondary)]">
                            Choose Wi-Fi Device
                        </label>
                        <div className="relative">
                            <Search className="pointer-events-none absolute top-1/2 left-3 h-4 w-4 -translate-y-1/2 text-[var(--text-muted)]" />
                            <input
                                type="text"
                                value={searchText}
                                onChange={(e) => setSearchText(e.target.value)}
                                placeholder="Search phones on Wi-Fi…"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-2 pr-3 pl-9 text-[13.5px] text-[var(--text-primary)]"
                            />
                        </div>

                        <div className="max-h-56 space-y-1.5 overflow-y-auto pr-0.5">
                            {filteredWifiClients.length === 0 ? (
                                <p className="py-4 text-center text-xs text-[var(--text-muted)]">
                                    No matching Wi-Fi devices found.
                                </p>
                            ) : (
                                filteredWifiClients.slice(0, 30).map((c) => {
                                    const picked = selectedMac === c.mac;
                                    return (
                                        <button
                                            key={c.mac}
                                            type="button"
                                            onClick={() => {
                                                setSelectedMac(c.mac);
                                                if (!memberName.trim()) {
                                                    setMemberName(
                                                        c.name.replace(/'s\s+iPhone.*/i, "").trim(),
                                                    );
                                                }
                                            }}
                                            className={`flex w-full cursor-pointer items-center justify-between gap-2 rounded-xl px-3 py-2.5 text-left transition ${
                                                picked
                                                    ? "bg-[var(--accent)] text-[var(--accent-fg)]"
                                                    : "bg-[var(--bg-subtle)]/70 text-[var(--text-primary)] hover:bg-[var(--bg-hover)]"
                                            }`}
                                        >
                                            <div className="flex min-w-0 items-center gap-2">
                                                <Wifi className="h-3.5 w-3.5 shrink-0 opacity-75" />
                                                <div className="min-w-0">
                                                    <div className="truncate text-[13px] font-semibold">
                                                        {c.name}
                                                    </div>
                                                    <div className="truncate font-mono text-[10.5px] opacity-70">
                                                        {c.ip || c.mac}
                                                    </div>
                                                </div>
                                            </div>
                                            {c.signal !== null && c.signal !== undefined && (
                                                <span className="shrink-0 font-mono text-[11px] opacity-75">
                                                    {c.signal} dBm
                                                </span>
                                            )}
                                        </button>
                                    );
                                })
                            )}
                        </div>
                    </div>
                </form>
            </ModalDialog>
        </>
    );
}
