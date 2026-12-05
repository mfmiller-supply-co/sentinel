import { useCallback, useEffect, useMemo, useRef, useState, type ChangeEvent } from "react";
import { useQueryClient } from "@tanstack/react-query";
import jsQR from "jsqr";
import {
    Camera,
    Check,
    CheckCircle2,
    ChevronDown,
    ChevronUp,
    Copy,
    FolderPlus,
    ImageUp,
    Lightbulb,
    QrCode,
    Radar,
    RefreshCw,
    Save,
    ShieldCheck,
    Sparkles,
    StopCircle,
    Wifi,
} from "lucide-react";
import { api, type DiscoveredLifxBulb, type ParsedMatterQr, type Resource } from "../api/client";
import { Badge, Button, ModalDialog } from "./ui";
import { toast } from "../store/toastStore";

const PRESET_ROOMS = ["Master", "Living Room", "Office", "Kitchen", "Porch", "Hallway"];

function parseCsvList(raw: string): string[] {
    return raw
        .split(/[,\s]+/)
        .map((s) => s.trim())
        .filter(Boolean);
}

function hsbkToCss(hueDeg: number, satPct: number, kelvin: number, on: boolean): string {
    if (!on) return "rgba(148,163,184,0.35)";
    if (satPct > 12) {
        return `hsl(${Math.round(hueDeg)} ${Math.round(Math.max(45, satPct))}% 60%)`;
    }
    if (kelvin <= 2700) return "#f7b955";
    if (kelvin <= 3600) return "#fde2a8";
    if (kelvin <= 4800) return "#f8fafc";
    return "#cfe8ff";
}

interface BulbDraft {
    name: string;
    room: string;
    attachScannedQr: boolean;
    saving: boolean;
    saved: boolean;
}

function QrCameraScanner({
    onDecoded,
    initialCode = "",
}: {
    onDecoded: (raw: string, parsed: ParsedMatterQr) => void;
    initialCode?: string;
}) {
    const videoRef = useRef<HTMLVideoElement | null>(null);
    const canvasRef = useRef<HTMLCanvasElement | null>(null);
    const streamRef = useRef<MediaStream | null>(null);
    const intervalRef = useRef<number | null>(null);
    const fileInputRef = useRef<HTMLInputElement | null>(null);

    const [cameraActive, setCameraActive] = useState(false);
    const [cameraError, setCameraError] = useState<string | null>(null);
    const [manualCode, setManualCode] = useState(initialCode);
    const [parsing, setParsing] = useState(false);
    const [parsed, setParsed] = useState<ParsedMatterQr | null>(null);
    const [copied, setCopied] = useState(false);

    const stopCamera = useCallback(() => {
        if (intervalRef.current !== null) {
            window.clearInterval(intervalRef.current);
            intervalRef.current = null;
        }
        if (streamRef.current) {
            for (const track of streamRef.current.getTracks()) {
                track.stop();
            }
            streamRef.current = null;
        }
        if (videoRef.current) {
            videoRef.current.srcObject = null;
        }
        setCameraActive(false);
    }, []);

    useEffect(() => {
        return () => {
            stopCamera();
        };
    }, [stopCamera]);

    const parseAndEmit = useCallback(
        async (rawText: string) => {
            const trimmed = rawText.trim();
            if (!trimmed) return;
            setManualCode(trimmed);
            setParsing(true);
            setCameraError(null);
            try {
                const result = await api.parseLifxMatterQr(trimmed);
                setParsed(result);
                onDecoded(trimmed, result);
                if (result.valid) {
                    toast.ok(
                        result.vendor_name
                            ? `Decoded ${result.vendor_name} Matter setup code`
                            : "Decoded Matter / LIFX setup code",
                    );
                } else {
                    toast.info("QR scanned — saved raw code");
                }
            } catch (err) {
                setCameraError(err instanceof Error ? err.message : "Failed to parse QR code");
            } finally {
                setParsing(false);
            }
        },
        [onDecoded],
    );

    const startCamera = useCallback(async () => {
        setCameraError(null);
        if (!navigator.mediaDevices?.getUserMedia) {
            setCameraError(
                "Live camera requires HTTPS on this browser. Use 'Scan from Photo' or paste the Matter code below.",
            );
            return;
        }
        try {
            const stream = await navigator.mediaDevices.getUserMedia({
                video: {
                    facingMode: { ideal: "environment" },
                    width: { ideal: 1280 },
                    height: { ideal: 720 },
                },
                audio: false,
            });
            streamRef.current = stream;
            setCameraActive(true);

            // Wait one frame for the video element to mount before attaching stream
            window.setTimeout(() => {
                const video = videoRef.current;
                if (!video) return;
                video.srcObject = stream;
                void video.play().catch(() => {
                    // iOS Safari may require direct play call after metadata loads
                });

                intervalRef.current = window.setInterval(() => {
                    const v = videoRef.current;
                    const c = canvasRef.current;
                    if (!v || !c || v.readyState < 2 || v.videoWidth === 0 || v.videoHeight === 0) {
                        return;
                    }
                    const targetW = Math.min(720, v.videoWidth);
                    const scale = targetW / v.videoWidth;
                    const targetH = Math.max(1, Math.round(v.videoHeight * scale));
                    if (c.width !== targetW || c.height !== targetH) {
                        c.width = targetW;
                        c.height = targetH;
                    }
                    const ctx = c.getContext("2d", { willReadFrequently: true });
                    if (!ctx) return;
                    ctx.drawImage(v, 0, 0, targetW, targetH);
                    const frame = ctx.getImageData(0, 0, targetW, targetH);
                    const qr = jsQR(frame.data, targetW, targetH, {
                        inversionAttempts: "attemptBoth",
                    });
                    if (qr?.data) {
                        stopCamera();
                        void parseAndEmit(qr.data);
                    }
                }, 220);
            }, 60);
        } catch (err) {
            stopCamera();
            const msg = err instanceof Error ? err.message : "Camera permission denied";
            setCameraError(
                `${msg}. You can also tap 'Scan from Photo' to snap a picture of the bulb sticker.`,
            );
        }
    }, [parseAndEmit, stopCamera]);

    const handlePhotoUpload = useCallback(
        async (e: ChangeEvent<HTMLInputElement>) => {
            const file = e.target.files?.[0];
            e.target.value = "";
            if (!file) return;
            setCameraError(null);
            try {
                const url = URL.createObjectURL(file);
                try {
                    const img = new Image();
                    await new Promise<void>((resolve, reject) => {
                        img.onload = () => resolve();
                        img.onerror = () => reject(new Error("Could not load selected image"));
                        img.src = url;
                    });
                    const maxDim = 1200;
                    const ratio = Math.min(1, maxDim / Math.max(img.width, img.height));
                    const w = Math.max(1, Math.round(img.width * ratio));
                    const h = Math.max(1, Math.round(img.height * ratio));
                    const canvas = document.createElement("canvas");
                    canvas.width = w;
                    canvas.height = h;
                    const ctx = canvas.getContext("2d", { willReadFrequently: true });
                    if (!ctx) throw new Error("Canvas unavailable");
                    ctx.drawImage(img, 0, 0, w, h);
                    const data = ctx.getImageData(0, 0, w, h);
                    const qr = jsQR(data.data, w, h, { inversionAttempts: "attemptBoth" });
                    if (!qr?.data) {
                        setCameraError(
                            "No QR code found in that photo. Move closer to the Matter sticker in good light, or type the 11-digit code below.",
                        );
                        return;
                    }
                    await parseAndEmit(qr.data);
                } finally {
                    URL.revokeObjectURL(url);
                }
            } catch (err) {
                setCameraError(err instanceof Error ? err.message : "Photo scan failed");
            }
        },
        [parseAndEmit],
    );

    const copySetupCode = async (text: string) => {
        try {
            await navigator.clipboard.writeText(text);
            setCopied(true);
            toast.ok("Copied setup code");
            window.setTimeout(() => setCopied(false), 1800);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    return (
        <div className="space-y-3">
            <canvas ref={canvasRef} className="hidden" />
            <input
                ref={fileInputRef}
                type="file"
                accept="image/*"
                capture="environment"
                className="hidden"
                onChange={(e) => void handlePhotoUpload(e)}
            />

            {/* Camera Viewfinder */}
            {cameraActive ? (
                <div className="relative overflow-hidden rounded-2xl border border-[var(--accent)]/50 bg-black">
                    <video
                        ref={videoRef}
                        playsInline
                        muted
                        autoPlay
                        className="aspect-[4/3] w-full object-cover"
                    />
                    {/* Corner viewfinder guide */}
                    <div className="pointer-events-none absolute inset-0 flex items-center justify-center">
                        <div className="relative h-44 w-44 rounded-2xl border-2 border-[var(--accent)] shadow-[0_0_0_9999px_rgba(0,0,0,0.42)]">
                            <span className="absolute -bottom-7 left-1/2 -translate-x-1/2 whitespace-nowrap rounded-full bg-black/75 px-2.5 py-0.5 text-[11px] font-medium text-white">
                                Point at LIFX / Matter QR sticker
                            </span>
                        </div>
                    </div>
                    <div className="absolute right-2.5 top-2.5">
                        <Button size="sm" variant="secondary" onClick={stopCamera}>
                            <StopCircle className="h-3.5 w-3.5" /> Stop
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="grid grid-cols-2 gap-2">
                    <button
                        type="button"
                        onClick={() => void startCamera()}
                        className="flex min-h-[54px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--accent)]/40 bg-[var(--accent-soft)]/35 px-3 text-xs font-semibold text-[var(--accent)] transition hover:border-[var(--accent)] hover:bg-[var(--accent-soft)]/55 active:scale-[0.98]"
                    >
                        <Camera className="h-4 w-4 shrink-0" />
                        <span>Scan QR with Camera</span>
                    </button>
                    <button
                        type="button"
                        onClick={() => fileInputRef.current?.click()}
                        className="flex min-h-[54px] cursor-pointer items-center justify-center gap-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 px-3 text-xs font-semibold text-[var(--text-primary)] transition hover:border-[var(--border-strong)] hover:bg-[var(--bg-hover)] active:scale-[0.98]"
                    >
                        <ImageUp className="h-4 w-4 shrink-0 text-[var(--text-muted)]" />
                        <span>Snap / Upload Photo</span>
                    </button>
                </div>
            )}

            {/* Manual Matter QR / Setup Code Entry */}
            <div className="flex gap-2">
                <input
                    value={manualCode}
                    onChange={(e) => setManualCode(e.target.value)}
                    placeholder="Or paste Matter QR (MT:...) or 11-digit code (3497-011-2332)"
                    className="min-w-0 flex-1 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 font-mono text-xs text-[var(--text-primary)] placeholder:text-[var(--text-muted)] focus:border-[var(--accent)] focus:outline-none"
                />
                <Button
                    size="sm"
                    variant="secondary"
                    disabled={parsing || !manualCode.trim()}
                    onClick={() => void parseAndEmit(manualCode)}
                >
                    {parsing ? "Checking…" : "Decode"}
                </Button>
            </div>

            {cameraError && (
                <div className="rounded-xl border border-[var(--status-warn)]/40 bg-[var(--status-warn-bg)]/40 px-3 py-2 text-[11.5px] text-[var(--status-warn)]">
                    {cameraError}
                </div>
            )}

            {parsed && (
                <div
                    className={`space-y-2 rounded-2xl border p-3 ${
                        parsed.valid
                            ? "border-[var(--status-ok)]/40 bg-[var(--status-ok-bg)]/30"
                            : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40"
                    }`}
                >
                    <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                            <CheckCircle2
                                className={`h-4 w-4 ${
                                    parsed.valid ? "text-[var(--status-ok)]" : "text-[var(--text-muted)]"
                                }`}
                            />
                            <span>
                                {parsed.vendor_name
                                    ? `${parsed.vendor_name} Matter Code Ready`
                                    : parsed.kind === "matter_qr"
                                      ? "Matter QR Code Decoded"
                                      : parsed.kind === "matter_manual_code"
                                        ? "Matter Manual Setup Code"
                                        : parsed.kind === "homekit_code"
                                          ? "HomeKit / LIFX Code"
                                          : "QR Code Saved"}
                            </span>
                        </div>
                        <div className="flex items-center gap-1.5">
                            {parsed.formatted_manual_code && (
                                <button
                                    type="button"
                                    onClick={() =>
                                        void copySetupCode(parsed.formatted_manual_code ?? parsed.raw)
                                    }
                                    className="inline-flex cursor-pointer items-center gap-1 rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2 py-1 font-mono text-[11px] font-semibold text-[var(--text-primary)] hover:border-[var(--accent)]"
                                >
                                    {copied ? (
                                        <Check className="h-3 w-3 text-[var(--status-ok)]" />
                                    ) : (
                                        <Copy className="h-3 w-3 text-[var(--text-muted)]" />
                                    )}
                                    {parsed.formatted_manual_code}
                                </button>
                            )}
                        </div>
                    </div>

                    <div className="flex flex-wrap gap-1.5 text-[11px]">
                        {parsed.vendor_id !== null && parsed.vendor_id !== undefined && (
                            <Badge tone="neutral">
                                Vendor 0x{parsed.vendor_id.toString(16).toUpperCase()}
                            </Badge>
                        )}
                        {parsed.product_id !== null && parsed.product_id !== undefined && (
                            <Badge tone="neutral">Product #{parsed.product_id}</Badge>
                        )}
                        {parsed.discriminator !== null && parsed.discriminator !== undefined && (
                            <Badge tone="info">Disc {parsed.discriminator}</Badge>
                        )}
                        {parsed.passcode !== null && parsed.passcode !== undefined && (
                            <Badge tone="ok">PIN {parsed.passcode}</Badge>
                        )}
                    </div>
                    <p className="text-[11px] leading-relaxed text-[var(--text-secondary)]">{parsed.notes}</p>
                </div>
            )}
        </div>
    );
}

export function LifxSetupModal({
    open,
    onOpenChange,
    existingRooms = [],
    initialBulb = null,
    initialTab = "discover",
    onConfigured,
}: {
    open: boolean;
    onOpenChange: (open: boolean) => void;
    existingRooms?: string[];
    initialBulb?: Resource | null;
    initialTab?: "scan" | "discover";
    onConfigured?: () => void;
}) {
    const qc = useQueryClient();
    const isEditMode = Boolean(initialBulb);

    const [activeTab, setActiveTab] = useState<"scan" | "discover">(initialTab);
    const [scannedQrRaw, setScannedQrRaw] = useState<string>("");
    const [scannedQrParsed, setScannedQrParsed] = useState<ParsedMatterQr | null>(null);

    // Direct LIFX SoftAP Wi-Fi Onboarding state (in-memory only, never persisted)
    const [softApSsid, setSoftApSsid] = useState("");
    const [softApPass, setSoftApPass] = useState("");
    const [provisioningWifi, setProvisioningWifi] = useState(false);
    const [copiedCli, setCopiedCli] = useState(false);

    // Discovery state
    const [scanning, setScanning] = useState(false);
    const [hasScanned, setHasScanned] = useState(false);
    const [bulbs, setBulbs] = useState<DiscoveredLifxBulb[]>([]);
    const [drafts, setDrafts] = useState<Record<string, BulbDraft>>({});
    const [showNetworkOptions, setShowNetworkOptions] = useState(false);
    const [extraSubnets, setExtraSubnets] = useState("");
    const [extraIps, setExtraIps] = useState("");
    const [connectingAll, setConnectingAll] = useState(false);
    const [discoverError, setDiscoverError] = useState<string | null>(null);

    // Edit-existing-bulb state
    const initialMeta = (initialBulb?.metadata ?? {}) as Record<string, unknown>;
    const initialSerial = typeof initialMeta.lifx_serial === "string" ? initialMeta.lifx_serial : "";
    const initialIp = typeof initialMeta.lifx_ip === "string" ? initialMeta.lifx_ip : "";
    const initialRoom =
        typeof initialMeta.lifx_room === "string"
            ? initialMeta.lifx_room
            : typeof initialMeta.room_name === "string"
              ? initialMeta.room_name
              : "";
    const initialSavedMatter =
        typeof initialMeta.matter_setup_code === "string"
            ? initialMeta.matter_setup_code
            : typeof initialMeta.matter_code === "string"
              ? initialMeta.matter_code
              : "";

    const [editName, setEditName] = useState(initialBulb?.name ?? "");
    const [editRoom, setEditRoom] = useState(initialRoom);
    const [editMatterCode, setEditMatterCode] = useState(initialSavedMatter);
    const [showEditQrScanner, setShowEditQrScanner] = useState(false);
    const [savingEdit, setSavingEdit] = useState(false);

    const roomSuggestions = useMemo(() => {
        const seen = new Set<string>();
        const ordered: string[] = [];
        for (const r of [...existingRooms, ...PRESET_ROOMS]) {
            const trimmed = r.trim();
            if (!trimmed) continue;
            const key = trimmed.toLowerCase();
            if (seen.has(key)) continue;
            seen.add(key);
            ordered.push(trimmed);
        }
        return ordered;
    }, [existingRooms]);

    const invalidateLighting = useCallback(() => {
        void qc.invalidateQueries({ queryKey: ["resources"] });
        void qc.invalidateQueries({ queryKey: ["integrations"] });
        void qc.invalidateQueries({ queryKey: ["discovered-devices"] });
        onConfigured?.();
    }, [onConfigured, qc]);

    const runDiscovery = useCallback(async () => {
        setScanning(true);
        setDiscoverError(null);
        try {
            const found = await api.discoverLifxBulbs({
                target_ips: parseCsvList(extraIps),
                scan_subnets: parseCsvList(extraSubnets),
            });
            setBulbs(found);
            setHasScanned(true);
            setDrafts((prev) => {
                const next: Record<string, BulbDraft> = {};
                found.forEach((b, idx) => {
                    const existing = prev[b.serial];
                    next[b.serial] = existing ?? {
                        name: b.label || `LIFX ${b.serial.slice(-4).toUpperCase()}`,
                        room: b.group_label && b.group_label !== "Unassigned" ? b.group_label : "",
                        attachScannedQr: idx === 0 && Boolean(scannedQrRaw),
                        saving: false,
                        saved: false,
                    };
                });
                return next;
            });
            if (found.length === 0) {
                toast.info("No LIFX bulbs answered yet — check Wi-Fi or add your IoT subnet below.");
            } else {
                toast.ok(`Found ${found.length} LIFX ${found.length === 1 ? "bulb" : "bulbs"} on LAN`);
            }
        } catch (err) {
            setDiscoverError(err instanceof Error ? err.message : "LIFX discovery failed");
        } finally {
            setScanning(false);
        }
    }, [extraIps, extraSubnets, scannedQrRaw]);

    const handleSaveBulb = async (bulb: DiscoveredLifxBulb) => {
        const draft = drafts[bulb.serial];
        if (!draft) return;
        const cleanName = draft.name.trim();
        const cleanRoom = draft.room.trim();
        if (!cleanName) {
            toast.err("Enter a bulb name first");
            return;
        }
        setDrafts((prev) => ({
            ...prev,
            [bulb.serial]: { ...draft, saving: true, saved: false },
        }));
        try {
            const res = await api.configureLifxBulb({
                serial: bulb.serial,
                ip: bulb.ip,
                name: cleanName,
                room_name: cleanRoom || null,
                matter_code: draft.attachScannedQr && scannedQrRaw ? scannedQrRaw : null,
            });
            setDrafts((prev) => ({
                ...prev,
                [bulb.serial]: { ...draft, saving: false, saved: true },
            }));
            toast.ok(
                `${cleanRoom ? `Saved "${cleanName}" in ${cleanRoom}` : `Saved "${cleanName}"`}${
                    res.homekit_published !== false ? " · Auto-published to Apple Home" : ""
                }`,
            );
            invalidateLighting();
        } catch (err) {
            setDrafts((prev) => ({
                ...prev,
                [bulb.serial]: { ...draft, saving: false, saved: false },
            }));
            toast.err(err instanceof Error ? err.message : "Failed to save LIFX bulb");
        }
    };

    const handleConnectAll = async () => {
        setConnectingAll(true);
        try {
            const matterMap: Record<string, string> = {};
            for (const b of bulbs) {
                const d = drafts[b.serial];
                if (d?.attachScannedQr && scannedQrRaw) {
                    matterMap[b.serial] = scannedQrRaw;
                }
            }
            const inst = await api.connectLifx({
                name: "LIFX Wi-Fi Lights",
                target_ips: [...parseCsvList(extraIps), ...bulbs.map((b) => b.ip)],
                scan_subnets: parseCsvList(extraSubnets),
                bulb_matter_codes: matterMap,
            });
            toast.ok(`Connected "${inst.name}" — bulbs synced & auto-published to Apple Home`);
            invalidateLighting();
            onOpenChange(false);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to connect LIFX");
        } finally {
            setConnectingAll(false);
        }
    };

    const autoScanTriggeredRef = useRef(false);

    useEffect(() => {
        if (!open || isEditMode || activeTab !== "discover" || autoScanTriggeredRef.current) {
            return;
        }
        autoScanTriggeredRef.current = true;
        const timer = window.setTimeout(() => {
            void runDiscovery();
        }, 0);
        return () => window.clearTimeout(timer);
    }, [activeTab, isEditMode, open, runDiscovery]);

    const handleProvisionSoftAp = async () => {
        if (!softApSsid.trim()) {
            toast.err("Enter your Wi-Fi network name (SSID) first");
            return;
        }
        setProvisioningWifi(true);
        try {
            const res = await api.provisionLifxWifi({
                ssid: softApSsid.trim(),
                password: softApPass,
                security: softApPass ? 5 : 1,
            });
            toast.ok(res.note || `Sent Wi-Fi credentials for "${softApSsid.trim()}" to LIFX SoftAP`);
        } catch (err) {
            toast.err(
                err instanceof Error
                    ? `${err.message} (If Sentinel is on wired Ethernet, copy the Mac/Linux command below while joined to LIFX-XXXXXX Wi-Fi.)`
                    : "Could not reach LIFX bulb at 172.16.0.1:56700",
            );
        } finally {
            setProvisioningWifi(false);
        }
    };

    const buildSoftApPythonOneLiner = () => {
        const ssid = (softApSsid.trim() || "YOUR_WIFI_SSID").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        const pass = (softApPass || "YOUR_WIFI_PASSWORD").replace(/\\/g, "\\\\").replace(/'/g, "\\'");
        const sec = softApPass ? 5 : 1;
        return `python3 -c "import socket,ssl,struct; ssid=b'${ssid}'.ljust(32,b'\\x00')[:32]; pw=b'${pass}'.ljust(64,b'\\x00')[:64]; pl=bytes([2])+ssid+pw+bytes([${sec}]); pkt=struct.pack('<HHI8s6sBBQH2s',36+len(pl),0x3400,0x53454e54,b'\\x00'*8,b'\\x00'*6,2,1,0,305,b'\\x00\\x00')+pl; s=socket.create_connection(('172.16.0.1',56700),5); ctx=ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT); ctx.check_hostname=False; ctx.verify_mode=ssl.CERT_NONE; ss=ctx.wrap_socket(s); ss.sendall(pkt); ss.close(); print('LIFX bulb provisioned to Wi-Fi! Switch back to home Wi-Fi and tap Rescan in Sentinel.')"`;
    };

    const copySoftApCli = async () => {
        try {
            await navigator.clipboard.writeText(buildSoftApPythonOneLiner());
            setCopiedCli(true);
            toast.ok("Copied LIFX SoftAP provisioning command");
            window.setTimeout(() => setCopiedCli(false), 2000);
        } catch {
            toast.err("Clipboard unavailable");
        }
    };

    const handleSaveExistingEdit = async () => {
        if (!initialBulb) return;
        const cleanName = editName.trim();
        if (!cleanName) {
            toast.err("Bulb name cannot be empty");
            return;
        }
        setSavingEdit(true);
        try {
            await api.configureLifxBulb({
                resource_id: initialBulb.id,
                serial: initialSerial || null,
                ip: initialIp || null,
                name: cleanName,
                room_name: editRoom.trim() || null,
                matter_code: editMatterCode.trim() || null,
            });
            toast.ok(
                editRoom.trim()
                    ? `Updated "${cleanName}" → ${editRoom.trim()}`
                    : `Renamed bulb to "${cleanName}"`,
            );
            invalidateLighting();
            onOpenChange(false);
        } catch (err) {
            toast.err(err instanceof Error ? err.message : "Failed to update LIFX bulb");
        } finally {
            setSavingEdit(false);
        }
    };

    return (
        <ModalDialog
            open={open}
            size="lg"
            onOpenChange={onOpenChange}
            title={isEditMode ? `Configure ${initialBulb?.name ?? "LIFX Bulb"}` : "Add LIFX Wi-Fi Bulbs"}
            description={
                isEditMode
                    ? "Rename this bulb, move it to any Room, or view its Sentinel → Apple Home bridge status."
                    : "Set up LIFX bulbs directly in Sentinel — no Apple Home setup required first. Sentinel automatically publishes them to Apple Home."
            }
        >
            {isEditMode && initialBulb ? (
                <div className="space-y-4">
                    <div className="flex flex-wrap items-center gap-2 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 px-3 py-2 text-xs text-[var(--text-secondary)]">
                        <Wifi className="h-3.5 w-3.5 text-[var(--accent)]" />
                        <span>{initialBulb.model ?? "LIFX Wi-Fi Bulb"}</span>
                        {initialIp && (
                            <span className="font-mono text-[var(--text-muted)]">· {initialIp}</span>
                        )}
                        {initialSerial && (
                            <span className="font-mono text-[var(--text-muted)]">· {initialSerial}</span>
                        )}
                        <Badge tone="ok">Auto-Bridged to Apple Home</Badge>
                    </div>

                    <div className="space-y-3">
                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Bulb Name (written directly to bulb)
                            </label>
                            <input
                                value={editName}
                                onChange={(e) => setEditName(e.target.value)}
                                placeholder="e.g. Nightstand Left, Desk Lamp"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                        </div>

                        <div>
                            <label className="mb-1 block text-xs font-medium text-[var(--text-secondary)]">
                                Room (creates room automatically if new)
                            </label>
                            <input
                                value={editRoom}
                                onChange={(e) => setEditRoom(e.target.value)}
                                placeholder="e.g. Master, Office, Porch"
                                className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 py-2 text-sm text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                            />
                            <div className="mt-2 flex flex-wrap gap-1.5">
                                {roomSuggestions.map((rm) => {
                                    const active = editRoom.trim().toLowerCase() === rm.toLowerCase();
                                    return (
                                        <button
                                            key={rm}
                                            type="button"
                                            onClick={() => setEditRoom(rm)}
                                            className={`cursor-pointer rounded-full border px-2.5 py-1 text-[11px] font-medium transition ${
                                                active
                                                    ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                    : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/50 text-[var(--text-secondary)] hover:border-[var(--border-strong)] hover:text-[var(--text-primary)]"
                                            }`}
                                        >
                                            {rm}
                                        </button>
                                    );
                                })}
                            </div>
                        </div>

                        {/* Optional Matter QR Backup */}
                        <div className="rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                            <button
                                type="button"
                                onClick={() => setShowEditQrScanner((v) => !v)}
                                className="flex w-full cursor-pointer items-center justify-between text-xs font-semibold text-[var(--text-primary)]"
                            >
                                <span className="flex items-center gap-1.5">
                                    <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Matter Setup Code Vault
                                    {editMatterCode && <Badge tone="ok">Saved</Badge>}
                                </span>
                                {showEditQrScanner ? (
                                    <ChevronUp className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                ) : (
                                    <ChevronDown className="h-3.5 w-3.5 text-[var(--text-muted)]" />
                                )}
                            </button>
                            {showEditQrScanner && (
                                <div className="mt-3">
                                    <QrCameraScanner
                                        initialCode={editMatterCode}
                                        onDecoded={(raw) => setEditMatterCode(raw)}
                                    />
                                </div>
                            )}
                        </div>
                    </div>

                    <div className="flex justify-end gap-2 pt-2">
                        <Button variant="ghost" onClick={() => onOpenChange(false)}>
                            Cancel
                        </Button>
                        <Button
                            variant="primary"
                            disabled={savingEdit}
                            onClick={() => void handleSaveExistingEdit()}
                        >
                            <Save className="h-3.5 w-3.5" />
                            {savingEdit ? "Saving to Bulb…" : "Save Changes"}
                        </Button>
                    </div>
                </div>
            ) : (
                <div className="space-y-4">
                    {/* Sentinel-First Auto-HomeKit Banner */}
                    <div className="flex items-start gap-2.5 rounded-2xl border border-emerald-500/35 bg-emerald-500/10 px-3.5 py-2.5 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                        <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-emerald-400" />
                        <div>
                            <span className="font-semibold text-[var(--text-primary)]">
                                Sentinel-First · Auto-Published to Apple Home:
                            </span>{" "}
                            Do <strong>not</strong> add LIFX bulbs to Apple Home first. Set them up right here
                            and Sentinel automatically bridges them into Apple Home with full On/Off,
                            Brightness, Color &amp; White Temp control — and merges them into your existing
                            Rooms (like Master).
                        </div>
                    </div>

                    {/* Top 2-step selector */}
                    <div className="grid grid-cols-2 gap-1.5 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/45 p-1">
                        <button
                            type="button"
                            onClick={() => {
                                setActiveTab("discover");
                                if (!hasScanned && !scanning) {
                                    void runDiscovery();
                                }
                            }}
                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition ${
                                activeTab === "discover"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Radar className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">Find &amp; Setup Bulbs</span>
                            {bulbs.length > 0 && (
                                <span className="rounded-full bg-black/20 px-1.5 py-0.5 text-[10px]">
                                    {bulbs.length}
                                </span>
                            )}
                        </button>
                        <button
                            type="button"
                            onClick={() => setActiveTab("scan")}
                            className={`flex min-h-[38px] cursor-pointer items-center justify-center gap-1.5 rounded-xl px-2.5 text-xs font-semibold transition ${
                                activeTab === "scan"
                                    ? "bg-[var(--accent)] text-[var(--accent-fg)] shadow-sm"
                                    : "text-[var(--text-secondary)] hover:text-[var(--text-primary)]"
                            }`}
                        >
                            <Wifi className="h-3.5 w-3.5 shrink-0" />
                            <span className="truncate">New Bulb Wi-Fi &amp; QR</span>
                            {scannedQrParsed?.valid && <Check className="h-3.5 w-3.5 shrink-0" />}
                        </button>
                    </div>

                    {activeTab === "scan" ? (
                        <div className="space-y-4">
                            {/* Direct SoftAP Wi-Fi Onboarding (Zero Apple Home, Zero LIFX App) */}
                            <div className="space-y-3 rounded-2xl border border-[var(--accent)]/35 bg-[var(--accent-soft)]/18 p-3.5">
                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <Wifi className="h-4 w-4 text-[var(--accent)]" />
                                    Direct Wi-Fi Onboarding (Zero Apple Home · Zero Cloud)
                                </div>
                                <ol className="list-decimal space-y-1 pl-4 text-[11.5px] leading-relaxed text-[var(--text-secondary)]">
                                    <li>
                                        <strong>Power on the brand-new bulb:</strong> On Matter LIFX bulbs,
                                        leave it powered on for <strong>~15 minutes</strong> so its Matter
                                        window drops and its local{" "}
                                        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                            LIFX-XXXXXX
                                        </code>{" "}
                                        Wi-Fi network appears (or join Wi-Fi via the LIFX app while skipping
                                        Apple Home).
                                    </li>
                                    <li>
                                        <strong>Send your Wi-Fi credentials directly to the bulb:</strong>{" "}
                                        Enter your Wi-Fi SSID &amp; passphrase below (never stored by
                                        Sentinel). If your Sentinel server is wired-only, connect a laptop to{" "}
                                        <code className="rounded bg-[var(--bg-canvas)] px-1 py-0.5 font-mono text-[10.5px]">
                                            LIFX-XXXXXX
                                        </code>{" "}
                                        and run the 1-line command.
                                    </li>
                                    <li>
                                        <strong>Discover &amp; Auto-Bridge:</strong> Switch to{" "}
                                        <strong>Find &amp; Setup Bulbs</strong> — Sentinel adopts the bulb,
                                        merges it into your Room, and publishes it to Apple Home
                                        automatically.
                                    </li>
                                </ol>

                                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                                    <input
                                        value={softApSsid}
                                        onChange={(e) => setSoftApSsid(e.target.value)}
                                        placeholder="Home / IoT Wi-Fi Name (SSID)"
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                                    />
                                    <input
                                        type="password"
                                        value={softApPass}
                                        onChange={(e) => setSoftApPass(e.target.value)}
                                        placeholder="Wi-Fi Password"
                                        className="h-9 w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-3 text-xs text-[var(--text-primary)]"
                                    />
                                </div>

                                <div className="flex flex-wrap items-center gap-2">
                                    <Button
                                        size="sm"
                                        variant="primary"
                                        disabled={provisioningWifi || !softApSsid.trim()}
                                        onClick={() => void handleProvisionSoftAp()}
                                    >
                                        <Wifi className="h-3.5 w-3.5" />
                                        {provisioningWifi
                                            ? "Sending to 172.16.0.1…"
                                            : "Push Wi-Fi from Server"}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        onClick={() => void copySoftApCli()}
                                    >
                                        {copiedCli ? (
                                            <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                        ) : (
                                            <Copy className="h-3.5 w-3.5" />
                                        )}
                                        {copiedCli ? "Copied Command!" : "Copy Mac/Linux SoftAP Command"}
                                    </Button>
                                </div>
                            </div>

                            <div className="space-y-2 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-3">
                                <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                    <QrCode className="h-3.5 w-3.5 text-[var(--accent)]" />
                                    Optional: Scan &amp; Back Up Matter QR Sticker
                                </div>
                                <QrCameraScanner
                                    initialCode={scannedQrRaw}
                                    onDecoded={(raw, parsed) => {
                                        setScannedQrRaw(raw);
                                        setScannedQrParsed(parsed);
                                    }}
                                />
                            </div>

                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                                <span className="text-[11px] text-[var(--text-muted)]">
                                    Bulb joined Wi-Fi? Scan the network to adopt &amp; auto-bridge to Apple
                                    Home.
                                </span>
                                <Button
                                    variant="primary"
                                    onClick={() => {
                                        setActiveTab("discover");
                                        void runDiscovery();
                                    }}
                                >
                                    <Radar className="h-4 w-4" />
                                    Find Bulbs on Network →
                                </Button>
                            </div>
                        </div>
                    ) : (
                        <div className="space-y-3.5">
                            {/* Scan Toolbar */}
                            <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="text-xs text-[var(--text-secondary)]">
                                    Scans LAN broadcast + auto-detected UniFi IoT VLAN subnets on UDP 56700.
                                </div>
                                <div className="flex items-center gap-1.5">
                                    <Button
                                        size="sm"
                                        variant="ghost"
                                        onClick={() => setShowNetworkOptions((v) => !v)}
                                    >
                                        {showNetworkOptions ? "Hide Subnet Options" : "Custom Subnet / IP"}
                                    </Button>
                                    <Button
                                        size="sm"
                                        variant="secondary"
                                        disabled={scanning}
                                        onClick={() => void runDiscovery()}
                                    >
                                        <RefreshCw
                                            className={`h-3.5 w-3.5 ${scanning ? "animate-spin" : ""}`}
                                        />
                                        {scanning ? "Scanning…" : "Rescan"}
                                    </Button>
                                </div>
                            </div>

                            {showNetworkOptions && (
                                <div className="grid gap-2.5 rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-subtle)]/35 p-3 sm:grid-cols-2">
                                    <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                            Extra IoT Subnets (/24 CIDR)
                                        </label>
                                        <input
                                            value={extraSubnets}
                                            onChange={(e) => setExtraSubnets(e.target.value)}
                                            placeholder="e.g. 192.168.20.0/24"
                                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs"
                                        />
                                    </div>
                                    <div>
                                        <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                            Direct Bulb IPs (comma-separated)
                                        </label>
                                        <input
                                            value={extraIps}
                                            onChange={(e) => setExtraIps(e.target.value)}
                                            placeholder="e.g. 192.168.20.41, 192.168.20.42"
                                            className="w-full rounded-lg border border-[var(--border-subtle)] bg-[var(--bg-canvas)] px-2.5 py-1.5 font-mono text-xs"
                                        />
                                    </div>
                                </div>
                            )}

                            {discoverError && (
                                <div className="rounded-xl border border-[var(--status-err)]/40 bg-[var(--status-err-bg)]/40 px-3 py-2 text-xs text-[var(--status-err)]">
                                    {discoverError}
                                </div>
                            )}

                            {/* Results */}
                            {scanning && bulbs.length === 0 ? (
                                <div className="flex flex-col items-center justify-center gap-2 rounded-2xl border border-dashed border-[var(--border-subtle)] py-10 text-center">
                                    <Radar className="h-7 w-7 animate-spin text-[var(--accent)]" />
                                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                                        Scanning Wi-Fi &amp; IoT VLAN for LIFX Bulbs…
                                    </div>
                                    <p className="max-w-sm text-xs text-[var(--text-muted)]">
                                        Sending local UDP discovery packets (port 56700) to your LAN and UniFi
                                        IoT subnets.
                                    </p>
                                </div>
                            ) : bulbs.length === 0 ? (
                                <div className="space-y-2.5 rounded-2xl border border-dashed border-[var(--border-subtle)] bg-[var(--bg-subtle)]/25 p-6 text-center">
                                    <Lightbulb className="mx-auto h-7 w-7 text-[var(--text-muted)]" />
                                    <div className="text-sm font-semibold text-[var(--text-primary)]">
                                        No LIFX bulbs discovered yet
                                    </div>
                                    <p className="mx-auto max-w-md text-xs leading-relaxed text-[var(--text-muted)]">
                                        Brand-new bulb not on Wi-Fi yet? Open the{" "}
                                        <strong>New Bulb Wi-Fi &amp; QR</strong> tab to join it directly to
                                        Wi-Fi without Apple Home. If it&apos;s on an isolated IoT VLAN, open{" "}
                                        <strong>Custom Subnet / IP</strong> above and enter your IoT subnet
                                        (e.g. <code>192.168.20.0/24</code>).
                                    </p>
                                    <div className="flex flex-wrap justify-center gap-2 pt-1">
                                        <Button
                                            size="sm"
                                            variant="secondary"
                                            onClick={() => void runDiscovery()}
                                        >
                                            <RefreshCw className="h-3.5 w-3.5" /> Scan Again
                                        </Button>
                                        <Button
                                            size="sm"
                                            variant="ghost"
                                            onClick={() => setActiveTab("scan")}
                                        >
                                            <Wifi className="h-3.5 w-3.5" /> New Bulb Wi-Fi Setup
                                        </Button>
                                    </div>
                                </div>
                            ) : (
                                <div className="max-h-[420px] space-y-3 overflow-y-auto pr-0.5">
                                    {bulbs.map((bulb) => {
                                        const draft = drafts[bulb.serial] ?? {
                                            name: bulb.label,
                                            room: bulb.group_label === "Unassigned" ? "" : bulb.group_label,
                                            attachScannedQr: false,
                                            saving: false,
                                            saved: false,
                                        };
                                        const swatch = hsbkToCss(
                                            bulb.hue_deg,
                                            bulb.saturation_pct,
                                            bulb.kelvin,
                                            bulb.on,
                                        );
                                        return (
                                            <div
                                                key={bulb.serial}
                                                className="space-y-3 rounded-2xl border border-[var(--border-subtle)] bg-[var(--bg-canvas)]/75 p-3.5"
                                            >
                                                <div className="flex flex-wrap items-center justify-between gap-2">
                                                    <div className="flex items-center gap-2.5">
                                                        <span
                                                            className="h-3.5 w-3.5 shrink-0 rounded-full border border-white/25"
                                                            style={{
                                                                backgroundColor: swatch,
                                                                boxShadow: bulb.on
                                                                    ? `0 0 12px ${swatch}`
                                                                    : undefined,
                                                            }}
                                                        />
                                                        <div>
                                                            <div className="flex items-center gap-1.5 text-xs font-semibold text-[var(--text-primary)]">
                                                                <span>{bulb.model}</span>
                                                                <Badge tone={bulb.on ? "ok" : "neutral"}>
                                                                    {bulb.on
                                                                        ? `On · ${bulb.brightness}%`
                                                                        : "Off"}
                                                                </Badge>
                                                                {draft.saved && (
                                                                    <Badge tone="ok">Synced</Badge>
                                                                )}
                                                            </div>
                                                            <div className="font-mono text-[11px] text-[var(--text-muted)]">
                                                                {bulb.ip} · {bulb.serial}
                                                                {bulb.firmware_version
                                                                    ? ` · fw ${bulb.firmware_version}`
                                                                    : ""}
                                                            </div>
                                                        </div>
                                                    </div>

                                                    <Button
                                                        size="sm"
                                                        variant={draft.saved ? "secondary" : "primary"}
                                                        disabled={draft.saving}
                                                        onClick={() => void handleSaveBulb(bulb)}
                                                    >
                                                        {draft.saved ? (
                                                            <>
                                                                <Check className="h-3.5 w-3.5 text-[var(--status-ok)]" />
                                                                Saved
                                                            </>
                                                        ) : (
                                                            <>
                                                                <Save className="h-3.5 w-3.5" />
                                                                {draft.saving ? "Saving…" : "Save & Sync"}
                                                            </>
                                                        )}
                                                    </Button>
                                                </div>

                                                <div className="grid gap-2.5 sm:grid-cols-2">
                                                    <div>
                                                        <label className="mb-1 block text-[11px] font-medium text-[var(--text-secondary)]">
                                                            Bulb Name
                                                        </label>
                                                        <input
                                                            value={draft.name}
                                                            onChange={(e) =>
                                                                setDrafts((prev) => ({
                                                                    ...prev,
                                                                    [bulb.serial]: {
                                                                        ...draft,
                                                                        name: e.target.value,
                                                                        saved: false,
                                                                    },
                                                                }))
                                                            }
                                                            placeholder="e.g. Nightstand Left"
                                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                                        />
                                                    </div>
                                                    <div>
                                                        <label className="mb-1 flex items-center gap-1 text-[11px] font-medium text-[var(--text-secondary)]">
                                                            <FolderPlus className="h-3 w-3" />
                                                            Room
                                                        </label>
                                                        <input
                                                            value={draft.room}
                                                            onChange={(e) =>
                                                                setDrafts((prev) => ({
                                                                    ...prev,
                                                                    [bulb.serial]: {
                                                                        ...draft,
                                                                        room: e.target.value,
                                                                        saved: false,
                                                                    },
                                                                }))
                                                            }
                                                            placeholder="e.g. Master, Porch, Office"
                                                            className="w-full rounded-xl border border-[var(--border-subtle)] bg-[var(--bg-surface)] px-2.5 py-1.5 text-xs text-[var(--text-primary)] focus:border-[var(--accent)] focus:outline-none"
                                                        />
                                                    </div>
                                                </div>

                                                {/* Quick-pick Room pills */}
                                                <div className="flex flex-wrap items-center gap-1.5">
                                                    {roomSuggestions.map((rm) => {
                                                        const active =
                                                            draft.room.trim().toLowerCase() ===
                                                            rm.toLowerCase();
                                                        return (
                                                            <button
                                                                key={`${bulb.serial}-${rm}`}
                                                                type="button"
                                                                onClick={() =>
                                                                    setDrafts((prev) => ({
                                                                        ...prev,
                                                                        [bulb.serial]: {
                                                                            ...draft,
                                                                            room: rm,
                                                                            saved: false,
                                                                        },
                                                                    }))
                                                                }
                                                                className={`cursor-pointer rounded-full border px-2 py-0.5 text-[10.5px] font-medium transition ${
                                                                    active
                                                                        ? "border-[var(--accent)] bg-[var(--accent-soft)] text-[var(--accent)]"
                                                                        : "border-[var(--border-subtle)] bg-[var(--bg-subtle)]/40 text-[var(--text-muted)] hover:text-[var(--text-primary)]"
                                                                }`}
                                                            >
                                                                {rm}
                                                            </button>
                                                        );
                                                    })}
                                                </div>

                                                {scannedQrRaw && (
                                                    <label className="flex cursor-pointer items-center gap-2 text-[11px] text-[var(--text-secondary)]">
                                                        <input
                                                            type="checkbox"
                                                            checked={draft.attachScannedQr}
                                                            onChange={(e) =>
                                                                setDrafts((prev) => ({
                                                                    ...prev,
                                                                    [bulb.serial]: {
                                                                        ...draft,
                                                                        attachScannedQr: e.target.checked,
                                                                        saved: false,
                                                                    },
                                                                }))
                                                            }
                                                            className="h-3.5 w-3.5 accent-[var(--accent)]"
                                                        />
                                                        <span>
                                                            Save scanned Matter QR (
                                                            <span className="font-mono">
                                                                {scannedQrParsed?.formatted_manual_code ??
                                                                    scannedQrRaw.slice(0, 14)}
                                                            </span>
                                                            ) to this bulb
                                                        </span>
                                                    </label>
                                                )}
                                            </div>
                                        );
                                    })}
                                </div>
                            )}

                            {/* Footer */}
                            <div className="flex flex-wrap items-center justify-between gap-2 border-t border-[var(--border-subtle)] pt-3">
                                <Button size="sm" variant="ghost" onClick={() => setActiveTab("scan")}>
                                    <Wifi className="h-3.5 w-3.5" /> New Bulb Wi-Fi / QR
                                </Button>
                                <div className="flex items-center gap-2">
                                    <Button variant="ghost" onClick={() => onOpenChange(false)}>
                                        Close
                                    </Button>
                                    {bulbs.length > 0 && (
                                        <Button
                                            variant="primary"
                                            disabled={connectingAll}
                                            onClick={() => void handleConnectAll()}
                                        >
                                            <Sparkles className="h-3.5 w-3.5" />
                                            {connectingAll ? "Connecting…" : `Connect All (${bulbs.length})`}
                                        </Button>
                                    )}
                                </div>
                            </div>
                        </div>
                    )}
                </div>
            )}
        </ModalDialog>
    );
}
