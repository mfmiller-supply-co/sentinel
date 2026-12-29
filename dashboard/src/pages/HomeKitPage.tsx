import { useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import {
    Bell,
    Camera,
    Check,
    ChevronDown,
    Copy,
    Cpu,
    Home,
    Lightbulb,
    PlugZap,
    Radio,
    Search,
    ShieldCheck,
    Smartphone,
    Thermometer,
    Trash2,
} from "lucide-react";
import QRCode from "qrcode";
import { api, type Resource } from "../api/client";
import { Badge, Button, EmptyState, IosSwitch, PageHeader, SegmentedControl } from "../components/ui";
import { toast } from "../store/toastStore";

function HomeKitQrCode({ value }: { value: string }) {
    const qr = useMemo(() => {
        const model = QRCode.create(value, { errorCorrectionLevel: "M" });
        const size = model.modules.size;
        const data = model.modules.data;
        const parts: string[] = [];
        for (let y = 0; y < size; y++) {
            for (let x = 0; x < size; x++) {
                if (data[y * size + x]) {
                    parts.push(`M${x},${y}h1v1h-1z`);
                }
            }
        }
        return { size, path: parts.join("") };
    }, [value]);

    return (
        <div
            className="mx-auto inline-flex flex-col items-center rounded-[20px] border bg-[var(--bg-surface-solid)] p-2.5 shadow-[var(--shadow-md)]"
            style={{
                borderColor: "color-mix(in srgb, var(--accent) 30%, var(--border-subtle))",
            }}
        >
            <div
                className="overflow-hidden rounded-xl border"
                style={{
                    backgroundColor: "var(--qr-plate)",
                    borderColor: "color-mix(in srgb, var(--qr-ink) 14%, transparent)",
                }}
            >
                <svg
                    viewBox={`-3 -3 ${qr.size + 6} ${qr.size + 6}`}
                    className="block h-40 w-40"
                    role="img"
                    aria-label={`Apple HomeKit pairing QR code ${value}`}
                >
                    <rect x={-3} y={-3} width={qr.size + 6} height={qr.size + 6} fill="var(--qr-plate)" />
                    <path d={qr.path} fill="var(--qr-ink)" />
                </svg>
            </div>
            <div className="mt-2 font-mono text-[9.5px] font-semibold uppercase tracking-[0.12em] text-[var(--text-secondary)]">
                SENTINEL · HOMEKIT
            </div>
        </div>
    );
}

function deviceKindIcon(kind: string) {
    switch (kind) {
        case "camera":
            return Camera;
        case "doorbell":
            return Bell;
        case "light":
        case "light_group":
        case "floodlight":
            return Lightbulb;
        case "thermostat":
            return Thermometer;
        case "outlet":
        case "switch":
            return PlugZap;
        default:
            return Radio;
    }
}

function friendlyKindLabel(kind: string): string {
    switch (kind) {
        case "camera":
            return "Camera";
        case "doorbell":
            return "Doorbell";
        case "floodlight":
            return "Floodlight";
        case "light":
            return "Light";
        case "light_group":
            return "Room";
        case "thermostat":
            return "Thermostat";
        case "outlet":
            return "Smart Outlet";
        case "sensor":
            return "Sensor";
        default:
            return kind.replaceAll("_", " ");
    }
}

function shortControllerId(id: string): string {
    if (id.length <= 16) return id;
    return `${id.slice(0, 8)}…${id.slice(-6)}`;
}

export function HomeKitPage() {
    const qc = useQueryClient();
    const { data: status } = useQuery({ queryKey: ["homekit-status"], queryFn: api.homekitStatus });
    const { data: pairings = [] } = useQuery({
        queryKey: ["homekit-pairings"],
        queryFn: api.homekitPairings,
    });
    const { data: published = [] } = useQuery({
        queryKey: ["homekit-published"],
        queryFn: api.homekitPublished,
    });
    const { data: resources = [] } = useQuery({ queryKey: ["resources"], queryFn: api.listResources });

    const [tab, setTab] = useState<"bridgeable" | "published" | "native">("bridgeable");
    const [query, setQuery] = useState("");
    const [copiedCode, setCopiedCode] = useState(false);
    const [showTechDetails, setShowTechDetails] = useState(false);
    const [pendingIds, setPendingIds] = useState<Set<string>>(() => new Set());

    const publishMut = useMutation({
        mutationFn: (v: { resource: Resource; published: boolean }) =>
            api.executeCommand({
                command_name: "homekit.publish_resource",
                resource_id: v.resource.id,
                input: { published: v.published },
            }),
        onMutate: ({ resource }) => {
            setPendingIds((prev) => {
                const next = new Set(prev);
                next.add(resource.id);
                return next;
            });
        },
        onSuccess: (_data, vars) => {
            toast.ok(
                vars.published
                    ? `Added "${vars.resource.name}" to Apple Home — look in Sentinel Bridge's room to move it.`
                    : `Removed "${vars.resource.name}" from Apple Home`,
            );
            void qc.invalidateQueries({ queryKey: ["homekit-status"] });
            void qc.invalidateQueries({ queryKey: ["homekit-published"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to update Apple Home bridge");
        },
        onSettled: (_data, _err, vars) => {
            setPendingIds((prev) => {
                const next = new Set(prev);
                next.delete(vars.resource.id);
                return next;
            });
        },
    });

    const unpairMut = useMutation({
        mutationFn: api.removeHomekitPairing,
        onSuccess: () => {
            toast.ok("Removed paired Apple Home controller");
            void qc.invalidateQueries({ queryKey: ["homekit-status"] });
            void qc.invalidateQueries({ queryKey: ["homekit-pairings"] });
        },
        onError: (err) => {
            toast.err(err instanceof Error ? err.message : "Failed to remove pairing");
        },
    });

    const pubMap = useMemo(() => new Map(published.map((p) => [p.resource_id, p])), [published]);

    const { bridgeable, publishedDevices, nativeDevices } = useMemo(() => {
        const candidates = resources.filter((r) => r.apple_home_mode !== "not_applicable");
        const br: Resource[] = [];
        const pub: Resource[] = [];
        const nat: Resource[] = [];
        for (const r of candidates) {
            if (r.apple_home_mode === "native_direct") {
                nat.push(r);
            } else {
                br.push(r);
                if (pubMap.get(r.id)?.published) {
                    pub.push(r);
                }
            }
        }
        const byName = (a: Resource, b: Resource) => a.name.localeCompare(b.name);
        br.sort((a, b) => {
            const aPub = pubMap.get(a.id)?.published ? 0 : 1;
            const bPub = pubMap.get(b.id)?.published ? 0 : 1;
            return aPub !== bPub ? aPub - bPub : byName(a, b);
        });
        pub.sort(byName);
        nat.sort(byName);
        return { bridgeable: br, publishedDevices: pub, nativeDevices: nat };
    }, [pubMap, resources]);

    const activeList =
        tab === "bridgeable" ? bridgeable : tab === "published" ? publishedDevices : nativeDevices;

    const filteredList = useMemo(() => {
        const q = query.trim().toLowerCase();
        if (!q) return activeList;
        return activeList.filter(
            (r) =>
                r.name.toLowerCase().includes(q) ||
                (r.model ?? "").toLowerCase().includes(q) ||
                friendlyKindLabel(r.kind).toLowerCase().includes(q),
        );
    }, [activeList, query]);

    const copySetupCode = async () => {
        if (!status?.setup_code) return;
        try {
            await navigator.clipboard.writeText(status.setup_code);
            setCopiedCode(true);
            toast.ok("Copied setup code");
            window.setTimeout(() => setCopiedCode(false), 1800);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    return (
        <div className="w-full min-w-0 space-y-5 pb-8">
            <PageHeader
                title="Apple Home"
                description="Share cameras, doorbells, and non-HomeKit devices with the iOS Home app."
                actions={
                    <div className="flex flex-wrap items-center gap-2">
                        <Badge tone={status?.running ? "ok" : "warn"}>
                            <span className="inline-flex items-center gap-1.5">
                                <span
                                    className={`h-1.5 w-1.5 rounded-full ${
                                        status?.running ? "bg-[var(--status-ok)]" : "bg-[var(--status-warn)]"
                                    }`}
                                />
                                {status?.running ? "Bridge Online" : "Bridge Stopped"}
                            </span>
                        </Badge>
                        <Badge tone="neutral">{publishedDevices.length} in Home</Badge>
                        <Badge tone="neutral">
                            {pairings.length} {pairings.length === 1 ? "Home linked" : "Homes linked"}
                        </Badge>
                    </div>
                }
            />

            <div className="grid gap-5 lg:grid-cols-12">
                {/* ── Left / Primary: Devices in Apple Home ── */}
                <section className="sentinel-surface-card flex min-w-0 flex-col gap-4 rounded-2xl p-4 sm:p-5 lg:col-span-8">
                    <div className="flex min-w-0 flex-wrap items-center justify-between gap-3">
                        <SegmentedControl
                            ariaLabel="Apple Home device filter"
                            value={tab}
                            onChange={setTab}
                            tone="accent"
                            className="w-full sm:w-auto"
                            options={[
                                { value: "bridgeable", label: `Devices (${bridgeable.length})` },
                                { value: "published", label: `In Home (${publishedDevices.length})` },
                                { value: "native", label: `Direct (${nativeDevices.length})` },
                            ]}
                        />

                        {activeList.length > 5 && (
                            <div className="relative w-full sm:w-56">
                                <Search className="pointer-events-none absolute top-1/2 left-3 h-3.5 w-3.5 -translate-y-1/2 text-[var(--text-muted)]" />
                                <input
                                    value={query}
                                    onChange={(e) => setQuery(e.target.value)}
                                    placeholder="Filter devices…"
                                    className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] py-1.5 pr-3 pl-8 text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                        )}
                    </div>

                    {tab === "published" && publishedDevices.length > 0 && (
                        <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                            <Home className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span>
                                Newly bridged devices first appear in{" "}
                                <strong>{status?.bridge_name ?? "Sentinel Bridge"}&rsquo;s room</strong>{" "}
                                inside Apple Home (or under Home Settings → Home Hubs &amp; Bridges →{" "}
                                {status?.bridge_name ?? "Sentinel Bridge"}). Move them to any room from there.
                            </span>
                        </div>
                    )}

                    {tab === "native" && (
                        <div className="flex items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 px-3.5 py-2.5 text-xs text-[var(--text-secondary)]">
                            <ShieldCheck className="h-4 w-4 shrink-0 text-[var(--accent)]" />
                            <span>
                                These devices already support Apple Home or Matter directly, so Sentinel
                                leaves them unproxied to avoid duplicates.
                            </span>
                        </div>
                    )}

                    {filteredList.length === 0 ? (
                        <EmptyState
                            title={
                                query.trim()
                                    ? "No matching devices"
                                    : tab === "published"
                                      ? "No devices shared yet"
                                      : tab === "native"
                                        ? "No direct HomeKit devices"
                                        : "No bridgeable devices yet"
                            }
                            description={
                                query.trim()
                                    ? "Try a different search term."
                                    : tab === "published"
                                      ? "Flip any switch in the Devices tab to publish it to Apple Home."
                                      : "Connect an integration to share devices with Apple Home."
                            }
                            action={
                                !query.trim() && tab === "bridgeable" ? (
                                    <Link to="/integrations">
                                        <Button size="sm" variant="primary">
                                            Open Integrations →
                                        </Button>
                                    </Link>
                                ) : undefined
                            }
                        />
                    ) : (
                        <div className="grid gap-2.5 sm:grid-cols-2">
                            {filteredList.map((r) => {
                                const pub = pubMap.get(r.id);
                                const isNative = r.apple_home_mode === "native_direct";
                                const isPublished = Boolean(pub?.published);
                                const isBusy = pendingIds.has(r.id);
                                const Icon = deviceKindIcon(r.kind);
                                const subtitle = r.model
                                    ? `${friendlyKindLabel(r.kind)} · ${r.model}`
                                    : friendlyKindLabel(r.kind);

                                return (
                                    <div
                                        key={r.id}
                                        className={`flex items-center justify-between gap-3 rounded-2xl border p-3.5 transition ${
                                            isPublished
                                                ? "border-[var(--accent)]/40 bg-[var(--accent-soft)]/15"
                                                : "border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 hover:border-[var(--border-strong)]"
                                        }`}
                                    >
                                        <Link
                                            to="/resources/$resourceId"
                                            params={{ resourceId: r.id }}
                                            className="group flex min-w-0 flex-1 items-center gap-3 focus:outline-none"
                                        >
                                            <div
                                                className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border transition ${
                                                    isPublished
                                                        ? "border-[var(--accent)]/50 bg-[var(--accent-soft)] text-[var(--accent)]"
                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)] text-[var(--text-muted)]"
                                                }`}
                                            >
                                                <Icon className="h-4.5 w-4.5" />
                                            </div>
                                            <div className="min-w-0">
                                                <div className="truncate text-[13.5px] font-semibold text-[var(--text-primary)] transition-colors group-hover:text-[var(--accent)]">
                                                    {r.name}
                                                </div>
                                                <div className="truncate text-[11.5px] text-[var(--text-muted)]">
                                                    {subtitle}
                                                </div>
                                            </div>
                                        </Link>

                                        {isNative ? (
                                            <Badge tone="ok">Direct</Badge>
                                        ) : (
                                            <IosSwitch
                                                size="sm"
                                                checked={isPublished}
                                                disabled={isBusy}
                                                ariaLabel={`Share ${r.name} with Apple Home`}
                                                onChange={(next) =>
                                                    publishMut.mutate({
                                                        resource: r,
                                                        published: next,
                                                    })
                                                }
                                            />
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </section>

                {/* ── Right Sidebar: Pairing Card + Connected Apple Homes ── */}
                <aside className="min-w-0 space-y-5 lg:col-span-4">
                    {/* Pair with iOS Home */}
                    <section className="sentinel-surface-card space-y-4 rounded-2xl p-4 sm:p-5">
                        <div className="flex items-center justify-between gap-2">
                            <div>
                                <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                    Add to Apple Home
                                </h2>
                                <p className="text-xs text-[var(--text-muted)]">Scan with the iOS Home app</p>
                            </div>
                            {status?.setup_code && (
                                <Button size="sm" variant="ghost" onClick={() => void copySetupCode()}>
                                    {copiedCode ? (
                                        <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3.5 w-3.5" />
                                    )}
                                    {copiedCode ? "Copied" : "Copy"}
                                </Button>
                            )}
                        </div>

                        {status ? (
                            <>
                                {/* Authentic Apple HomeKit Setup Label */}
                                <div className="mx-auto max-w-[228px] rounded-2xl border-2 border-zinc-900 bg-white p-3.5 text-center text-zinc-900 shadow-sm">
                                    <div className="mb-2 flex items-center justify-center gap-2 border-b border-zinc-200 pb-2">
                                        <Home className="h-4.5 w-4.5 text-zinc-900" />
                                        <span className="font-mono text-lg font-bold tracking-[0.14em]">
                                            {status.setup_code}
                                        </span>
                                    </div>
                                    <HomeKitQrCode value={status.setup_uri} />
                                </div>

                                <ol className="space-y-1.5 text-xs leading-relaxed text-[var(--text-secondary)]">
                                    <li className="flex gap-2">
                                        <span className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[10px] font-bold text-[var(--accent)]">
                                            1
                                        </span>
                                        <span>
                                            Open <strong>Apple Home</strong> → tap <strong>+</strong> →{" "}
                                            <strong>Add Accessory</strong>.
                                        </span>
                                    </li>
                                    <li className="flex gap-2">
                                        <span className="flex h-4.5 w-4.5 shrink-0 items-center justify-center rounded-full bg-[var(--accent-soft)] text-[10px] font-bold text-[var(--accent)]">
                                            2
                                        </span>
                                        <span>
                                            Scan the QR above, or tap <strong>More options…</strong> and pick{" "}
                                            <strong>{status.bridge_name}</strong>.
                                        </span>
                                    </li>
                                </ol>

                                {/* Collapsible Technical Diagnostics */}
                                <div className="border-t border-[var(--border-subtle)] pt-3">
                                    <button
                                        type="button"
                                        onClick={() => setShowTechDetails((v) => !v)}
                                        className="flex w-full cursor-pointer items-center justify-between text-xs font-medium text-[var(--text-muted)] transition hover:text-[var(--text-primary)]"
                                    >
                                        <span className="inline-flex items-center gap-1.5">
                                            <Cpu className="h-3.5 w-3.5" />
                                            Bridge diagnostics
                                        </span>
                                        <ChevronDown
                                            className={`h-3.5 w-3.5 transition-transform ${
                                                showTechDetails ? "rotate-180" : ""
                                            }`}
                                        />
                                    </button>
                                    {showTechDetails && (
                                        <dl className="mt-2.5 space-y-1.5 rounded-xl bg-[var(--bg-canvas)]/70 p-3 text-[11.5px]">
                                            <div className="flex justify-between gap-2">
                                                <dt className="text-[var(--text-muted)]">Bridge</dt>
                                                <dd className="font-medium text-[var(--text-primary)]">
                                                    {status.bridge_name}
                                                </dd>
                                            </div>
                                            <div className="flex justify-between gap-2">
                                                <dt className="text-[var(--text-muted)]">Port &amp; mDNS</dt>
                                                <dd className="font-mono text-[var(--text-primary)]">
                                                    :{status.port} · {status.mdns_active ? "active" : "off"}
                                                </dd>
                                            </div>
                                            <div className="flex justify-between gap-2">
                                                <dt className="text-[var(--text-muted)]">Video Engine</dt>
                                                <dd className="text-[var(--text-primary)]">
                                                    {status.ffmpeg_available ? "FFmpeg Ready" : "Passthrough"}
                                                </dd>
                                            </div>
                                            <div className="flex justify-between gap-2">
                                                <dt className="text-[var(--text-muted)]">Device ID</dt>
                                                <dd className="font-mono text-[var(--text-primary)]">
                                                    {status.device_id}
                                                </dd>
                                            </div>
                                            <div className="flex justify-between gap-2">
                                                <dt className="text-[var(--text-muted)]">Setup Hash / c#</dt>
                                                <dd className="font-mono text-[var(--text-primary)]">
                                                    {status.setup_hash} · #{status.config_number}
                                                </dd>
                                            </div>
                                        </dl>
                                    )}
                                </div>
                            </>
                        ) : (
                            <div className="py-6 text-center text-xs text-[var(--text-muted)]">
                                Loading bridge status…
                            </div>
                        )}
                    </section>

                    {/* Linked Apple Homes */}
                    <section className="sentinel-surface-card space-y-3 rounded-2xl p-4 sm:p-5">
                        <div className="flex items-center justify-between">
                            <h2 className="text-[15px] font-semibold text-[var(--text-primary)]">
                                Linked Apple Homes
                            </h2>
                            <Badge tone={pairings.length > 0 ? "ok" : "neutral"}>{pairings.length}</Badge>
                        </div>

                        {pairings.length === 0 ? (
                            <p className="text-xs leading-relaxed text-[var(--text-muted)]">
                                Not linked yet. Scan the QR code above in Apple Home to connect your iPhone or
                                Home Hub.
                            </p>
                        ) : (
                            <div className="space-y-2">
                                {pairings.map((p, idx) => (
                                    <div
                                        key={p.controller_id}
                                        className="flex items-center justify-between gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/70 px-3 py-2.5"
                                    >
                                        <div className="flex min-w-0 items-center gap-2.5">
                                            <div className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-[var(--accent-soft)] text-[var(--accent)]">
                                                <Smartphone className="h-4 w-4" />
                                            </div>
                                            <div className="min-w-0">
                                                <div className="flex items-center gap-1.5">
                                                    <span className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                        Apple Home {pairings.length > 1 ? `#${idx + 1}` : ""}
                                                    </span>
                                                    {p.permissions === 1 && <Badge tone="info">Admin</Badge>}
                                                </div>
                                                <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                    {shortControllerId(p.controller_id)} ·{" "}
                                                    {new Date(p.paired_at).toLocaleDateString()}
                                                </div>
                                            </div>
                                        </div>
                                        <button
                                            type="button"
                                            title="Unlink this Apple Home controller"
                                            disabled={unpairMut.isPending}
                                            onClick={() => unpairMut.mutate(p.controller_id)}
                                            className="flex h-8 w-8 shrink-0 cursor-pointer items-center justify-center rounded-lg text-[var(--text-muted)] transition hover:bg-[var(--status-err-bg)] hover:text-[var(--status-err)] disabled:opacity-50"
                                        >
                                            <Trash2 className="h-3.5 w-3.5" />
                                        </button>
                                    </div>
                                ))}
                            </div>
                        )}
                    </section>
                </aside>
            </div>
        </div>
    );
}
