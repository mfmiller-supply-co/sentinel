import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import {
    AlertCircle,
    Check,
    CheckCircle2,
    KeyRound,
    Lightbulb,
    Loader2,
    Radar,
    Sparkles,
    Wifi,
} from "lucide-react";
import { api, type DiscoveredGoveeLight } from "../api/client";
import { hapticTap } from "../pwa/nativeCapabilities";
import { toast } from "../store/toastStore";
import { Badge, Button, ModalDialog } from "./ui";

export function GoveeSetupModal({
    open,
    onOpenChange,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
}) {
    const qc = useQueryClient();
    const [apiKey, setApiKey] = useState("");
    const [manualIps, setManualIps] = useState("");
    const [scanSubnets, setScanSubnets] = useState("");
    const [showAdvanced, setShowAdvanced] = useState(false);
    const [scanning, setScanning] = useState(false);
    const [connecting, setConnecting] = useState(false);
    const [statusError, setStatusError] = useState<string | null>(null);
    const [connectedMsg, setConnectedMsg] = useState<string | null>(null);
    const [scannedOnce, setScannedOnce] = useState(false);
    const [found, setFound] = useState<DiscoveredGoveeLight[]>([]);

    const parseCsv = (raw: string): string[] =>
        raw
            .split(/[,\s]+/)
            .map((s) => s.trim())
            .filter(Boolean);

    const handleScan = async () => {
        setScanning(true);
        setStatusError(null);
        setConnectedMsg(null);
        hapticTap("light");
        try {
            const lights = await api.discoverGoveeLights({
                api_key: apiKey.trim() || null,
                target_ips: parseCsv(manualIps),
                scan_subnets: parseCsv(scanSubnets),
            });
            setFound(lights);
            setScannedOnce(true);
            if (lights.length > 0) {
                hapticTap("success");
                toast.ok(`Found ${lights.length} Govee light${lights.length === 1 ? "" : "s"}`);
            } else {
                toast.info("No Govee lights replied yet — check LAN Control in the Govee Home app");
            }
        } catch (err) {
            const msg = err instanceof Error ? err.message : "Govee discovery failed";
            setStatusError(msg);
            toast.err(msg);
        } finally {
            setScanning(false);
        }
    };

    const handleConnect = async () => {
        setConnecting(true);
        setStatusError(null);
        setConnectedMsg(null);
        hapticTap("medium");
        try {
            const targetIps = Array.from(
                new Set([
                    ...parseCsv(manualIps),
                    ...found.map((f) => f.ip).filter((ip): ip is string => Boolean(ip)),
                ]),
            );
            await api.connectGovee({
                api_key: apiKey.trim() || null,
                target_ips: targetIps,
                scan_subnets: parseCsv(scanSubnets),
            });
            await Promise.allSettled([
                qc.invalidateQueries({ queryKey: ["resources"] }),
                qc.invalidateQueries({ queryKey: ["integrations"] }),
            ]);
            const msg =
                found.length > 0
                    ? `Added ${found.length} Govee light${found.length === 1 ? "" : "s"} to Sentinel`
                    : "Govee integration enabled and syncing";
            setConnectedMsg(msg);
            hapticTap("success");
            toast.ok(msg);
            window.setTimeout(() => {
                onOpenChange(false);
            }, 900);
        } catch (err) {
            const msg = err instanceof Error ? err.message : "Could not connect Govee";
            setStatusError(msg);
            toast.err(msg);
        } finally {
            setConnecting(false);
        }
    };

    return (
        <ModalDialog
            open={open}
            size="md"
            onOpenChange={onOpenChange}
            title="Add Govee Lights"
            description="Controls Govee floor lamps, strips, bulbs, and outdoor lights directly over your Local LAN (zero cloud latency), with optional Govee Developer API key support."
        >
            <div className="space-y-4">
                {/* 1-Time Setup Checklist */}
                <div className="rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 p-3.5 text-xs text-[var(--text-secondary)]">
                    <div className="mb-1.5 flex items-center gap-1.5 font-semibold text-[var(--text-primary)]">
                        <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                        Before scanning (100% Local LAN)
                    </div>
                    <ol className="list-decimal space-y-1 pl-4 leading-relaxed">
                        <li>
                            Open the <strong>Govee Home</strong> app, tap your light, open{" "}
                            <strong>Settings (gear)</strong>, and toggle <strong>LAN Control</strong> on.
                        </li>
                        <li>
                            Sentinel automatically checks your main LAN and UniFi IoT VLAN over UDP ports{" "}
                            <span className="font-mono">4001–4003</span>.
                        </li>
                    </ol>
                </div>

                {/* Primary LAN Scan Action */}
                <div className="flex flex-wrap items-center gap-2">
                    <Button
                        variant="secondary"
                        disabled={scanning}
                        onClick={() => void handleScan()}
                        className="min-h-[42px] flex-1"
                    >
                        {scanning ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                        ) : (
                            <Radar className="h-4 w-4 text-[var(--accent)]" />
                        )}
                        {scanning ? "Scanning LAN…" : "Scan for Govee Lights"}
                    </Button>
                </div>

                {/* Discovered Govee Lights List */}
                {found.length > 0 && (
                    <div className="space-y-2">
                        <div className="flex items-center justify-between text-xs">
                            <span className="font-semibold text-[var(--text-primary)]">
                                Discovered ({found.length})
                            </span>
                            <Badge tone="ok">Ready to add</Badge>
                        </div>
                        <div className="max-h-52 space-y-1.5 overflow-y-auto pr-0.5">
                            {found.map((light) => (
                                <div
                                    key={light.device_id}
                                    className="flex items-center justify-between gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 px-3 py-2.5"
                                >
                                    <div className="flex min-w-0 items-center gap-2.5">
                                        <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-xl bg-[var(--accent-soft)] text-[var(--accent)]">
                                            <Lightbulb className="h-4 w-4" />
                                        </span>
                                        <div className="min-w-0">
                                            <div className="truncate text-xs font-semibold text-[var(--text-primary)]">
                                                {light.name}
                                            </div>
                                            <div className="truncate font-mono text-[10.5px] text-[var(--text-muted)]">
                                                {light.sku}
                                                {light.ip ? ` · ${light.ip}` : " · Cloud API"}
                                            </div>
                                        </div>
                                    </div>
                                    <div className="flex shrink-0 items-center gap-1.5">
                                        {light.lan_control && <Badge tone="ok">LAN</Badge>}
                                        {light.cloud_connected && <Badge tone="info">API</Badge>}
                                    </div>
                                </div>
                            ))}
                        </div>
                    </div>
                )}

                {scannedOnce && found.length === 0 && (
                    <div className="rounded-2xl border border-dashed border-[var(--border-strong)] bg-[var(--bg-canvas)]/50 p-3 text-xs text-[var(--text-muted)]">
                        No lights replied to the LAN scan. Make sure <strong>LAN Control</strong> is enabled
                        in Govee Home, or expand <strong>Optional API Key / Cross-VLAN IPs</strong> below.
                    </div>
                )}

                {/* Optional API Key & Cross-VLAN IPs */}
                <div className="space-y-2.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/50 p-3">
                    <button
                        type="button"
                        onClick={() => setShowAdvanced((v) => !v)}
                        className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-[var(--text-primary)]"
                    >
                        <span className="flex items-center gap-1.5">
                            <KeyRound className="h-3.5 w-3.5 text-[var(--accent)]" />
                            Optional: Govee API Key & Cross-VLAN IPs
                        </span>
                        <span className="text-[11px] font-medium text-[var(--text-muted)]">
                            {showAdvanced ? "Hide" : "Show"}
                        </span>
                    </button>

                    {showAdvanced && (
                        <div className="space-y-3 pt-1">
                            <div>
                                <label
                                    htmlFor="govee-api-key"
                                    className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                                >
                                    Govee Developer API Key (optional — imports your custom names & non-LAN
                                    models)
                                </label>
                                <input
                                    id="govee-api-key"
                                    type="password"
                                    value={apiKey}
                                    onChange={(e) => setApiKey(e.target.value)}
                                    placeholder="Paste key from Govee Home → Settings → Apply for API Key"
                                    className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                />
                            </div>
                            <div className="grid gap-2.5 sm:grid-cols-2">
                                <div>
                                    <label
                                        htmlFor="govee-target-ips"
                                        className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                                    >
                                        Manual Device IPs
                                    </label>
                                    <input
                                        id="govee-target-ips"
                                        value={manualIps}
                                        onChange={(e) => setManualIps(e.target.value)}
                                        placeholder="192.168.20.41, 192.168.20.42"
                                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                </div>
                                <div>
                                    <label
                                        htmlFor="govee-subnets"
                                        className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]"
                                    >
                                        IoT Subnets (/24)
                                    </label>
                                    <input
                                        id="govee-subnets"
                                        value={scanSubnets}
                                        onChange={(e) => setScanSubnets(e.target.value)}
                                        placeholder="192.168.20.0/24"
                                        className="h-10 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-3 font-mono text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                    />
                                </div>
                            </div>
                        </div>
                    )}
                </div>

                {/* Inline Progress, Error & Confirmation Feedback */}
                {connecting && (
                    <div
                        role="status"
                        aria-live="polite"
                        className="flex items-center gap-2.5 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/30 px-3.5 py-2.5 text-xs font-medium text-[var(--accent)]"
                    >
                        <Loader2 className="h-4 w-4 shrink-0 animate-spin" />
                        <span>
                            Saving Govee integration and syncing{" "}
                            {found.length > 0
                                ? `${found.length} light${found.length === 1 ? "" : "s"}`
                                : "lights"}
                            …
                        </span>
                    </div>
                )}

                {statusError && (
                    <div
                        role="alert"
                        className="flex items-start gap-2.5 rounded-2xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)] px-3.5 py-2.5 text-xs font-medium text-[var(--status-err)]"
                    >
                        <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
                        <span>{statusError}</span>
                    </div>
                )}

                {connectedMsg && (
                    <div
                        role="status"
                        className="flex items-center gap-2.5 rounded-2xl border border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)] px-3.5 py-2.5 text-xs font-semibold text-[var(--status-ok)]"
                    >
                        <CheckCircle2 className="h-4 w-4 shrink-0" />
                        <span>{connectedMsg}</span>
                    </div>
                )}

                {/* Footer */}
                <div className="flex gap-2 pt-1">
                    <Button
                        variant="ghost"
                        disabled={connecting}
                        onClick={() => onOpenChange(false)}
                        className="min-h-[42px]"
                    >
                        {connectedMsg ? "Done" : "Cancel"}
                    </Button>
                    <Button
                        variant="primary"
                        disabled={connecting || scanning || Boolean(connectedMsg)}
                        onClick={() => void handleConnect()}
                        className="min-h-[42px] flex-1"
                    >
                        {connecting ? (
                            <Loader2 className="h-4 w-4 animate-spin" />
                        ) : connectedMsg ? (
                            <CheckCircle2 className="h-4 w-4" />
                        ) : found.length > 0 ? (
                            <Check className="h-4 w-4" />
                        ) : (
                            <Sparkles className="h-4 w-4" />
                        )}
                        {connecting
                            ? "Adding & Syncing…"
                            : connectedMsg
                              ? "Added!"
                              : found.length > 0
                                ? `Add ${found.length} Govee Light${found.length === 1 ? "" : "s"}`
                                : "Enable Govee Integration"}
                    </Button>
                </div>
            </div>
        </ModalDialog>
    );
}
