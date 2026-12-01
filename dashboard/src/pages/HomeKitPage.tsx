import { useMemo } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Home, Trash2 } from "lucide-react";
import QRCode from "qrcode";
import { api } from "../api/client";
import {
    Badge,
    Button,
    EmptyState,
    MetricStrip,
    PageHeader,
    Section,
    formatAppleHomeMode,
} from "../components/ui";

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
        <svg
            viewBox={`-3 -3 ${qr.size + 6} ${qr.size + 6}`}
            className="mx-auto h-44 w-44"
            role="img"
            aria-label={`Apple HomeKit pairing QR code ${value}`}
        >
            <rect x={-3} y={-3} width={qr.size + 6} height={qr.size + 6} fill="#ffffff" />
            <path d={qr.path} fill="#000000" />
        </svg>
    );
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

    const publishMut = useMutation({
        mutationFn: (v: { resource_id: string; published: boolean }) =>
            api.executeCommand({
                command_name: "homekit.publish_resource",
                resource_id: v.resource_id,
                input: { published: v.published },
            }),
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["homekit-status"] });
            void qc.invalidateQueries({ queryKey: ["homekit-published"] });
            void qc.invalidateQueries({ queryKey: ["resources"] });
        },
    });

    const unpairMut = useMutation({
        mutationFn: api.removeHomekitPairing,
        onSuccess: () => {
            void qc.invalidateQueries({ queryKey: ["homekit-status"] });
            void qc.invalidateQueries({ queryKey: ["homekit-pairings"] });
        },
    });

    const pubMap = new Map(published.map((p) => [p.resource_id, p]));
    const bridgeCandidates = resources.filter((r) => r.apple_home_mode !== "not_applicable");

    return (
        <div className="mx-auto max-w-6xl space-y-5">
            <PageHeader
                title="Apple Home Bridge"
                description="Native Rust HAP-IP bridge extending Apple Home for non-native devices while preserving direct HomeKit & Matter devices unproxied."
            />

            <MetricStrip
                items={[
                    {
                        label: "HAP-IP Bridge",
                        value: status?.running ? "Running" : "Stopped",
                        hint: status ? `TCP :${status.port}` : undefined,
                    },
                    {
                        label: "mDNS Bonjour",
                        value: status?.mdns_active ? "Active" : "Inactive",
                        hint: "_hap._tcp",
                    },
                    { label: "Paired Controllers", value: status?.paired_controllers ?? 0 },
                    {
                        label: "Media Fallback",
                        value: status?.ffmpeg_available ? "FFmpeg Ready" : "Passthrough Only",
                        hint: `c# ${status?.config_number ?? 1}`,
                    },
                ]}
            />

            <div className="grid gap-5 lg:grid-cols-3">
                <Section
                    title="Pairing Identity"
                    subtitle="Scan QR code in Apple Home or pick Sentinel Bridge under More options"
                >
                    {status ? (
                        <div className="space-y-3">
                            <div className="mx-auto max-w-[240px] rounded-[var(--radius-md)] border-2 border-[#111827] bg-white p-3.5 text-center text-[#111827] shadow-sm">
                                <div className="mb-2 flex items-center justify-center gap-2 border-b border-[#e5e7eb] pb-2">
                                    <Home className="h-5 w-5 text-[#111827]" />
                                    <div className="font-mono text-xl font-bold tracking-widest">
                                        {status.setup_code}
                                    </div>
                                </div>
                                <HomeKitQrCode value={status.setup_uri} />
                                <div className="mt-1.5 font-mono text-[10px] text-[#6b7280]">
                                    {status.setup_uri}
                                </div>
                            </div>
                            <p className="text-[11px] leading-relaxed text-[var(--text-muted)]">
                                In the iOS Home app tap <strong>+</strong> → <strong>Add Accessory</strong>{" "}
                                and scan this QR code. If entering manually, tap{" "}
                                <strong>More options…</strong> and choose{" "}
                                <strong>{status.bridge_name}</strong> (the bottom <em>Enter code…</em> field
                                expects an 11-digit Matter code, not an 8-digit HomeKit code).
                            </p>
                            <dl className="space-y-1.5 text-xs">
                                <div className="flex justify-between">
                                    <dt className="text-[var(--text-muted)]">Bridge Name</dt>
                                    <dd className="font-medium">{status.bridge_name}</dd>
                                </div>
                                <div className="flex justify-between">
                                    <dt className="text-[var(--text-muted)]">Device ID</dt>
                                    <dd className="font-mono">{status.device_id}</dd>
                                </div>
                                <div className="flex justify-between">
                                    <dt className="text-[var(--text-muted)]">Setup Hash (sh)</dt>
                                    <dd className="font-mono">{status.setup_hash}</dd>
                                </div>
                                <div className="flex justify-between">
                                    <dt className="text-[var(--text-muted)]">Config Number (c#)</dt>
                                    <dd className="font-mono">{status.config_number}</dd>
                                </div>
                            </dl>
                        </div>
                    ) : (
                        <div className="text-xs text-[var(--text-muted)]">Loading bridge identity...</div>
                    )}
                </Section>

                <Section
                    title="Selective Accessory Publication"
                    subtitle="Native HomeKit / Matter devices stay direct; only bridge devices that lack native support"
                    className="lg:col-span-2"
                >
                    {bridgeCandidates.length === 0 ? (
                        <EmptyState
                            title="No bridgeable accessories yet"
                            description="Discover cameras, floodlights, or sensors via UniFi Protect first."
                        />
                    ) : (
                        <div className="divide-y divide-[var(--border-subtle)]">
                            {bridgeCandidates.map((r) => {
                                const pub = pubMap.get(r.id);
                                const isNative = r.apple_home_mode === "native_direct";
                                const isPublished = Boolean(pub?.published);
                                const ah = formatAppleHomeMode(r.apple_home_mode);
                                return (
                                    <div
                                        key={r.id}
                                        className="flex flex-wrap items-center justify-between gap-2 py-2.5 first:pt-0 last:pb-0"
                                    >
                                        <div>
                                            <div className="flex items-center gap-2">
                                                <span className="text-[13px] font-medium">{r.name}</span>
                                                <Badge tone={ah.tone}>{ah.label}</Badge>
                                                {pub && (
                                                    <span className="font-mono text-[11px] text-[var(--text-muted)]">
                                                        AID {pub.aid}
                                                    </span>
                                                )}
                                            </div>
                                            <div className="text-xs text-[var(--text-muted)]">
                                                {isNative
                                                    ? "Operates directly with Apple Home / Matter; proxying intentionally disabled."
                                                    : `${r.model ?? r.kind} · ${r.capabilities.map((c) => c.kind).join(", ")}`}
                                            </div>
                                        </div>
                                        {!isNative && (
                                            <Button
                                                size="sm"
                                                variant={isPublished ? "secondary" : "primary"}
                                                disabled={publishMut.isPending}
                                                onClick={() =>
                                                    publishMut.mutate({
                                                        resource_id: r.id,
                                                        published: !isPublished,
                                                    })
                                                }
                                            >
                                                {isPublished ? "Unpublish" : "Publish to Apple Home"}
                                            </Button>
                                        )}
                                    </div>
                                );
                            })}
                        </div>
                    )}
                </Section>
            </div>

            <Section
                title="Paired Apple Home Controllers"
                subtitle="Ed25519 long-term controller trust records"
            >
                {pairings.length === 0 ? (
                    <div className="text-xs text-[var(--text-muted)]">
                        No Apple Home controllers paired yet. Add accessory in the iOS Home app using the
                        setup code above.
                    </div>
                ) : (
                    <div className="divide-y divide-[var(--border-subtle)]">
                        {pairings.map((p) => (
                            <div
                                key={p.controller_id}
                                className="flex items-center justify-between py-2 text-xs"
                            >
                                <div>
                                    <div className="font-mono font-medium">{p.controller_id}</div>
                                    <div className="text-[var(--text-muted)]">
                                        Paired {new Date(p.paired_at).toLocaleString()} · permissions{" "}
                                        {p.permissions}
                                    </div>
                                </div>
                                <Button
                                    size="sm"
                                    variant="danger"
                                    onClick={() => unpairMut.mutate(p.controller_id)}
                                >
                                    <Trash2 className="h-3.5 w-3.5" /> Remove
                                </Button>
                            </div>
                        ))}
                    </div>
                )}
            </Section>
        </div>
    );
}
